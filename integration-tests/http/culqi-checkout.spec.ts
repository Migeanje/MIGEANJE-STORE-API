import type { IPaymentModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { quitRedisClient } from "../../src/lib/redis-client"
import {
  CART_TOTAL_CENTS,
  type Checkout,
  type CheckoutStore,
  checkoutDriver,
  setupCheckoutStore,
} from "../support/checkout"
import { type CulqiSimulator, startCulqiServer } from "../support/culqi-server"

jest.setTimeout(240 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here and restored after the file.
const CULQI_PORT = 47913
const SECRET_KEY = "sk_test_simulated"
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "culqi-checkout-test-secret",
  CULQI_SECRET_KEY: SECRET_KEY,
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

const UNAUTHORIZED = (sessionId: string) => ({
  type: "not_allowed",
  message: `Session: ${sessionId} was not authorized with the provider.`,
})
const UNPAID = "The order of this cart has no authorized or captured payment"

const AUTHENTICATION_3DS = {
  eci: "05",
  xid: "Y2FyZGluYWxjb21tZXJjZWF1dGg=",
  cavv: "AAABAWFlmQAAAABjRWWZEEFgFz+=",
  protocolVersion: "2.1.0",
  directoryServerTransactionId: "88debaf5-9dc1-4b1c-9a0d-000000000000",
}

type Session = {
  id: string
  status: string
  data: Record<string, unknown>
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("Culqi checkout against the simulated API (ADR 0005)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      const shop = checkoutDriver(api, () => store)

      const payments = () =>
        getContainer().resolve<IPaymentModuleService>(Modules.PAYMENT)

      const sessionsOf = async (checkout: Checkout) =>
        (await payments().listPaymentSessions({
          payment_collection_id: checkout.collectionId,
        })) as unknown as Session[]

      const sessionOf = async (checkout: Checkout) => {
        const sessions = await sessionsOf(checkout)
        expect(sessions).toHaveLength(1)
        return sessions[0]
      }

      const paymentsOf = (checkout: Checkout) =>
        payments().listPayments(
          { payment_collection_id: checkout.collectionId } as object,
          { relations: ["refunds", "captures"] },
        )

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

      /** Sends a token and completes: one payment attempt. */
      const pay = async (
        checkout: Checkout,
        extra: Record<string, unknown> = {},
        sessionId = checkout.sessionId,
      ) => {
        await shop.sendClientData(
          checkout,
          { token_id: culqi.newToken(), ...extra },
          sessionId,
        )
        return shop.complete(checkout)
      }

      const adminOrder = async (orderId: string) =>
        (
          await shop.ok(
            api.get(
              `/admin/orders/${orderId}?fields=id,display_id,created_at,email,payment_status,total`,
              shop.admin(),
            ),
          )
        ).order

      const track = async (orderId: string) => {
        const order = await adminOrder(orderId)
        const year = new Date(order.created_at).getUTCFullYear()
        const number = `MG-${year}-${String(order.display_id).padStart(6, "0")}`
        const { order: view } = await shop.ok(
          api.post(
            "/store/order-tracking",
            { number, email: order.email },
            shop.options(),
          ),
        )
        return view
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

      it("1. charges the exact total once and places a paid order", async () => {
        const checkout = await shop.start()
        const token = culqi.newToken()
        await shop.sendClientData(checkout, { token_id: token })

        const response = await shop.complete(checkout)

        expect(response.status).toBe(200)
        expect(response.data.type).toBe("order")
        expect(culqi.chargePosts()).toBe(1)
        expect(culqi.charges).toHaveLength(1)
        expect(culqi.refunds).toHaveLength(0)
        expect(culqi.charges[0].body).toMatchObject({
          amount: CART_TOTAL_CENTS,
          currency_code: "PEN",
          metadata: {
            medusa_session_id: checkout.sessionId,
            medusa_payment_collection_id: checkout.collectionId,
          },
        })
        const orderId = response.data.order.id
        expect(await orderIdsOf(checkout.cartId)).toEqual([orderId])
        expect((await adminOrder(orderId)).payment_status).toBe("captured")
        const view = await track(orderId)
        expect(view.status).toBe("pagado")

        const [payment] = await paymentsOf(checkout)
        expect(payment.data).toMatchObject({
          charge_id: culqi.charges[0].body.id,
          charge_status: "captured",
          amount_cents: CART_TOTAL_CENTS,
        })
        expect(payment.data).not.toHaveProperty("client")
        expect(payment.data).not.toHaveProperty("email")
        expect(payment.data).not.toHaveProperty("token_id")
        const exposed = JSON.stringify([payment, response.data, view])
        expect(exposed).not.toContain(token)
        expect(exposed).not.toContain(SECRET_KEY)
        expect(JSON.stringify(view)).not.toContain(checkout.email)

        // Medusa merges session data, so the spent token stays there (S11).
        const cart = await shop.getCart(checkout.cartId)
        const [session] = cart.payment_collection.payment_sessions
        expect(session.data.client).toEqual({
          token_id: token,
          email: checkout.email,
        })
        expect(JSON.stringify(cart)).not.toContain(SECRET_KEY)
      })

      describe("2. what complete answers when the payment does not pass (S2)", () => {
        const observe = async (checkout: Checkout) => {
          const response = await pay(checkout)
          const session = await sessionOf(checkout)
          const cart = await shop.getCart(checkout.cartId)
          const seen = cart.payment_collection.payment_sessions[0]
          // The storefront reads the reason from the cart, not from complete.
          expect(seen.status).toBe(session.status)
          expect(seen.data).toEqual(session.data)
          expect(await orderIdsOf(checkout.cartId)).toEqual([])
          expect(await paymentsOf(checkout)).toEqual([])
          expect(response.status).toBe(400)
          expect(response.data).toEqual(UNAUTHORIZED(checkout.sessionId))
          return session
        }
        const base = (checkout: Checkout) => ({
          payment_collection_id: checkout.collectionId,
          amount_cents: CART_TOTAL_CENTS,
          currency_code: "pen",
          client: { email: checkout.email, token_id: expect.any(String) },
        })
        const untouched = {
          charge_id: null,
          refunds: null,
          canceled_cents: null,
          threeds_stale_hash: null,
        }

        it("a decline", async () => {
          culqi.script("createCharge", { decline: "insufficient_funds" })
          const checkout = await shop.start()

          const session = await observe(checkout)

          expect(session.status).toBe("error")
          expect(session.data).toEqual({
            ...base(checkout),
            ...untouched,
            charge_status: "declined",
            decline_reason: "declined",
            denied_charge_ids: [culqi.charges[0].body.id],
            attempted_at: null,
            unknown_since: null,
            threeds_token_hash: null,
          })

          // Without new client data the session is not processable.
          const again = await shop.complete(checkout)
          expect(again.status).toBe(400)
          expect(again.data).toEqual({
            type: "invalid_data",
            message: "Payment sessions are required to complete cart",
          })
          expect(culqi.chargePosts()).toBe(1)
        })

        it("a REVIEW (3DS)", async () => {
          culqi.script("createCharge", "review")
          const checkout = await shop.start()

          const session = await observe(checkout)

          expect(session.status).toBe("requires_more")
          expect(session.data).toEqual({
            ...base(checkout),
            ...untouched,
            charge_status: "requires_3ds",
            decline_reason: null,
            denied_charge_ids: null,
            attempted_at: null,
            unknown_since: null,
            threeds_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
            threeds_stale_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
          })
        })

        it("an unknown outcome", async () => {
          culqi.script("createCharge", { status: 500 })
          const checkout = await shop.start()

          const session = await observe(checkout)

          expect(session.status).toBe("error")
          expect(session.data).toEqual({
            ...base(checkout),
            ...untouched,
            charge_status: "unknown",
            decline_reason: "pending",
            denied_charge_ids: null,
            attempted_at: expect.any(Number),
            unknown_since: expect.any(Number),
            threeds_token_hash: null,
          })
        })
      })

      it("3. charges once with a new token after a decline", async () => {
        culqi.script("createCharge", { decline: "insufficient_funds" })
        const checkout = await shop.start()
        expect((await pay(checkout)).status).toBe(400)

        const response = await pay(checkout)

        expect(response.status).toBe(200)
        expect(response.data.type).toBe("order")
        expect(culqi.chargePosts()).toBe(2)
        const approved = culqi.charges.filter(
          (c) => c.body.outcome.type === "venta_exitosa",
        )
        expect(approved).toHaveLength(1)
        const [payment] = await paymentsOf(checkout)
        expect(payment.data?.charge_id).toBe(approved[0].body.id)
      })

      it("4. completes after the 3DS authentication", async () => {
        culqi.script("createCharge", "review")
        const checkout = await shop.start()
        const token = culqi.newToken()
        await shop.sendClientData(checkout, { token_id: token })
        expect((await shop.complete(checkout)).status).toBe(400)
        expect(culqi.charges).toHaveLength(0)

        await shop.sendClientData(checkout, {
          token_id: token,
          authentication_3DS: AUTHENTICATION_3DS,
        })
        const response = await shop.complete(checkout)

        expect(response.status).toBe(200)
        expect(response.data.type).toBe("order")
        expect(culqi.charges).toHaveLength(1)
        expect(culqi.chargePosts()).toBe(2)
        const last = culqi.requests.filter((r) => r.method === "POST").at(-1)
        expect(last?.body?.authentication_3DS).toEqual(AUTHENTICATION_3DS)
      })

      describe("5. the answer is lost after Culqi stored the charge", () => {
        /** The charge is stored, but its answer and the second lookup are lost. */
        const loseTheAnswer = async () => {
          culqi.script("createCharge", "drop")
          culqi.script("listCharges", "approve", { status: 503 })
          const checkout = await shop.start()
          expect((await pay(checkout)).status).toBe(400)
          expect((await sessionOf(checkout)).data.charge_status).toBe("unknown")
          expect(culqi.charges).toHaveLength(1)
          return checkout
        }

        it("adopts it within the same completion when the lookup works", async () => {
          culqi.script("createCharge", "drop")
          const checkout = await shop.start()

          const response = await pay(checkout)

          expect(response.data.type).toBe("order")
          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.charges).toHaveLength(1)
        })

        it("adopts it on the retry", async () => {
          const checkout = await loseTheAnswer()

          const response = await pay(checkout)

          expect(response.status).toBe(200)
          expect(response.data.type).toBe("order")
          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.charges).toHaveLength(1)
          const [payment] = await paymentsOf(checkout)
          expect(payment.data?.charge_id).toBe(culqi.charges[0].body.id)
        })

        it("never charges again when the total changed in between", async () => {
          const checkout = await loseTheAnswer()
          await shop.ok(
            api.post(
              `/store/carts/${checkout.cartId}/line-items`,
              { variant_id: store.variantId, quantity: 1 },
              shop.options(),
            ),
          )
          // Medusa drops the session when the total changes.
          expect(await sessionsOf(checkout)).toEqual([])
          const sessionId = await shop.newSession(checkout.collectionId)
          expect(sessionId).not.toBe(checkout.sessionId)

          const response = await pay(checkout, {}, sessionId)

          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.charges).toHaveLength(1)
          expect(response.status).toBe(400)
          expect(response.data).toEqual(UNAUTHORIZED(sessionId))
          const session = await sessionOf(checkout)
          expect(session.data).toMatchObject({
            charge_status: "unknown",
            decline_reason: "pending",
          })
          expect(await orderIdsOf(checkout.cartId)).toEqual([])
        })
      })

      describe("6. repeated completions", () => {
        it("gives one order and one charge to two concurrent completions", async () => {
          const checkout = await shop.start()
          await shop.sendClientData(checkout, { token_id: culqi.newToken() })
          // Slow lookups, so the two requests are sure to overlap.
          culqi.script("listCharges", { delayMs: 1500 }, { delayMs: 1500 })

          const answers = await Promise.all([
            shop.complete(checkout),
            shop.complete(checkout),
          ])

          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.charges).toHaveLength(1)
          expect(await orderIdsOf(checkout.cartId)).toHaveLength(1)
          expect(answers.map((a) => a.status)).toEqual([200, 200])
          expect(answers[0].data.order.id).toBe(answers[1].data.order.id)
          expect(await paymentsOf(checkout)).toHaveLength(1)
        })

        it("returns the same order to a completion repeated after success", async () => {
          const checkout = await shop.start()
          const first = await pay(checkout)
          const requests = culqi.requests.length

          const again = await shop.complete(checkout)

          expect(again.status).toBe(200)
          expect(again.data.order.id).toBe(first.data.order.id)
          expect(culqi.requests).toHaveLength(requests)
          expect(culqi.charges).toHaveLength(1)
          expect(await paymentsOf(checkout)).toHaveLength(1)
        })
      })

      it("7. refunds once when the completion fails after the charge, and charges anew on retry", async () => {
        const checkout = await shop.start()
        const orders = getContainer().resolve(Modules.ORDER)
        const failure = jest
          .spyOn(orders, "addOrderTransactions")
          .mockRejectedValueOnce(new Error("forced failure after the charge"))

        const failed = await pay(checkout)
        failure.mockRestore()

        expect(failed.status).toBe(500)
        expect(culqi.charges).toHaveLength(1)
        expect(culqi.refunds).toHaveLength(1)
        expect(culqi.refunds[0].body).toMatchObject({
          charge_id: culqi.charges[0].body.id,
          amount: CART_TOTAL_CENTS,
          reason: "solicitud_comprador",
        })
        expect(
          culqi.requests.filter(
            (r) => r.method === "POST" && r.path === "/v2/refunds",
          ),
        ).toHaveLength(1)
        expect(await orderIdsOf(checkout.cartId)).toEqual([])

        const recreated = await sessionOf(checkout)
        expect(recreated.id).not.toBe(checkout.sessionId)
        expect(recreated.status).toBe("pending")
        // Every provider-owned key starts clean. Medusa seeds the new session
        // with the old data and merges, so `client` and its spent token stay.
        expect(recreated.data).toEqual({
          client: { email: checkout.email, token_id: expect.any(String) },
          payment_collection_id: checkout.collectionId,
          amount_cents: CART_TOTAL_CENTS,
          currency_code: "pen",
          charge_status: null,
          charge_id: null,
          decline_reason: null,
          denied_charge_ids: null,
          refunds: null,
          canceled_cents: null,
          attempted_at: null,
          unknown_since: null,
          threeds_token_hash: null,
          threeds_stale_hash: null,
        })

        // Completing again without a new token sends the spent one: refused.
        expect((await shop.complete(checkout)).status).toBe(400)
        expect(culqi.charges).toHaveLength(1)
        expect((await sessionOf(checkout)).data).toMatchObject({
          charge_status: "failed",
          decline_reason: "try_again",
        })

        const retry = await pay(checkout, {}, recreated.id)

        expect(retry.status).toBe(200)
        expect(retry.data.type).toBe("order")
        expect(culqi.chargePosts()).toBe(3)
        expect(culqi.charges).toHaveLength(2)
        expect(culqi.refunds).toHaveLength(1)
        const session = await sessionOf(checkout)
        expect(session.data.charge_id).not.toBe(culqi.refunds[0].body.charge_id)
      })

      it("7b. never places an order on a charge the compensation refunded", async () => {
        const checkout = await shop.start()
        const orders = getContainer().resolve(Modules.ORDER)
        const failure = jest
          .spyOn(orders, "addOrderTransactions")
          .mockRejectedValueOnce(new Error("forced"))
        // Culqi refunds, but neither its answer nor the list arrives.
        culqi.script("createRefund", "drop")
        culqi.script(
          "listRefunds",
          "approve",
          ...Array(12).fill({ status: 503 }),
        )
        await pay(checkout)
        failure.mockRestore()
        expect(culqi.charges[0].body.amount_refunded).toBe(CART_TOTAL_CENTS)

        const again = await shop.complete(checkout)

        expect(again.status).toBe(400)
        expect(again.data.message).toMatch(/under review/)
        expect(culqi.chargePosts()).toBe(1)
        expect(await orderIdsOf(checkout.cartId)).toEqual([])
      })

      it("8. refuses to report success for an order whose authorization never finished", async () => {
        const checkout = await shop.start()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        // The crash: Culqi has charged, and the process dies before the answer
        // is written. Everything the workflow stored before stays.
        const providers = (
          payments() as unknown as {
            paymentProviderService_: {
              authorizePayment: (...args: unknown[]) => Promise<unknown>
            }
          }
        ).paymentProviderService_
        const real = providers.authorizePayment.bind(providers)
        let die = (_error: Error) => {}
        let charged = () => {}
        const atCrash = new Promise<void>((resolve) => {
          charged = resolve
        })
        const crash = jest
          .spyOn(providers, "authorizePayment")
          .mockImplementationOnce(async (...args) => {
            await real(...args)
            charged()
            return new Promise((_, reject) => {
              die = reject
            })
          })
        const first = shop.complete(checkout)
        try {
          await atCrash
          // A restart would also drop the in-memory cart lock.
          await getContainer().resolve(Modules.LOCKING).release(checkout.cartId)

          const [orderId] = await orderIdsOf(checkout.cartId)
          expect(orderId).toEqual(expect.any(String))
          expect(await paymentsOf(checkout)).toEqual([])
          expect((await sessionOf(checkout)).status).toBe("pending")
          expect(culqi.charges).toHaveLength(1)

          const again = await shop.complete(checkout)

          expect(again.status).toBe(400)
          expect(again.data).toEqual({ type: "not_allowed", message: UNPAID })
          expect(culqi.chargePosts()).toBe(1)
          expect(await orderIdsOf(checkout.cartId)).toEqual([orderId])
        } finally {
          // Lets the abandoned request end, after the assertions.
          die(new Error("process died"))
          await first
          crash.mockRestore()
        }
      })

      it("9. ignores charge fields planted by the caller", async () => {
        const planted = {
          charge_id: "chr_test_planted000000000",
          charge_status: "captured",
          amount_cents: 100,
        }
        const checkout = await shop.start("buyer@example.com", planted)
        expect((await sessionOf(checkout)).data).toMatchObject({
          charge_id: null,
          charge_status: null,
          amount_cents: CART_TOTAL_CENTS,
        })

        const response = await pay(checkout, planted)

        expect(response.data.type).toBe("order")
        expect(culqi.chargePosts()).toBe(1)
        expect(culqi.charges[0].body.amount).toBe(CART_TOTAL_CENTS)
        const [payment] = await paymentsOf(checkout)
        expect(payment.data?.charge_id).toBe(culqi.charges[0].body.id)
      })

      const isRefundPost = (request: { method: string; path: string }) =>
        request.method === "POST" && request.path === "/v2/refunds"

      describe("10. money back through the admin routes", () => {
        const paid = async () => {
          const checkout = await shop.start()
          const response = await pay(checkout)
          expect(response.data.type).toBe("order")
          const [payment] = await paymentsOf(checkout)
          return {
            checkout,
            orderId: response.data.order.id as string,
            paymentId: payment.id,
          }
        }
        const refund = (paymentId: string, amount: number) =>
          api.post(
            `/admin/payments/${paymentId}/refund`,
            { amount },
            shop.admin(),
          )

        it("refunds two equal parts and the rest, and refuses more before Culqi", async () => {
          const { checkout, orderId, paymentId } = await paid()

          expect((await refund(paymentId, 40)).status).toBe(200)
          expect((await refund(paymentId, 40)).status).toBe(200)
          const before = culqi.requests.length
          const above = await refund(paymentId, 50)
          expect(above.status).toBe(400)
          expect(culqi.requests).toHaveLength(before)

          expect((await refund(paymentId, 49.9)).status).toBe(200)

          expect(culqi.refunds.map((r) => r.body.amount).sort()).toEqual([
            4000, 4000, 4990,
          ])
          const [payment] = await paymentsOf(checkout)
          expect(payment.data?.charge_id).toBeNull()
          expect(payment.data?.refunds).toHaveLength(3)
          expect((await adminOrder(orderId)).payment_status).toBe("refunded")

          const requests = culqi.requests.length
          expect((await refund(paymentId, 1)).status).toBe(400)
          expect(culqi.requests).toHaveLength(requests)
        })

        it("refuses one céntimo above the remaining amount before Culqi", async () => {
          const { paymentId } = await paid()
          expect((await refund(paymentId, 80)).status).toBe(200)
          const before = culqi.requests.length

          const above = await refund(paymentId, 49.91)

          expect(above.status).toBe(400)
          expect(culqi.requests).toHaveLength(before)
        })

        it("refuses one céntimo once everything was returned", async () => {
          const { paymentId } = await paid()
          expect((await refund(paymentId, 129.9)).status).toBe(200)

          const above = await refund(paymentId, 0.01)
          expect(above.status).toBe(400)
        })

        it("never records a refund it did not send after concurrent refunds", async () => {
          const { checkout, paymentId } = await paid()
          culqi.script("createRefund", { delayMs: 1500 }, { delayMs: 2500 })
          const both = await Promise.all([
            refund(paymentId, 10),
            refund(paymentId, 10),
          ])
          expect(both.map(({ status }) => status)).toEqual([200, 200])
          expect((await refund(paymentId, 10)).status).toBe(200)

          const [payment] = await paymentsOf(checkout)
          const inMedusa = (payment.refunds ?? []).reduce(
            (sum, item) => sum + Number(item.amount) * 100,
            0,
          )
          expect(inMedusa).toBe(
            culqi.refunds.reduce((sum, item) => sum + item.body.amount, 0),
          )
        })

        it("returns everything when an order is canceled during a refund", async () => {
          const { checkout, orderId, paymentId } = await paid()
          culqi.script("createRefund", { delayMs: 2000 })
          const running = refund(paymentId, 10)
          while (!culqi.requests.some(isRefundPost)) {
            await new Promise((resolve) => setTimeout(resolve, 20))
          }

          const cancel = () =>
            api.post(`/admin/orders/${orderId}/cancel`, {}, shop.admin())
          const first = await cancel()

          expect((await running).status).toBe(200)
          const atCulqi = () =>
            culqi.refunds.reduce((sum, item) => sum + item.body.amount, 0)
          expect(atCulqi()).toBe(CART_TOTAL_CENTS)
          const [payment] = await paymentsOf(checkout)
          expect(
            (payment.refunds ?? []).reduce(
              (sum, item) => sum + Math.round(Number(item.amount) * 100),
              0,
            ),
          ).toBe(CART_TOTAL_CENTS)

          // Medusa takes one change of an order at a time: this cancel may
          // return the money and still answer 400. Then canceling again works.
          if (first.status !== 200) {
            expect(first.data.message).toMatch(/active order change/)
            expect((await cancel()).status).toBe(200)
          }
          expect((await track(orderId)).status).toBe("cancelado")
          expect(atCulqi()).toBe(CART_TOTAL_CENTS)
        })

        it("refunds a canceled order at Culqi and shows it", async () => {
          const { orderId } = await paid()

          const response = await api.post(
            `/admin/orders/${orderId}/cancel`,
            {},
            shop.admin(),
          )

          expect(response.status).toBe(200)
          expect(culqi.refunds).toHaveLength(1)
          expect(culqi.refunds[0].body.amount).toBe(CART_TOTAL_CENTS)
          const view = await track(orderId)
          expect(view.status).toBe("cancelado")
          expect(view.refunds).toEqual([
            { amount: 129.9, currency_code: "pen", at: expect.any(String) },
          ])
        })
      })

      it("11. logs a forged webhook and does nothing else", async () => {
        const checkout = await shop.start()
        const paid = await pay(checkout)
        const before = await sessionOf(checkout)
        const requests = culqi.requests.length
        const handled = jest.spyOn(payments(), "getWebhookActionAndData")

        const response = await api.post(
          "/hooks/payment/culqi_culqi",
          {
            object: "event",
            id: "evt_test_forged",
            type: "refund.creation.succeeded",
            data: JSON.stringify({ id: culqi.charges[0].body.id }),
          },
          { validateStatus: () => true },
        )
        expect(response.status).toBe(200)
        const deadline = Date.now() + 30_000
        while (!handled.mock.calls.length && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        expect(handled).toHaveBeenCalledTimes(1)
        await expect(handled.mock.results[0].value).resolves.toEqual({
          action: "not_supported",
        })
        handled.mockRestore()

        expect(culqi.requests).toHaveLength(requests)
        expect(await sessionOf(checkout)).toEqual(before)
        expect(await orderIdsOf(checkout.cartId)).toEqual([paid.data.order.id])
        const [payment] = await paymentsOf(checkout)
        expect(payment.canceled_at).toBeFalsy()
        expect(payment.refunds).toEqual([])
      })

      it("12. answers 429 to the eleventh completion and sends Culqi nothing", async () => {
        const checkout = await shop.start()
        for (let attempt = 0; attempt < 10; attempt++) {
          culqi.script("createCharge", { decline: "insufficient_funds" })
          expect((await pay(checkout)).status).toBe(400)
        }
        expect(culqi.chargePosts()).toBe(10)
        const requests = culqi.requests.length

        const eleventh = await pay(checkout)

        expect(eleventh.status).toBe(429)
        expect(culqi.requests).toHaveLength(requests)
      })

      it("13. refuses a Yape token without asking Culqi", async () => {
        const checkout = await shop.start()

        const response = await pay(checkout, {
          token_id: "ype_test_0000000000000001",
        })

        expect(response.status).toBe(400)
        expect(culqi.requests).toEqual([])
        expect((await sessionOf(checkout)).data).toMatchObject({
          charge_status: "failed",
          decline_reason: "try_again",
        })
      })
    })
  },
})
