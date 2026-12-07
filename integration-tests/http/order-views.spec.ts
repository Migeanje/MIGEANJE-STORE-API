import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createRegionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { formatOrderNumber } from "../../src/lib/order-number"
import { ORDER_STATUSES } from "../../src/lib/order-status"
import { quitRedisClient } from "../../src/lib/redis-client"
import { clear, throttleKey } from "../../src/lib/throttle"
import {
  createOrderDriver,
  type OrderDriver,
  type PlacedOrder,
} from "../support/orders"
import { verifyCustomerEmail } from "../support/verify-customer"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here. Jest gives each test file its own copy of process.env.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const PASSWORD = "order-views-password"
const NOT_FOUND = "Order was not found"
const MINUTE = 60 * 1000

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("order confirmation and account orders (contract map)", () => {
      let publishableKey: string
      let driver: OrderDriver
      let counter = 0
      const usedEmails = new Set<string>()

      const nextEmail = (label: string) => {
        const email = `${label}-${++counter}@example.com`
        usedEmails.add(email)
        return email
      }

      const store = (options: { token?: string; cookie?: string } = {}) => ({
        headers: {
          "x-publishable-api-key": publishableKey,
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
        validateStatus: () => true,
      })

      // Sign-in needs a verified email (ADR 0004, decision 5).
      const signUp = async (email: string) => {
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email, password: PASSWORD },
        )
        const created = await api.post(
          "/store/customers",
          { email },
          store({ token: registration.data.token }),
        )
        await verifyCustomerEmail(getContainer(), email)
        const login = await api.post("/auth/customer/emailpass", {
          email,
          password: PASSWORD,
        })
        return {
          token: login.data.token as string,
          customerId: created.data.customer.id as string,
        }
      }

      const pg = () =>
        getContainer().resolve(ContainerRegistrationKeys.PG_CONNECTION)

      // Time is moved by rewriting the order's `created_at` in the database,
      // not by faking the clock: the route reads `created_at` and "now" from
      // the same process the HTTP server runs in, and a faked clock would also
      // move the session and Redis timers of every other request.
      const setCreatedAt = async (order: PlacedOrder, createdAt: Date) => {
        await pg().raw('update "order" set created_at = ? where id = ?', [
          createdAt.toISOString(),
          order.id,
        ])
        return {
          ...order,
          number: formatOrderNumber(order.displayId, createdAt),
        }
      }

      const markDraft = async (order: PlacedOrder) => {
        await pg().raw(
          'update "order" set is_draft_order = true where id = ?',
          [order.id],
        )
      }

      const credential = (order: PlacedOrder) =>
        `mg_order=${order.number}.${order.id}`

      const confirmation = (id: string, cookie?: string) =>
        api.get(`/store/order-confirmations/${id}`, store({ cookie }))

      beforeAll(async () => {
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
        driver = await createOrderDriver(getContainer(), {
          regionId: region.id,
        })
      })

      afterAll(async () => {
        await clear(
          [...usedEmails].map((email) =>
            throttleKey("order-tracking-email", email),
          ),
        )
        await quitRedisClient()
      })

      describe("GET /store/order-confirmations/:order_id", () => {
        it("answers 200 with the order view inside the first hour", async () => {
          const email = nextEmail("guest")
          const placed = await driver.placeOrder({ email })
          await driver.pay(placed.id)
          const order = await setCreatedAt(
            placed,
            new Date(Date.now() - 59 * MINUTE),
          )

          const response = await confirmation(order.id, credential(order))

          expect(response.status).toEqual(200)
          expect(response.data.order).toEqual(
            expect.objectContaining({
              id: order.id,
              number: order.number,
              currency_code: "pen",
              status: "pagado",
            }),
          )
          expect(ORDER_STATUSES).toContain(response.data.order.status)
          expect(response.data.order.items).toHaveLength(1)
          expect(response.data.order.totals.total).toEqual(100)
        })

        it("carries no email, address or customer id", async () => {
          const email = nextEmail("guest")
          const placed = await driver.placeOrder({ email })

          const response = await confirmation(placed.id, credential(placed))

          expect(response.status).toEqual(200)
          const body = JSON.stringify(response.data)
          expect(body).not.toContain(email)
          expect(body).not.toMatch(/email|address|customer_id/i)
        })

        it("answers 404 once the first hour has passed", async () => {
          const placed = await driver.placeOrder({ email: nextEmail("guest") })
          const order = await setCreatedAt(
            placed,
            new Date(Date.now() - 61 * MINUTE),
          )

          const expired = await confirmation(order.id, credential(order))
          const unknown = await confirmation(
            "order_does_not_exist",
            credential(order),
          )

          expect(expired.status).toEqual(404)
          expect(expired.data).toEqual(unknown.data)
          expect(expired.data.message).toEqual(NOT_FOUND)
        })

        it("answers the same 404 for a missing, wrong or malformed cookie", async () => {
          const order = await driver.placeOrder({ email: nextEmail("guest") })
          const other = await driver.placeOrder({ email: nextEmail("guest") })
          const unknown = await confirmation("order_does_not_exist")

          const cookies: Array<string | undefined> = [
            undefined,
            "mg_order=",
            "mg_order=garbage",
            `mg_order=${order.number}`,
            `mg_order=${order.id}`,
            `mg_order=${order.id}.${order.number}`,
            `mg_order=${other.number}.${other.id}`,
            `mg_order=${order.number}.${other.id}`,
            `mg_order=${other.number}.${order.id}`,
            `mg_order=${order.number.toLowerCase()}.${order.id}`,
            `mg_order=${order.number}.${order.id}x`,
            `other_cookie=${order.number}.${order.id}`,
          ]
          for (const cookie of cookies) {
            const response = await confirmation(order.id, cookie)
            expect({ cookie, status: response.status }).toEqual({
              cookie,
              status: 404,
            })
            expect(response.data).toEqual(unknown.data)
          }
          expect(unknown.data.message).toEqual(NOT_FOUND)
        })

        it("answers 404 for a draft order even with its cookie", async () => {
          const draft = await driver.placeOrder({ email: nextEmail("guest") })
          await markDraft(draft)

          const response = await confirmation(draft.id, credential(draft))

          expect(response.status).toEqual(404)
          expect(response.data.message).toEqual(NOT_FOUND)
        })
      })

      describe("GET /store/customers/me/orders", () => {
        const list = (token?: string, query = "") =>
          api.get(`/store/customers/me/orders${query}`, store({ token }))

        it("answers 401 to an anonymous caller", async () => {
          const response = await list()
          expect(response.status).toEqual(401)
        })

        it("lists own orders and guest orders by the verified email, newest first", async () => {
          const email = nextEmail("buyer")
          const buyer = await signUp(email)
          const other = await signUp(nextEmail("other"))
          const now = Date.now()

          const own = await setCreatedAt(
            await driver.placeOrder({
              email: nextEmail("other-email"),
              customerId: buyer.customerId,
            }),
            new Date(now - 3 * 60 * MINUTE),
          )
          const guest = await setCreatedAt(
            await driver.placeOrder({ email, quantity: 3 }),
            new Date(now - 1 * 60 * MINUTE),
          )
          const shouted = await setCreatedAt(
            await driver.placeOrder({ email: email.toUpperCase() }),
            new Date(now - 2 * 60 * MINUTE),
          )
          const foreign = await driver.placeOrder({
            email: nextEmail("other-owner"),
            customerId: other.customerId,
          })
          const stranger = await driver.placeOrder({
            email: nextEmail("nobody"),
          })
          const draft = await driver.placeOrder({ email })
          await markDraft(draft)
          await driver.pay(guest.id)

          const response = await list(buyer.token)

          expect(response.status).toEqual(200)
          expect(response.data.orders.map((o: { id: string }) => o.id)).toEqual(
            [guest.id, shouted.id, own.id],
          )
          expect(response.data.count).toEqual(3)
          expect(response.data.orders[0]).toEqual({
            id: guest.id,
            number: guest.number,
            created_at: expect.any(String),
            status: "pagado",
            total: 150,
            currency_code: "pen",
            item_count: 3,
          })
          const ids = JSON.stringify(response.data)
          for (const excluded of [foreign, stranger, draft]) {
            expect(ids).not.toContain(excluded.id)
          }
          expect(ids).not.toMatch(/email|address/i)
        })

        it("matches the email exactly, ignoring case only", async () => {
          const email = nextEmail("wild_card")
          const buyer = await signUp(email)
          const lookalike = await driver.placeOrder({
            email: email.replace("wild_card", "wildXcard"),
          })
          const prefixed = await driver.placeOrder({ email: `x${email}` })
          const mine = await driver.placeOrder({ email: email.toUpperCase() })

          const response = await list(buyer.token)

          expect(response.status).toEqual(200)
          expect(response.data.orders.map((o: { id: string }) => o.id)).toEqual(
            [mine.id],
          )
          expect(JSON.stringify(response.data)).not.toContain(lookalike.id)
          expect(JSON.stringify(response.data)).not.toContain(prefixed.id)
        })

        it("never reads the email from the request", async () => {
          const buyer = await signUp(nextEmail("buyer"))
          const victimEmail = nextEmail("victim")
          const victimOrder = await driver.placeOrder({ email: victimEmail })

          const response = await api.get(
            `/store/customers/me/orders?email=${encodeURIComponent(victimEmail)}`,
            {
              ...store({ token: buyer.token }),
              data: { email: victimEmail },
            },
          )

          expect(response.status).toEqual(200)
          expect(JSON.stringify(response.data)).not.toContain(victimOrder.id)
          expect(response.data.orders).toEqual([])
        })

        it("paginates with limit and offset and refuses a bad page", async () => {
          const email = nextEmail("pager")
          const buyer = await signUp(email)
          const now = Date.now()
          const orders: PlacedOrder[] = []
          for (const hours of [3, 2, 1]) {
            orders.push(
              await setCreatedAt(
                await driver.placeOrder({ email }),
                new Date(now - hours * 60 * MINUTE),
              ),
            )
          }

          const second = await list(buyer.token, "?limit=1&offset=1")
          expect(second.status).toEqual(200)
          expect(second.data.orders.map((o: { id: string }) => o.id)).toEqual([
            orders[1].id,
          ])
          expect(second.data).toEqual(
            expect.objectContaining({ count: 3, limit: 1, offset: 1 }),
          )

          for (const query of [
            "?limit=0",
            "?limit=51",
            "?limit=x",
            "?offset=-1",
          ]) {
            const bad = await list(buyer.token, query)
            expect({ query, status: bad.status }).toEqual({
              query,
              status: 400,
            })
          }
        })
      })
    })
  },
})
