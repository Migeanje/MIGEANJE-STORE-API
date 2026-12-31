import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createStockLocationsWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import Redis from "ioredis"
import { setRedisClient } from "../../src/lib/redis-client"
import { stockVariant } from "../support/checkout"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here. Jest gives each test file its own copy of process.env.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
process.env.STOREFRONT_SERVER_SECRET = "checkout-guards-test-secret"

// A simulated Telegram on loopback that always fails. The variables replace any
// real ones from `.env` before the configuration is loaded.
const telegramMessages: { chat_id: string; text: string }[] = []
const telegram = createServer((req, res) => {
  let raw = ""
  req.on("data", (chunk) => {
    raw += chunk
  })
  req.on("end", () => {
    telegramMessages.push(JSON.parse(raw))
    res.writeHead(500, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: false }))
  })
})

// Registered before the runner's own hook, which loads the configuration.
beforeAll(async () => {
  await new Promise<void>((done) => telegram.listen(0, "127.0.0.1", done))
  const { port } = telegram.address() as AddressInfo
  process.env.TELEGRAM_API_URL = `http://127.0.0.1:${port}`
  process.env.TELEGRAM_BOT_TOKEN = "123456:checkout-guards-test-token"
  process.env.TELEGRAM_PAYMENTS_CHAT_ID = "-1000000000001"
})

afterAll(async () => {
  telegram.closeAllConnections()
  await new Promise((done) => telegram.close(done))
})

const CAP_MESSAGE =
  "Hiciste muchos intentos de pago. Vuelve a intentarlo en una hora."
const MISMATCH = "The payment session does not match the cart"
const UNPAID = "The order of this cart has no authorized or captured payment"
const EMAIL = "buyer@example.com"

// The payment module plus the internal services the tests use to forge the
// states that only the Culqi provider could produce.
type ForgeablePaymentModule = IPaymentModuleService & {
  paymentProviderService_: { upsert(data: unknown[]): Promise<unknown> }
  paymentSessionService_: { update(data: unknown): Promise<unknown> }
  paymentService_: { update(data: unknown): Promise<unknown> }
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("checkout guards (ADR 0005 decision 4, L42)", () => {
      let publishableKey: string
      let regionId: string
      let variantId: string

      const store = (headers: Record<string, string> = {}) => ({
        headers: { "x-publishable-api-key": publishableKey, ...headers },
        validateStatus: () => true,
      })

      const forwarded = (ip: string) => ({
        "x-storefront-secret": "checkout-guards-test-secret",
        "x-forwarded-for": ip,
      })

      const complete = (cartId: string, headers?: Record<string, string>) =>
        api.post(`/store/carts/${cartId}/complete`, {}, store(headers))

      const paymentModule = () =>
        getContainer().resolve(
          Modules.PAYMENT,
        ) as unknown as ForgeablePaymentModule

      const orderIdsOf = async (cartId: string) => {
        const query = getContainer().resolve("query")
        const { data } = await query.graph({
          entity: "order_cart",
          fields: ["order_id"],
          filters: { cart_id: cartId },
        })
        return data.map((row: { order_id: string }) => row.order_id)
      }

      /** The contact and receipt steps: completion needs a receipt type. */
      const postBoleta = async (cartId: string) => {
        for (const body of [
          {
            type: null,
            document_type: "dni",
            document_number: "12345678",
            customer_name: "Ana Quispe",
          },
          { type: "boleta" },
        ]) {
          const response = await api.post(
            `/store/carts/${cartId}/receipt`,
            body,
            store(),
          )
          if (response.status !== 200) {
            throw new Error(`Receipt step failed: ${response.status}`)
          }
        }
      }

      const newCart = async () => {
        const response = await api.post(
          "/store/carts",
          {
            region_id: regionId,
            email: EMAIL,
            items: [{ variant_id: variantId, quantity: 1 }],
          },
          store(),
        )
        const cartId = response.data.cart.id as string
        await postBoleta(cartId)
        return cartId
      }

      const createSession = async (
        cartId: string,
        providerId = "pp_system_default",
        data?: Record<string, unknown>,
      ) => {
        const collection = await api.post(
          "/store/payment-collections",
          { cart_id: cartId },
          store(),
        )
        const id = collection.data.payment_collection.id as string
        const response = await api.post(
          `/store/payment-collections/${id}/payment-sessions`,
          { provider_id: providerId, ...(data ? { data } : {}) },
          store(),
        )
        return { collectionId: id, response }
      }

      /**
       * A `pp_culqi_culqi` provider row linked to the region, without the
       * provider itself (another task builds it).
       */
      const enableCulqiRow = async () => {
        await paymentModule().paymentProviderService_.upsert([
          { id: "pp_culqi_culqi", is_enabled: true },
        ])
        await getContainer()
          .resolve("link")
          .create({
            [Modules.REGION]: { region_id: regionId },
            [Modules.PAYMENT]: { payment_provider_id: "pp_culqi_culqi" },
          })
      }

      /** Turns the cart's session into a Culqi one with the given data. */
      const asCulqiSession = async (
        collectionId: string,
        data: Record<string, unknown>,
      ) => {
        await enableCulqiRow()
        const [session] = await paymentModule().listPaymentSessions({
          payment_collection_id: collectionId,
        })
        await paymentModule().paymentSessionService_.update({
          id: session.id,
          provider_id: "pp_culqi_culqi",
          data,
        })
      }

      const matchingData = (collectionId: string) => ({
        amount_cents: 11810,
        currency_code: "pen",
        payment_collection_id: collectionId,
        client: { email: ` ${EMAIL.toUpperCase()} ` },
      })

      beforeEach(async () => {
        const container = getContainer()
        const {
          result: [salesChannel],
        } = await createSalesChannelsWorkflow(container).run({
          input: { salesChannelsData: [{ name: "Checkout guards" }] },
        })
        const {
          result: [key],
        } = await createApiKeysWorkflow(container).run({
          input: {
            api_keys: [
              { title: "guards", type: "publishable", created_by: "test" },
            ],
          },
        })
        publishableKey = key.token
        await linkSalesChannelsToApiKeyWorkflow(container).run({
          input: { id: key.id, add: [salesChannel.id] },
        })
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
                // IGV included in the price, so the cart total comes out of
                // real tax arithmetic.
                is_tax_inclusive: true,
              },
            ],
          },
        })
        regionId = region.id
        await createTaxRegionsWorkflow(container).run({
          input: [
            {
              country_code: "pe",
              provider_id: "tp_system",
              default_tax_rate: { name: "IGV", code: "IGV", rate: 18 },
            },
          ],
        })
        const {
          result: [product],
        } = await createProductsWorkflow(container).run({
          input: {
            products: [
              {
                title: "Case",
                status: "published",
                options: [{ title: "Size", values: ["One"] }],
                sales_channels: [{ id: salesChannel.id }],
                variants: [
                  {
                    title: "One",
                    options: { Size: "One" },
                    manage_inventory: true,
                    // The product workflow accepts price rules at runtime; its
                    // input type does not declare them.
                    prices: [
                      {
                        currency_code: "pen",
                        amount: 118.1,
                        rules: { region_id: regionId },
                      },
                    ] as never,
                  },
                ],
              },
            ],
          },
        })
        variantId = product.variants[0].id
        const {
          result: [location],
        } = await createStockLocationsWorkflow(container).run({
          input: { locations: [{ name: "Lima" }] },
        })
        await linkSalesChannelsToStockLocationWorkflow(container).run({
          input: { id: location.id, add: [salesChannel.id] },
        })
        // These carts have no shipping method, so the item must not need one.
        await container.resolve(Modules.INVENTORY).updateInventoryItems({
          id: await stockVariant(container, variantId, location.id),
          requires_shipping: false,
        })
      })

      describe("attempt cap (M13)", () => {
        it("counts successful completions and refuses the 11th attempt on one cart", async () => {
          const cartId = await newCart()
          await createSession(cartId)
          const answers: Awaited<ReturnType<typeof complete>>[] = []
          for (let i = 0; i < 10; i++) {
            answers.push(await complete(cartId))
          }
          expect(answers.map((a) => a.status)).toEqual(Array(10).fill(200))
          expect(answers[0].data.type).toBe("order")
          expect(answers[9].data.order.id).toBe(answers[0].data.order.id)

          const eleventh = await complete(cartId)
          expect(eleventh.status).toBe(429)
          expect(eleventh.data).toEqual({
            code: "throttled",
            type: "too_many_requests",
            message: CAP_MESSAGE,
          })
        })

        it("refuses before the workflow runs: no order from the 11th attempt", async () => {
          const cartId = await newCart()
          for (let i = 0; i < 10; i++) {
            expect((await complete(cartId)).status).toBe(400)
          }
          await createSession(cartId)
          expect((await complete(cartId)).status).toBe(429)
          expect(await orderIdsOf(cartId)).toEqual([])
        })

        it("refuses the 31st attempt from one client IP across carts", async () => {
          const statuses: number[] = []
          for (let i = 0; i < 31; i++) {
            statuses.push(
              (await complete(`cart_ip_${i}`, forwarded("198.51.100.20")))
                .status,
            )
          }
          expect(statuses.slice(0, 30)).not.toContain(429)
          expect(statuses[30]).toBe(429)
          const other = await complete("cart_other", forwarded("198.51.100.21"))
          expect(other.status).not.toBe(429)
        })

        it("counts a forged X-Forwarded-For without the secret by the caller's address", async () => {
          const statuses: number[] = []
          for (let i = 0; i < 31; i++) {
            statuses.push(
              (
                await complete(`cart_forged_${i}`, {
                  "x-forwarded-for": `203.0.113.${i + 1}`,
                })
              ).status,
            )
          }
          expect(statuses.slice(0, 30)).not.toContain(429)
          expect(statuses[30]).toBe(429)
        })

        it("never admits more than the cap under a concurrent burst", async () => {
          const statuses = (
            await Promise.all(
              Array.from({ length: 25 }, () => complete("cart_burst")),
            )
          ).map((response) => response.status)
          expect(statuses.filter((status) => status !== 429)).toHaveLength(10)
          expect(statuses.filter((status) => status === 429)).toHaveLength(15)
        })

        it("lets the completion proceed when Redis is down", async () => {
          const cartId = await newCart()
          await createSession(cartId)
          const down = new Redis("redis://127.0.0.1:1", {
            lazyConnect: true,
            maxRetriesPerRequest: 0,
            retryStrategy: () => null,
          })
          down.on("error", () => undefined)
          const logger = getContainer().resolve("logger")
          const error = jest.spyOn(logger, "error")
          setRedisClient(down)
          try {
            const response = await complete(cartId)
            expect(response.status).toBe(200)
            expect(response.data.type).toBe("order")
            expect(error).toHaveBeenCalledWith(
              expect.stringContaining("fail open"),
            )
          } finally {
            setRedisClient(null)
            down.disconnect()
            error.mockRestore()
          }
        })
      })

      describe("owner alerts (M33, P13)", () => {
        it("sends the alert to Telegram and completes the cart although it fails", async () => {
          const cartId = await newCart()
          await createSession(cartId)

          const response = await complete(cartId, {
            "x-storefront-secret": "checkout-guards-test-secret",
          })

          expect(response.status).toBe(200)
          expect(response.data.type).toBe("order")
          // The runner resets the database between tests, which can cut off the
          // `order.placed` subscriber of an earlier order and alert about it.
          const ipAlerts = () =>
            telegramMessages.filter(({ text }) =>
              text.includes("IP de cliente"),
            )
          const deadline = Date.now() + 10_000
          while (ipAlerts().length === 0 && Date.now() < deadline) {
            await new Promise((done) => setTimeout(done, 50))
          }
          expect(ipAlerts()).toEqual([
            {
              chat_id: "-1000000000001",
              text: expect.stringContaining("sin una IP de cliente válida"),
            },
          ])
        })
      })

      describe("payment-session binding (D-a)", () => {
        it("hands the provider only the collection id of the path", async () => {
          await enableCulqiRow()
          const create = jest
            .spyOn(paymentModule(), "createPaymentSession")
            .mockRejectedValue(new Error("stop before the provider"))
          try {
            const { collectionId } = await createSession(
              await newCart(),
              "pp_culqi_culqi",
              { payment_collection_id: "pay_col_forged", amount_cents: 1 },
            )
            expect(create).toHaveBeenCalledTimes(1)
            const [sentCollectionId, input] = create.mock.calls[0]
            expect(sentCollectionId).toBe(collectionId)
            expect(input.data).toEqual({
              payment_collection_id: collectionId,
            })
          } finally {
            create.mockRestore()
          }
        })

        it("leaves another provider's data as sent", async () => {
          const { collectionId, response } = await createSession(
            await newCart(),
            "pp_system_default",
            { note: "kept" },
          )
          expect(response.status).toBe(200)
          const [session] = await paymentModule().listPaymentSessions({
            payment_collection_id: collectionId,
          })
          expect(session.data).toEqual({ note: "kept" })
        })
      })

      describe("validate hook (M14, D-g)", () => {
        const spyOnAuthorize = () =>
          jest.spyOn(paymentModule(), "authorizePaymentSession")

        it("refuses a Culqi session that does not match the cart, before the order", async () => {
          const cartId = await newCart()
          const { collectionId } = await createSession(cartId)
          await asCulqiSession(collectionId, {
            ...matchingData(collectionId),
            amount_cents: 100,
          })
          const authorize = spyOnAuthorize()
          try {
            const response = await complete(cartId)
            expect(response.status).toBe(400)
            expect(response.data).toMatchObject({
              type: "not_allowed",
              message: MISMATCH,
            })
            expect(authorize).not.toHaveBeenCalled()
            expect(await orderIdsOf(cartId)).toEqual([])
          } finally {
            authorize.mockRestore()
          }
        })

        it("lets a matching Culqi session reach authorization", async () => {
          const cartId = await newCart()
          const { collectionId } = await createSession(cartId)
          await asCulqiSession(collectionId, matchingData(collectionId))
          const cart = await api.get(`/store/carts/${cartId}`, store())
          expect(cart.data.cart.total).toBe(118.1)
          const authorize = spyOnAuthorize()
          try {
            const response = await complete(cartId)
            expect(response.data.message).not.toBe(MISMATCH)
            expect(authorize).toHaveBeenCalledTimes(1)
          } finally {
            authorize.mockRestore()
          }
        })

        it("returns the same order for a paid cart and refuses an unpaid one", async () => {
          const cartId = await newCart()
          const { collectionId } = await createSession(cartId)
          const first = await complete(cartId)
          expect(first.data.type).toBe("order")
          await asCulqiSession(collectionId, {})

          const again = await complete(cartId)
          expect(again.status).toBe(200)
          expect(again.data.order.id).toBe(first.data.order.id)

          const [session] = await paymentModule().listPaymentSessions({
            payment_collection_id: collectionId,
          })
          const [payment] = await paymentModule().listPayments({
            payment_session_id: session.id,
          })
          await paymentModule().paymentService_.update({
            id: payment.id,
            canceled_at: new Date(),
          })
          const unpaid = await complete(cartId)
          expect(unpaid.status).toBe(400)
          expect(unpaid.data).toMatchObject({
            type: "not_allowed",
            message: UNPAID,
          })
        })
      })
    })
  },
})
