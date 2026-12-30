import type {
  INotificationModuleService,
  IPaymentModuleService,
} from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import settleUnknownPayments from "../../src/jobs/settle-unknown-payments"
import { quitRedisClient } from "../../src/lib/redis-client"
import { runPaymentReport } from "../../src/workflows/payment-report/run"
import {
  type Checkout,
  type CheckoutStore,
  checkoutDriver,
  setupCheckoutStore,
} from "../support/checkout"
import {
  type CulqiSimulator,
  type Operation,
  startCulqiServer,
} from "../support/culqi-server"

jest.setTimeout(240 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here and restored after the file.
const CULQI_PORT = 47914
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "settle-payment-test-secret",
  CULQI_SECRET_KEY: "sk_test_simulated",
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

type Session = {
  id: string
  status: string
  data: Record<string, unknown>
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("a payment that stays unknown (F3c S14)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      const shop = checkoutDriver(api, () => store)

      const job = () => settleUnknownPayments(getContainer())

      const sessionsOf = async (checkout: Checkout) =>
        (await getContainer()
          .resolve<IPaymentModuleService>(Modules.PAYMENT)
          .listPaymentSessions({
            payment_collection_id: checkout.collectionId,
          })) as unknown as Session[]

      const notifications = () =>
        getContainer().resolve<INotificationModuleService>(Modules.NOTIFICATION)

      const emailsAbout = async (sessionId: string) =>
        (
          await notifications().listNotifications({
            resource_id: sessionId,
          } as object)
        )
          .map((sent) => sent.template)
          .sort()

      const alertsAbout = async (sessionId: string) =>
        (await notifications().listNotifications({ channel: "admin-alert" }))
          .map((sent) => String(sent.data?.text))
          .filter((text) => text.includes(sessionId))

      const orderIdsOf = async (cartId: string) => {
        const { data } = await getContainer()
          .resolve("query")
          .graph({
            entity: "order_cart",
            fields: ["order_id"],
            filters: { cart_id: cartId },
          })
        return data.map((row: { order_id: string }) => row.order_id)
      }

      const refundPosts = () =>
        culqi.requests.filter(
          (r) => r.method === "POST" && r.path === "/v2/refunds",
        ).length

      /** How many charge and refund requests Culqi ever received. */
      const expectRequests = (charges: number) => {
        expect(culqi.chargePosts()).toBe(charges)
        expect(refundPosts()).toBe(0)
      }

      const pay = async (
        checkout: Checkout,
        sessionId = checkout.sessionId,
      ) => {
        await shop.sendClientData(
          checkout,
          { token_id: culqi.newToken() },
          sessionId,
        )
        return shop.complete(checkout)
      }

      /**
       * The provider remembers an unanswered charge for 2 minutes, in memory.
       * Ageing the database cannot age that, so it is dropped as real time would.
       */
      const forgetUnanswered = () => {
        const payments = getContainer().resolve(Modules.PAYMENT) as unknown as {
          paymentProviderService_: {
            retrieveProvider: (id: string) => {
              unanswered_: Map<string, number>
            }
          }
        }
        payments.paymentProviderService_
          .retrieveProvider("pp_culqi_culqi")
          .unanswered_.clear()
      }

      /** Makes the unknown attempt `minutes` old, in the database. */
      const age = async (sessionId: string, minutes: number) => {
        if (minutes >= 2) forgetUnanswered()
        const at = Date.now() - minutes * 60_000
        await getContainer()
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw(
            "update payment_session set data = data || ?::jsonb where id = ?",
            [
              JSON.stringify({ attempted_at: at, unknown_since: at }),
              sessionId,
            ],
          )
      }

      const unknownCheckout = async () => {
        const checkout = await shop.start()
        expect((await pay(checkout)).status).toBe(400)
        const [session] = await sessionsOf(checkout)
        expect(session.data.charge_status).toBe("unknown")
        return checkout
      }

      /** The request never made a charge, and its answer was lost. */
      const lostWithoutCharge = () => {
        culqi.script("createCharge", { status: 503 })
        return unknownCheckout()
      }

      /** The charge is stored, but its answer and the second lookup are lost. */
      const lostWithCharge = async () => {
        culqi.script("createCharge", "drop")
        culqi.script("listCharges", "approve", { status: 503 })
        const checkout = await unknownCheckout()
        expect(culqi.charges).toHaveLength(1)
        return checkout
      }

      const requested = async (operation: Operation) => {
        const path = operation === "listCharges" ? "/v2/charges" : ""
        const seen = () =>
          culqi.requests.filter((r) => r.method === "GET" && r.path === path)
            .length
        const before = seen()
        while (seen() === before) {
          await new Promise((done) => setTimeout(done, 20))
        }
      }

      /** Pays a settled cart with the new session the storefront would open. */
      const payAgain = async (checkout: Checkout) => {
        const sessionId = await shop.newSession(checkout.collectionId)
        expect(sessionId).not.toBe(checkout.sessionId)
        const response = await pay(checkout, sessionId)
        expect(response.status).toBe(200)
        expect(response.data.type).toBe("order")
        expect(culqi.charges).toHaveLength(1)
        expect(await orderIdsOf(checkout.cartId)).toEqual([
          response.data.order.id,
        ])
      }

      beforeAll(async () => {
        culqi = await startCulqiServer({ port: CULQI_PORT })
        store = await setupCheckoutStore(getContainer(), api)
      })

      beforeEach(() => culqi.reset())

      afterAll(async () => {
        await culqi.close()
        await quitRedisClient()
        for (const [name, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      })

      it("frees the cart after 15 minutes, and it is paid once", async () => {
        const checkout = await lostWithoutCharge()
        const { sessionId } = checkout

        await job()

        expect(await sessionsOf(checkout)).toHaveLength(1)
        expect(await emailsAbout(sessionId)).toEqual([])

        await age(sessionId, 14)
        await job()

        expect(await sessionsOf(checkout)).toHaveLength(1)
        expect(await emailsAbout(sessionId)).toEqual(["payment-pending"])
        expectRequests(1)

        await age(sessionId, 16)
        await job()

        expect(await sessionsOf(checkout)).toEqual([])
        expect(await emailsAbout(sessionId)).toEqual([
          "payment-pending",
          "payment-settled",
        ])
        expect(await alertsAbout(sessionId)).toEqual([])
        expectRequests(1)
        const sent = await notifications().listNotifications({
          resource_id: sessionId,
        } as object)
        expect(sent.map((n) => [n.to, n.status])).toEqual([
          [checkout.email, "success"],
          [checkout.email, "success"],
        ])

        await payAgain(checkout)
        expectRequests(2)
      })

      it("finds it after new client data put the session back in pending", async () => {
        const checkout = await lostWithoutCharge()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        const [session] = await sessionsOf(checkout)
        expect(session).toMatchObject({
          status: "pending",
          data: { charge_status: "unknown" },
        })

        await age(checkout.sessionId, 16)
        await job()

        expect(await sessionsOf(checkout)).toEqual([])
        expectRequests(1)
      })

      it("changes nothing when there is a charge, and alerts once", async () => {
        const checkout = await lostWithCharge()
        const { sessionId } = checkout
        await age(sessionId, 16)

        await job()
        await job()

        const [session] = await sessionsOf(checkout)
        expect(session).toMatchObject({
          id: sessionId,
          data: { charge_status: "unknown" },
        })
        const alerts = await alertsAbout(sessionId)
        expect(alerts).toEqual([
          expect.stringContaining(String(culqi.charges[0].body.id)),
        ])
        expect(alerts[0]).not.toContain("@")
        expect(await emailsAbout(sessionId)).toEqual(["payment-pending"])
        expectRequests(1)
      })

      it("adopts a charge that Culqi lists after the settlement", async () => {
        const checkout = await lostWithCharge()
        const late = culqi.charges.splice(0)
        await age(checkout.sessionId, 16)

        await job()

        expect(await sessionsOf(checkout)).toEqual([])
        culqi.charges.push(...late)

        await payAgain(checkout)
        expectRequests(1)
      })

      it.each([
        ["without a new order", false, /Cobro sin pedido/i],
        ["after the customer paid again", true, /Cobro doble/i],
      ])(
        "still reports a charge listed late %s",
        async (_name, again, title) => {
          const checkout = await lostWithCharge()
          const late = culqi.charges.splice(0)
          await age(checkout.sessionId, 16)
          await job()
          if (again) await payAgain(checkout)
          culqi.charges.push(...late)
          culqi.charges.sort((a, b) => b.at - a.at)

          // Past the report's 30 minutes of grace.
          await runPaymentReport(getContainer(), {
            now: Date.now() + 31 * 60_000,
          })

          const reports = (
            await notifications().listNotifications({ channel: "admin-alert" })
          ).map((sent) => String(sent.data?.text))
          const report = reports.find((text) =>
            text.includes(String(late[0].body.id)),
          )
          expect(report).toMatch(title)
        },
      )

      it("tells nobody about a payment that a waiting completion settles", async () => {
        const checkout = await lostWithCharge()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        await age(checkout.sessionId, 16)
        culqi.script("listCharges", { delayMs: 1500 })

        const looking = requested("listCharges")
        const running = job()
        await looking
        const response = await shop.complete(checkout)
        await running

        expect(response.data.type).toBe("order")
        expect(await emailsAbout(checkout.sessionId)).toEqual([])
        expect(await alertsAbout(checkout.sessionId)).toEqual([])
        expectRequests(1)
      })

      it("changes nothing while Culqi is down", async () => {
        const checkout = await lostWithoutCharge()
        await age(checkout.sessionId, 16)
        culqi.script("listCharges", { status: 503 })

        await job()

        expect(await sessionsOf(checkout)).toHaveLength(1)
        expect(await emailsAbout(checkout.sessionId)).toEqual([
          "payment-pending",
        ])
        expectRequests(1)
      })

      it("leaves a session to the completion that holds the cart", async () => {
        const checkout = await lostWithoutCharge()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        await age(checkout.sessionId, 16)
        culqi.script("listCharges", { delayMs: 3000 })

        const looking = requested("listCharges")
        const completing = shop.complete(checkout)
        await looking
        await job()
        const response = await completing

        expect(response.data.type).toBe("order")
        expect(culqi.charges).toHaveLength(1)
        expect(await orderIdsOf(checkout.cartId)).toHaveLength(1)
        expect(await emailsAbout(checkout.sessionId)).toEqual([])
        expectRequests(2)
      })

      it("settles under the lock a completion waits for", async () => {
        const checkout = await lostWithoutCharge()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        await age(checkout.sessionId, 16)
        culqi.script("listCharges", { delayMs: 1500 })

        const looking = requested("listCharges")
        const running = job()
        await looking
        const response = await shop.complete(checkout)
        await running

        expect(response.status).not.toBe(200)
        expect(await sessionsOf(checkout)).toEqual([])
        expect(await orderIdsOf(checkout.cartId)).toEqual([])
        expectRequests(1)

        await payAgain(checkout)
        expectRequests(2)
      })

      it("settles once when two runs overlap", async () => {
        const checkout = await lostWithoutCharge()
        const { sessionId } = checkout
        await age(sessionId, 3)
        await Promise.all([job(), job()])
        await age(sessionId, 16)
        culqi.script("listCharges", { delayMs: 1500 })

        await Promise.all([job(), job()])

        expect(await sessionsOf(checkout)).toEqual([])
        expect(await emailsAbout(sessionId)).toEqual([
          "payment-pending",
          "payment-settled",
        ])
        expect(await alertsAbout(sessionId)).toEqual([])
        expectRequests(1)
      })

      it("leaves a completed cart alone", async () => {
        const checkout = await shop.start()
        expect((await pay(checkout)).status).toBe(200)
        const { sessionId } = checkout
        await getContainer()
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw(
            "update payment_session set status = 'error', data = data || ?::jsonb where id = ?",
            [JSON.stringify({ charge_status: "unknown" }), sessionId],
          )
        await age(sessionId, 16)
        const requests = culqi.requests.length

        await job()

        expect(await sessionsOf(checkout)).toHaveLength(1)
        expect(await emailsAbout(sessionId)).toEqual([])
        expect(culqi.requests).toHaveLength(requests)
        expectRequests(1)
      })
    })
  },
})
