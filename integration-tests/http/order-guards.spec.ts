import { Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createOrderWorkflow,
  createRegionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import Redis from "ioredis"
import { formatOrderNumber } from "../../src/lib/order-number"
import { quitRedisClient, setRedisClient } from "../../src/lib/redis-client"
import { clear, recordHit, throttleKey } from "../../src/lib/throttle"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here. Jest gives each test file its own copy of process.env.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const PASSWORD = "order-guards-password"
const NOT_FOUND = "Order was not found"

// The test client reaches the app from the loopback address, in either family.
const CLIENT_IPS = ["127.0.0.1", "::1"]

const trackingKeys = (...emails: string[]) => [
  ...CLIENT_IPS.map((ip) => throttleKey("order-tracking-ip", ip)),
  ...emails.map((email) => throttleKey("order-tracking-email", email)),
]

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("order lookup guards (ADR 0002, contract map)", () => {
      let publishableKey: string
      let regionId: string
      let counter = 0
      const usedEmails = new Set<string>()

      const nextEmail = (label: string) => {
        const email = `${label}-${++counter}@example.com`
        usedEmails.add(email)
        return email
      }

      const store = (token?: string) => ({
        headers: {
          "x-publishable-api-key": publishableKey,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        validateStatus: () => true,
      })

      // Independent of email verification: when sign-in answers
      // `verification_required`, the identity is verified through the auth
      // module service and the customer signs in again.
      const signUp = async (email: string) => {
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email, password: PASSWORD },
        )
        const created = await api.post(
          "/store/customers",
          { email },
          store(registration.data.token),
        )
        let login = await api.post("/auth/customer/emailpass", {
          email,
          password: PASSWORD,
        })
        if (login.data.verification_required) {
          const auth = getContainer().resolve(Modules.AUTH)
          const [identity] = await auth.listProviderIdentities(
            { entity_id: email, provider: "emailpass" },
            { select: ["auth_identity_id"] },
          )
          const verification = await auth.requestAuthVerification({
            entity_id: email,
            auth_identity_id: identity.auth_identity_id as string,
            entity_type: "email",
            code_provider: "token",
          })
          await auth.confirmAuthVerification({
            auth_identity_id: identity.auth_identity_id as string,
            code: verification.code as string,
            code_provider: "token",
          })
          login = await api.post("/auth/customer/emailpass", {
            email,
            password: PASSWORD,
          })
        }
        return {
          token: login.data.token as string,
          customerId: created.data.customer.id as string,
        }
      }

      const placeOrder = async (email: string, customerId?: string) => {
        const { result } = await createOrderWorkflow(getContainer()).run({
          input: {
            region_id: regionId,
            email,
            ...(customerId ? { customer_id: customerId } : {}),
            currency_code: "pen",
            items: [{ title: "Case", quantity: 2, unit_price: 50 }],
          },
        })
        const query = getContainer().resolve("query")
        const {
          data: [order],
        } = await query.graph({
          entity: "order",
          fields: ["id", "display_id", "created_at", "email", "customer_id"],
          filters: { id: result.id },
        })
        return {
          id: order.id as string,
          displayId: order.display_id as unknown as number,
          customerId: order.customer_id as string | null,
          number: formatOrderNumber(
            order.display_id as unknown as number,
            order.created_at,
          ),
        }
      }

      const track = (number: string, email: string) =>
        api.post("/store/order-tracking", { number, email }, store())

      const cleanThrottles = () => clear(trackingKeys(...usedEmails))

      let redis: Redis

      beforeAll(async () => {
        redis = new Redis(process.env.REDIS_URL as string)
        const {
          result: [apiKey],
        } = await createApiKeysWorkflow(getContainer()).run({
          input: {
            api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
          },
        })
        publishableKey = apiKey.token
        const {
          result: [region],
        } = await createRegionsWorkflow(getContainer()).run({
          input: {
            regions: [
              { name: "Peru", currency_code: "pen", countries: ["pe"] },
            ],
          },
        })
        regionId = region.id
      })

      beforeEach(cleanThrottles)

      afterAll(async () => {
        await cleanThrottles()
        await redis.quit()
        await quitRedisClient()
      })

      describe("GET /store/orders/:id", () => {
        it("answers 200 to the signed-in owner", async () => {
          const owner = await signUp(nextEmail("owner"))
          const order = await placeOrder(
            nextEmail("owner-order"),
            owner.customerId,
          )
          expect(order.customerId).toEqual(owner.customerId)

          const response = await api.get(
            `/store/orders/${order.id}`,
            store(owner.token),
          )

          expect(response.status).toEqual(200)
          expect(response.data.order.id).toEqual(order.id)
        })

        it("answers 404 to another signed-in customer, the same as an unknown id", async () => {
          const owner = await signUp(nextEmail("owner"))
          const other = await signUp(nextEmail("other"))
          const order = await placeOrder(
            nextEmail("owner-order"),
            owner.customerId,
          )

          const foreign = await api.get(
            `/store/orders/${order.id}`,
            store(other.token),
          )
          const unknown = await api.get(
            "/store/orders/order_does_not_exist",
            store(other.token),
          )

          expect(foreign.status).toEqual(404)
          expect(foreign.data).toEqual(unknown.data)
          expect(foreign.data.message).toEqual(NOT_FOUND)
        })

        it("answers 404 to a signed-in customer for a guest order", async () => {
          const customer = await signUp(nextEmail("signed-in"))
          const guest = await placeOrder(nextEmail("guest"))

          const response = await api.get(
            `/store/orders/${guest.id}`,
            store(customer.token),
          )

          expect(response.status).toEqual(404)
        })

        it("answers 401 without a signed-in customer: authentication runs first and never reveals whether the id exists", async () => {
          const guest = await placeOrder(nextEmail("guest"))

          const known = await api.get(`/store/orders/${guest.id}`, store())
          const unknown = await api.get("/store/orders/order_nope", store())

          expect(known.status).toEqual(401)
          expect(unknown.status).toEqual(401)
          expect(known.data).toEqual(unknown.data)
        })
      })

      describe("POST /store/order-tracking", () => {
        it("answers 200 with the order view for the right number and email", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)

          const response = await track(order.number, email)

          expect(response.status).toEqual(200)
          expect(response.data.order).toMatchObject({
            id: order.id,
            number: order.number,
            currency_code: "pen",
            items: [
              expect.objectContaining({
                title: "Case",
                quantity: 2,
                unit_price: 50,
              }),
            ],
          })
          expect(response.data.order.totals.total).toEqual(100)
          expect(response.data.order.created_at).toEqual(expect.any(String))
          expect(JSON.stringify(response.data)).not.toContain(email)
        })

        it("matches the number and the email ignoring case and spaces", async () => {
          const email = nextEmail("Mixed.Case")
          const order = await placeOrder(email)

          const response = await track(
            ` ${order.number} `,
            `  ${email.toUpperCase()} `,
          )

          expect(response.status).toEqual(200)
          expect(response.data.order.number).toEqual(order.number)
        })

        it("answers the same 404 for a wrong email, a wrong year, a malformed number and an unknown order", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)
          const [, year, sequence] = order.number.split("-")
          const wrongYear = `MG-${Number(year) + 1}-${sequence}`
          const unknown = formatOrderNumber(order.displayId + 500, new Date())

          const answers = await Promise.all([
            track(order.number, nextEmail("wrong-email")),
            track(wrongYear, email),
            track("MG-2026-412", email),
            track("not a number", email),
            track(order.number.toLowerCase(), email),
            track(unknown, email),
          ])

          for (const answer of answers) {
            expect(answer.status).toEqual(404)
            expect(answer.data).toEqual(answers[0].data)
          }
          expect(answers[0].data.message).toEqual(NOT_FOUND)
          expect(JSON.stringify(answers[0].data)).not.toContain(email)
        })

        it("answers 400 for a body without number and email, and does not count it", async () => {
          for (let attempt = 0; attempt < 12; attempt++) {
            const response = await api.post(
              "/store/order-tracking",
              { number: "MG-2026-000001" },
              store(),
            )
            expect(response.status).toEqual(400)
          }
          const email = nextEmail("guest")
          const order = await placeOrder(email)
          expect((await track(order.number, email)).status).toEqual(200)
        })

        it("does not count successful lookups", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)

          for (let attempt = 0; attempt < 12; attempt++) {
            expect((await track(order.number, email)).status).toEqual(200)
          }
        })

        it("lets at most 10 of 30 concurrent wrong lookups through, then refuses a correct one (no check-then-count race)", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)
          const wrongEmails = Array.from({ length: 30 }, () =>
            nextEmail("wrong"),
          )

          const answers = await Promise.all(
            wrongEmails.map((wrong) => track(order.number, wrong)),
          )

          const lookedUp = answers.filter((answer) => answer.status === 404)
          const refused = answers.filter((answer) => answer.status === 429)
          expect(lookedUp.length).toBeLessThanOrEqual(10)
          expect(lookedUp.length + refused.length).toEqual(30)
          const ipCounts = await Promise.all(
            CLIENT_IPS.map((ip) =>
              redis.get(throttleKey("order-tracking-ip", ip)),
            ),
          )
          expect(ipCounts.map(Number).reduce((a, b) => a + b, 0)).toEqual(10)

          expect((await track(order.number, email)).status).toEqual(429)
        })

        it("answers 429 from the 11th lookup per IP, and then refuses a correct lookup too", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)

          // Ten failures, each with its own email: only the IP counter fills.
          for (let attempt = 0; attempt < 10; attempt++) {
            const failed = await track(order.number, nextEmail("wrong"))
            expect(failed.status).toEqual(404)
          }

          const refused = await track(order.number, email)
          expect(refused.status).toEqual(429)
          expect(refused.data).toEqual({
            code: "throttled",
            type: "too_many_requests",
            message: "Too many attempts. Try again later.",
          })
        })

        it("answers 429 per email when ten failures were counted for it, even from a clean IP", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)
          const other = nextEmail("other")
          const otherOrder = await placeOrder(other)
          const rule = {
            key: throttleKey("order-tracking-email", email),
            limit: 10,
            windowSeconds: 900,
          }
          for (let attempt = 0; attempt < 10; attempt++) {
            await recordHit([rule])
          }

          expect((await track(order.number, email)).status).toEqual(429)
          // Another email from the same IP is not affected.
          expect((await track(otherOrder.number, other)).status).toEqual(200)
        })

        it("answers 429 and keeps no counter state behind when Redis is down (fail closed)", async () => {
          const email = nextEmail("guest")
          const order = await placeOrder(email)
          const down = new Redis("redis://127.0.0.1:1", {
            lazyConnect: true,
            connectTimeout: 300,
            commandTimeout: 300,
            maxRetriesPerRequest: 0,
            retryStrategy: () => null,
          })
          down.on("error", () => undefined)
          setRedisClient(down)
          try {
            const refused = await track(order.number, email)
            expect(refused.status).toEqual(429)
          } finally {
            setRedisClient(null)
            down.disconnect()
          }

          expect((await track(order.number, email)).status).toEqual(200)
        })
      })
    })
  },
})
