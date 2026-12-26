/**
 * The daily payment report over real checkouts, against the simulated Culqi.
 * The alert is captured in process: nothing reaches Telegram.
 */
import { Modules } from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import dailyPaymentReport from "../../src/jobs/daily-payment-report"
import { quitRedisClient } from "../../src/lib/redis-client"
import { paymentReportWorkflow } from "../../src/workflows/payment-report/payment-report"
import {
  type Checkout,
  type CheckoutStore,
  checkoutDriver,
  setupCheckoutStore,
} from "../support/checkout"
import { type CulqiSimulator, startCulqiServer } from "../support/culqi-server"

const mockSend = jest.fn()
jest.mock("../../src/lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockSend(...args),
  alertOncePerHour: () => {},
}))

jest.setTimeout(240 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here and restored after the file.
const CULQI_PORT = 47914
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "payment-report-test-secret",
  CULQI_SECRET_KEY: "sk_test_simulated",
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
  // Empty, not deleted: `loadEnv` also reads `.env`, which may hold the real
  // ones, and it only fills variables that are absent.
  TELEGRAM_BOT_TOKEN: "",
  TELEGRAM_PAYMENTS_CHAT_ID: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("Daily payment report (ADR 0009, M20 and M21)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      const shop = checkoutDriver(api, () => store)

      beforeAll(async () => {
        culqi = await startCulqiServer({ port: CULQI_PORT })
        store = await setupCheckoutStore(getContainer(), api)
      })

      beforeEach(() => {
        culqi.reset()
        mockSend.mockReset()
      })

      afterAll(async () => {
        await culqi.close()
        await quitRedisClient()
        for (const [name, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      })

      /** A checkout paid and placed as an order. */
      const buy = async (email?: string) => {
        const checkout = await shop.start(email)
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        const response = await shop.complete(checkout)
        expect(response.data.type).toBe("order")
        const chargeId = culqi.charges[0].body.id as string
        const { order } = await shop.ok(
          api.get(
            `/admin/orders/${response.data.order.id}?fields=id,display_id,payment_collections.payments.id`,
            shop.admin(),
          ),
        )
        return {
          checkout,
          chargeId,
          orderId: order.id as string,
          paymentId: order.payment_collections[0].payments[0].id as string,
          number: new RegExp(
            `MG-\\d{4}-${String(order.display_id).padStart(6, "0")}`,
          ),
        }
      }

      /** A charge Culqi holds for a checkout, made outside the provider. */
      const chargeFor = (
        { sessionId, collectionId }: Omit<Checkout, "cartId" | "email">,
        over: Record<string, unknown> = {},
      ) =>
        culqi.addCharge({
          amount: 12990,
          metadata: {
            medusa_session_id: sessionId,
            medusa_payment_collection_id: collectionId,
          },
          ...over,
        }).id as string

      /** The report as sent 31 minutes from now, past the grace period. */
      const report = async () => {
        const writes = () =>
          culqi.requests.filter((request) => request.method !== "GET").length
        const before = writes()
        await paymentReportWorkflow(getContainer()).run({
          input: { now: Date.now() + 31 * 60_000 },
        })
        expect(writes()).toBe(before)
        expect(mockSend).toHaveBeenCalledTimes(1)
        return mockSend.mock.calls[0][1].text as string
      }

      /** The listed item that names `id`. */
      const itemOf = (text: string, id: string) =>
        text.split("\n\n").filter((block) => block.includes(id))

      // The database is restored between tests, so each builds its own orders.
      it("says all is well when every charge has its order", async () => {
        await buy()
        await buy("other@example.com")

        const text = await report()

        expect(text).toContain("todo en orden")
        expect(text).toContain("2 cobros")
        expect(text.split("\n")).toHaveLength(2)
      })

      it("classifies duplicates, orphans and unresolved charges", async () => {
        const paid = await buy()
        const duplicate = chargeFor(paid.checkout)
        const abandoned = await shop.start("left@example.com")
        const orphan = chargeFor(abandoned)
        const returned = chargeFor(await shop.start())
        culqi.addRefund({ charge_id: returned, amount: 12990 })
        const unresolved = chargeFor({
          sessionId: "payses_01NOTTHERE",
          collectionId: "pay_col_01NOTTHERE",
        })
        const panel = chargeFor(abandoned, { metadata: {} })

        const text = await report()

        expect(itemOf(text, duplicate)).toEqual([
          expect.stringMatching(/Cobro doble/),
        ])
        expect(itemOf(text, duplicate)[0]).toMatch(paid.number)
        expect(itemOf(text, orphan)).toEqual([
          expect.stringMatching(/Cobro sin pedido\n.*S\/ 129\.90/),
        ])
        expect(itemOf(text, unresolved)).toEqual([
          expect.stringMatching(/sin compra identificable/),
        ])
        expect(text).not.toContain(returned)
        expect(text).not.toContain(panel)
        expect(text).not.toContain(paid.chargeId)
        expect(text).toContain("1 cobro de las últimas 48 horas")
        expect(text).toContain("Sin datos de la tienda: 1")
        for (const personal of [
          "@",
          "Ana",
          "Quispe",
          "Arequipa",
          "tkn_",
          paid.checkout.email,
        ]) {
          expect(text).not.toContain(personal)
        }
      })

      it("lists an order left without payment by a crash", async () => {
        const checkout = await shop.start()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        const providers = (
          getContainer().resolve(Modules.PAYMENT) as unknown as {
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

          const text = await report()

          expect(itemOf(text, culqi.charges[0].body.id)).toEqual([
            expect.stringMatching(/Cobro sin pago en su pedido\n.*MG-\d{4}-/),
          ])
        } finally {
          die(new Error("process died"))
          await first
          crash.mockRestore()
        }
      })

      it("lists refunds that are not Completa and canceled orders not fully returned", async () => {
        const canceled = await buy()
        culqi.script("createRefund", { refund: "Pendiente" })
        await shop.ok(
          api.post(
            `/admin/orders/${canceled.orderId}/cancel`,
            {},
            shop.admin(),
          ),
        )
        const returned = await buy("back@example.com")
        await shop.ok(
          api.post(
            `/admin/orders/${returned.orderId}/cancel`,
            {},
            shop.admin(),
          ),
        )
        const refused = await buy("third@example.com")
        await shop.ok(
          api.post(
            `/admin/payments/${refused.paymentId}/refund`,
            { amount: 10 },
            shop.admin(),
          ),
        )
        // Culqi rejects it later.
        culqi.refunds[0].body.status = "Rechazado"
        const charge = culqi.charges.find((c) => c.body.id === refused.chargeId)
        if (charge) charge.body.amount_refunded = 0

        const text = await report()

        expect(itemOf(text, canceled.chargeId)).toEqual([
          expect.stringMatching(/Pedido cancelado sin devolver todo/),
          expect.stringMatching(/Devolución pendiente/),
        ])
        expect(itemOf(text, canceled.chargeId)[0]).toMatch(canceled.number)
        expect(itemOf(text, canceled.chargeId)[0]).toContain("no pidas otra")
        expect(itemOf(text, refused.chargeId)).toEqual([
          expect.stringMatching(/Devolución rechazada\n.*S\/ 10\.00/),
        ])
        expect(itemOf(text, refused.chargeId)[0]).toMatch(refused.number)
        expect(text).not.toContain(returned.chargeId)
      })

      it("never says all is well against another Culqi account", async () => {
        const first = await buy()
        const second = await buy("other@example.com")
        // The key of another account: it knows none of these charges.
        culqi.reset()

        const text = await report()

        expect(text).not.toContain("todo en orden")
        for (const order of [first, second]) {
          expect(itemOf(text, order.chargeId)).toEqual([
            expect.stringMatching(
              /Pedido pagado sin cobro en Culqi\n.*S\/ 129\.90/,
            ),
          ])
          expect(itemOf(text, order.chargeId)[0]).toMatch(order.number)
        }
      })

      it("says it is incomplete when Culqi stops answering", async () => {
        await buy()
        culqi.script("listCharges", { status: 503 })

        const text = await report()

        expect(text).toMatch(/^REPORTE INCOMPLETO.*cobros de Culqi/)
        expect(text).not.toContain("todo en orden")
      })

      it("sends the report from the job at 09:00 Lima only", async () => {
        await dailyPaymentReport(getContainer(), {
          scheduledFor: new Date("2026-12-25T09:00:00.000Z"),
        })
        expect(mockSend).not.toHaveBeenCalled()

        await dailyPaymentReport(getContainer(), {
          scheduledFor: new Date("2026-12-25T14:00:00.000Z"),
        })
        expect(mockSend).toHaveBeenCalledTimes(1)
        expect(mockSend.mock.calls[0][1].text).toContain("todo en orden")
      })
    })
  },
})
