import {
  cancelOrderFulfillmentWorkflow,
  createApiKeysWorkflow,
  createRegionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { quitRedisClient } from "../../src/lib/redis-client"
import { createOrderDriver, type OrderDriver } from "../support/orders"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here. Jest gives each test file its own copy of process.env.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("order status over the tracking route (ADR 0003)", () => {
      let publishableKey: string
      let driver: OrderDriver
      let counter = 0

      // Two units at S/ 50.00: a total of S/ 100.00 (Medusa's major units).
      const place = () =>
        driver.placeOrder({ email: `status-${++counter}@example.com` })

      const track = async (order: { number: string; email: string }) => {
        const response = await api.post(
          "/store/order-tracking",
          { number: order.number, email: order.email },
          {
            headers: { "x-publishable-api-key": publishableKey },
            validateStatus: () => true,
          },
        )
        expect(response.status).toEqual(200)
        return response.data.order as {
          status: string
          timeline: Array<{ status: string; at: string | null }>
          refunds: Array<{ amount: number; currency_code: string; at: string }>
          totals: { total: number }
        }
      }

      const reached = (view: { timeline: Array<{ at: string | null }> }) =>
        view.timeline.filter((step) => step.at !== null).length

      beforeAll(async () => {
        const container = getContainer()
        const {
          result: [apiKey],
        } = await createApiKeysWorkflow(container).run({
          input: {
            api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
          },
        })
        publishableKey = apiKey.token
        const {
          result: [region],
        } = await createRegionsWorkflow(container).run({
          input: {
            regions: [
              {
                name: "Peru",
                currency_code: "pen",
                countries: ["pe"],
                payment_providers: ["pp_system_default"],
              },
            ],
          },
        })
        driver = await createOrderDriver(container, { regionId: region.id })
      })

      afterAll(async () => {
        await quitRedisClient()
      })

      it("answers pagado for a paid order, with money in major units", async () => {
        const order = await place()
        await driver.pay(order.id)

        const view = await track(order)

        expect(view.status).toEqual("pagado")
        expect(view.timeline[0]).toEqual({
          status: "pagado",
          at: expect.any(String),
        })
        expect(reached(view)).toEqual(1)
        expect(view.refunds).toEqual([])
        expect(view.totals.total).toEqual(100)
      })

      it("answers preparando once a fulfillment exists", async () => {
        const order = await place()
        await driver.pay(order.id)
        await driver.fulfill(order.id)

        const view = await track(order)

        expect(view.status).toEqual("preparando")
        expect(
          view.timeline.find((s) => s.status === "preparando")?.at,
        ).toEqual(expect.any(String))
      })

      it("answers en_camino after the shipment", async () => {
        const order = await place()
        await driver.pay(order.id)
        const fulfillmentId = await driver.fulfill(order.id)
        await driver.ship(order.id, fulfillmentId)

        const view = await track(order)

        expect(view.status).toEqual("en_camino")
        expect(view.timeline.find((s) => s.status === "en_camino")?.at).toEqual(
          expect.any(String),
        )
      })

      it("answers entregado after the delivery", async () => {
        const order = await place()
        await driver.pay(order.id)
        const fulfillmentId = await driver.fulfill(order.id)
        await driver.ship(order.id, fulfillmentId)
        await driver.deliver(order.id, fulfillmentId)

        const view = await track(order)

        expect(view.status).toEqual("entregado")
        expect(view.timeline.map((s) => s.status)).toEqual([
          "pagado",
          "preparando",
          "en_camino",
          "entregado",
        ])
        expect(view.timeline.every((s) => s.at !== null)).toBe(true)
      })

      it("answers cancelado for a canceled order", async () => {
        const order = await place()

        const view = await track(order)
        expect(view.status).toEqual("pagado")

        await driver.cancel(order.id)

        const canceled = await track(order)
        expect(canceled.status).toEqual("cancelado")
        expect(canceled.timeline.at(-1)).toEqual({
          status: "cancelado",
          at: expect.any(String),
        })
      })

      it("answers cancelado, not reembolsado, when canceling a paid order refunds it", async () => {
        const order = await place()
        await driver.pay(order.id)

        await driver.cancel(order.id)

        const view = await track(order)
        expect(view.status).toEqual("cancelado")
        expect(view.refunds).toEqual([
          { amount: 100, currency_code: "pen", at: expect.any(String) },
        ])
      })

      it("answers reembolsado for a full refund before any shipment", async () => {
        const order = await place()
        const paymentId = await driver.pay(order.id)
        await driver.refund(paymentId, 100)

        const view = await track(order)

        expect(view.status).toEqual("reembolsado")
        expect(view.timeline.at(-1)).toEqual({
          status: "reembolsado",
          at: expect.any(String),
        })
        expect(view.refunds).toEqual([
          { amount: 100, currency_code: "pen", at: expect.any(String) },
        ])
      })

      it("keeps the prior status on a partial refund and lists the refund", async () => {
        const order = await place()
        const paymentId = await driver.pay(order.id)
        const fulfillmentId = await driver.fulfill(order.id)
        await driver.ship(order.id, fulfillmentId)
        await driver.refund(paymentId, 40)

        const view = await track(order)

        expect(view.status).toEqual("en_camino")
        expect(view.refunds).toEqual([
          { amount: 40, currency_code: "pen", at: expect.any(String) },
        ])
      })

      it("answers cancelado after a partial refund, keeping both refunds", async () => {
        const order = await place()
        const paymentId = await driver.pay(order.id)
        await driver.refund(paymentId, 30)

        const partial = await track(order)
        expect(partial.status).toEqual("pagado")

        await driver.cancel(order.id)

        const view = await track(order)
        expect(view.status).toEqual("cancelado")
        expect(view.refunds.map((r) => r.amount).sort((a, b) => a - b)).toEqual(
          [30, 70],
        )
        expect(view.timeline.map((s) => s.status)).toEqual([
          "pagado",
          "cancelado",
        ])
      })

      it("falls back from preparando to pagado when the fulfillment is canceled, then cancelado", async () => {
        const order = await place()
        await driver.pay(order.id)
        const fulfillmentId = await driver.fulfill(order.id)
        expect((await track(order)).status).toEqual("preparando")

        await cancelOrderFulfillmentWorkflow(getContainer()).run({
          input: { order_id: order.id, fulfillment_id: fulfillmentId },
        })
        expect((await track(order)).status).toEqual("pagado")

        await driver.cancel(order.id)
        expect((await track(order)).status).toEqual("cancelado")
      })
    })
  },
})
