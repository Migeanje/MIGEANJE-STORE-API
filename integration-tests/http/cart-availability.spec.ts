import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  addToCartWorkflow,
  createCartWorkflow,
  createCollectionsWorkflow,
  createProductsWorkflow,
  createSalesChannelsWorkflow,
  updateInventoryLevelsWorkflow,
  updateLineItemInCartWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { quitRedisClient } from "../../src/lib/redis-client"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type { SupplierType } from "../../src/modules/procurement/domain/supplier"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { SUNAT_BILLING_MODULE } from "../../src/modules/sunat-billing"
import type SunatBillingModuleService from "../../src/modules/sunat-billing/service"
import {
  type Checkout,
  type CheckoutStore,
  checkoutDriver,
  setupCheckoutStore,
  stockVariant,
} from "../support/checkout"
import { type CulqiSimulator, startCulqiServer } from "../support/culqi-server"

jest.setTimeout(240 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here and restored after the file.
const CULQI_PORT = 47919
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "cart-availability-test-secret",
  CULQI_SECRET_KEY: "sk_test_simulated",
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

const refusal = (code: string) => ({
  status: 400,
  data: { type: "not_allowed", code, message: expect.any(String) },
})
const OVER_LIMIT = refusal("quantity_limit")
const UNAVAILABLE = refusal("variant_unavailable")

type Variant = { id: string; productId: string; inventoryItemId: string }

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("cart availability (S11, ADR 0007 decisions 5 and 7)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      let appleCollectionId: string
      let otherChannelId: string
      let sequence = 0
      const shop = checkoutDriver(api, () => store)

      beforeAll(async () => {
        culqi = await startCulqiServer({ port: CULQI_PORT })
        store = await setupCheckoutStore(getContainer(), api)
        const {
          result: [apple],
        } = await createCollectionsWorkflow(getContainer()).run({
          input: { collections: [{ title: "Apple", handle: "apple" }] },
        })
        appleCollectionId = apple.id
        const {
          result: [other],
        } = await createSalesChannelsWorkflow(getContainer()).run({
          input: { salesChannelsData: [{ name: "Other" }] },
        })
        otherChannelId = other.id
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

      /** A published product of its own, with one managed, stocked variant. */
      const variant = async (
        stock: number,
        {
          collectionId,
          channelId,
          allowBackorder,
        }: {
          collectionId?: string
          channelId?: string
          allowBackorder?: boolean
        } = {},
      ): Promise<Variant> => {
        const title = `Variant ${++sequence}`
        const {
          result: [product],
        } = await createProductsWorkflow(getContainer()).run({
          input: {
            products: [
              {
                title,
                status: "published",
                collection_id: collectionId,
                options: [{ title: "Size", values: ["One"] }],
                sales_channels: [{ id: channelId ?? store.salesChannelId }],
                shipping_profile_id: store.shippingProfileId,
                variants: [
                  {
                    title: "One",
                    options: { Size: "One" },
                    manage_inventory: true,
                    allow_backorder: allowBackorder,
                    prices: [
                      {
                        currency_code: "pen",
                        amount: 118.1,
                        rules: { region_id: store.regionId },
                      },
                    ] as never,
                  },
                ],
              },
            ],
          },
        })
        const id = product.variants[0].id
        return {
          id,
          productId: product.id,
          inventoryItemId: await stockVariant(
            getContainer(),
            id,
            store.locationId,
            stock,
          ),
        }
      }

      const setStock = (item: Variant, stocked_quantity: number) =>
        updateInventoryLevelsWorkflow(getContainer()).run({
          input: {
            updates: [
              {
                inventory_item_id: item.inventoryItemId,
                location_id: store.locationId,
                stocked_quantity,
              },
            ],
          },
        })

      const unpublish = (item: Variant) =>
        updateProductsWorkflow(getContainer()).run({
          input: {
            selector: { id: item.productId },
            update: { status: "draft" },
          },
        })

      const createCart = (body: Record<string, unknown> = {}) =>
        api.post(
          "/store/carts",
          { region_id: store.regionId, ...body },
          shop.options(),
        )

      const newCart = async () =>
        (await shop.ok(createCart())).cart.id as string

      const add = (
        cartId: string,
        item: Variant,
        quantity: number,
        extra: Record<string, unknown> = {},
      ) =>
        api.post(
          `/store/carts/${cartId}/line-items`,
          { variant_id: item.id, quantity, ...extra },
          shop.options(),
        )

      const update = (cartId: string, lineId: string, quantity: number) =>
        api.post(
          `/store/carts/${cartId}/line-items/${lineId}`,
          { quantity },
          shop.options(),
        )

      const linesOf = async (cartId: string) =>
        (await shop.getCart(cartId)).items as {
          id: string
          variant_id: string
          quantity: number
        }[]

      const quantitiesOf = async (cartId: string) =>
        (await linesOf(cartId)).map((line) => line.quantity).sort()

      const cartCount = async () => {
        const { data } = await getContainer()
          .resolve(ContainerRegistrationKeys.QUERY)
          .graph({ entity: "cart", fields: ["id"] })
        return data.length
      }

      const procurement = () =>
        getContainer().resolve<ProcurementModuleService>(PROCUREMENT_MODULE)

      /** A variant without stock that sells on order, with one linked offer. */
      const onOrder = async (type: SupplierType = "local_importer") => {
        const item = await variant(0, { allowBackorder: true })
        const supplier = await procurement().createSupplier({
          name: `Supplier ${++sequence}`,
          type,
        })
        const offer = await procurement().createOffer({
          supplier_id: supplier.id,
          lead_time_min_days: 15,
          lead_time_max_days: 20,
          priority: 0,
        })
        await getContainer()
          .resolve(ContainerRegistrationKeys.LINK)
          .create({
            [Modules.PRODUCT]: { product_variant_id: item.id },
            [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
          })
        return { ...item, offerId: offer.id, supplierId: supplier.id }
      }

      const forbidBackorder = (item: Variant) =>
        updateProductVariantsWorkflow(getContainer()).run({
          input: {
            selector: { id: item.id },
            update: { allow_backorder: false },
          },
        })

      describe("sold on order (S3a, ADR 0007 row 4)", () => {
        it("adds up to 2 and refuses the third", async () => {
          const item = await onOrder()
          const cartId = await newCart()

          expect(await add(await newCart(), item, 3)).toMatchObject(OVER_LIMIT)
          expect((await add(cartId, item, 1)).status).toBe(200)
          expect((await add(cartId, item, 1)).status).toBe(200)
          expect(await add(cartId, item, 1)).toMatchObject(OVER_LIMIT)
          expect(await quantitiesOf(cartId)).toEqual([2])
        })

        it("is unavailable when the offer or its supplier is deactivated", async () => {
          const offerOff = await onOrder()
          const supplierOff = await onOrder()
          const cartId = await newCart()
          await shop.ok(add(cartId, offerOff, 1))
          await shop.ok(add(cartId, supplierOff, 1))

          await procurement().updateOffer(offerOff.offerId, { active: false })
          await procurement().updateSupplier(supplierOff.supplierId, {
            active: false,
          })

          for (const item of [offerOff, supplierOff]) {
            expect(await add(cartId, item, 1)).toMatchObject(UNAVAILABLE)
          }
          expect(await quantitiesOf(cartId)).toEqual([1, 1])
        })

        it("does not sell a marketplace offer under this regime", async () => {
          const item = await onOrder("international_marketplace")

          expect(await add(await newCart(), item, 1)).toMatchObject(UNAVAILABLE)
        })

        it("stops at once when allow_backorder is turned off", async () => {
          const item = await onOrder()
          const checkout = await checkoutDriver(api, () => ({
            ...store,
            variantId: item.id,
          })).start()
          const [line] = await linesOf(checkout.cartId)

          await forbidBackorder(item)

          expect(await add(checkout.cartId, item, 1)).toMatchObject(UNAVAILABLE)
          expect(await update(checkout.cartId, line.id, 2)).toMatchObject(
            UNAVAILABLE,
          )
          await shop.sendClientData(checkout, { token_id: culqi.newToken() })
          expect(await shop.complete(checkout)).toMatchObject(UNAVAILABLE)
          expect(culqi.chargePosts()).toBe(0)
        })

        it("sells as in stock, up to the stock, once stock appears", async () => {
          const item = await onOrder()
          await setStock(item, 3)
          const cartId = await newCart()

          expect(await add(cartId, item, 4)).toMatchObject(OVER_LIMIT)
          expect((await add(cartId, item, 3)).status).toBe(200)
        })

        it("completes an order on order with one charge", async () => {
          const item = await onOrder()
          const checkout = await checkoutDriver(api, () => ({
            ...store,
            variantId: item.id,
          })).start()
          await shop.sendClientData(checkout, { token_id: culqi.newToken() })

          const completed = await shop.complete(checkout)

          expect(completed.data.type).toBe("order")
          expect(completed.data.order.items).toMatchObject([
            { variant_id: item.id, quantity: 1 },
          ])
          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.charges).toHaveLength(1)
          expect(culqi.refunds).toHaveLength(0)
        })
      })

      describe("add", () => {
        it("refuses more than 5 units in one request and adds nothing", async () => {
          const item = await variant(10)
          const cartId = await newCart()

          expect(await add(cartId, item, 6)).toMatchObject(OVER_LIMIT)
          expect(await linesOf(cartId)).toEqual([])
          expect((await add(cartId, item, 5)).status).toBe(200)
        })

        it("counts what the cart already holds", async () => {
          const item = await variant(10)
          const cartId = await newCart()
          await shop.ok(add(cartId, item, 3))

          expect(await add(cartId, item, 3)).toMatchObject(OVER_LIMIT)
          expect(await quantitiesOf(cartId)).toEqual([3])
          expect((await add(cartId, item, 2)).status).toBe(200)
          expect(await quantitiesOf(cartId)).toEqual([5])
        })

        it("sums the lines of a variant with different metadata", async () => {
          const item = await variant(10)
          const cartId = await newCart()
          await shop.ok(add(cartId, item, 3, { metadata: { gift: "yes" } }))

          expect(
            await add(cartId, item, 3, { metadata: { gift: "no" } }),
          ).toMatchObject(OVER_LIMIT)
          expect(await quantitiesOf(cartId)).toEqual([3])
        })

        it("lowers the limit to a smaller stock", async () => {
          const item = await variant(2)
          const cartId = await newCart()

          expect(await add(cartId, item, 3)).toMatchObject(OVER_LIMIT)
          expect((await add(cartId, item, 2)).status).toBe(200)
        })

        it("refuses a variant without stock", async () => {
          const item = await variant(0)

          expect(await add(await newCart(), item, 1)).toMatchObject(UNAVAILABLE)
        })

        it("refuses the Apple line even with stock", async () => {
          const item = await variant(10, { collectionId: appleCollectionId })

          expect(await add(await newCart(), item, 1)).toMatchObject(UNAVAILABLE)
        })

        it("refuses what the storefront cannot see", async () => {
          const draft = await variant(10)
          await unpublish(draft)
          const elsewhere = await variant(10, { channelId: otherChannelId })
          const cartId = await newCart()

          for (const item of [draft, elsewhere]) {
            expect(await add(cartId, item, 1)).toMatchObject(UNAVAILABLE)
          }
          expect(
            await add(cartId, { ...draft, id: "variant_missing" }, 1),
          ).toMatchObject(UNAVAILABLE)
          expect(await linesOf(cartId)).toEqual([])
        })

        it("refuses a fraction without a code", async () => {
          const item = await variant(10)
          const cartId = await newCart()

          const response = await add(cartId, item, 1.5)

          expect(response.status).toBe(400)
          expect(response.data).toEqual({
            type: "invalid_data",
            message: expect.any(String),
          })
          expect(await linesOf(cartId)).toEqual([])
        })

        it("refuses allow_backorder in the workflow, whatever its value", async () => {
          const item = await variant(10)
          const cartId = await newCart()

          for (const allow_backorder of [true, false]) {
            await expect(
              addToCartWorkflow(getContainer()).run({
                input: {
                  cart_id: cartId,
                  // Core reads it, but its item type does not declare it.
                  items: [
                    { variant_id: item.id, quantity: 1, allow_backorder },
                  ] as never,
                },
              }),
            ).rejects.toMatchObject({
              type: "not_allowed",
              code: "backorder_override_not_allowed",
            })
          }
          expect(await linesOf(cartId)).toEqual([])
        })

        it("never honors allow_backorder sent to the HTTP route: Medusa refuses it", async () => {
          const item = await variant(0)

          const response = await add(await newCart(), item, 1, {
            allow_backorder: true,
          })

          // The route's validator runs first, so there is no `code` here.
          expect(response.status).toBe(400)
          expect(response.data).toEqual({
            type: "invalid_data",
            message: expect.stringContaining("allow_backorder"),
          })
        })
      })

      describe("update", () => {
        it("goes up to the limit, down, and to 0", async () => {
          const item = await variant(10)
          const cartId = await newCart()
          await shop.ok(add(cartId, item, 2))
          const [line] = await linesOf(cartId)

          expect((await update(cartId, line.id, 5)).status).toBe(200)
          expect(await update(cartId, line.id, 6)).toMatchObject(OVER_LIMIT)
          expect(await quantitiesOf(cartId)).toEqual([5])
          expect((await update(cartId, line.id, 1)).status).toBe(200)
          expect((await update(cartId, line.id, 0)).status).toBe(200)
          expect(await linesOf(cartId)).toEqual([])
        })

        it("counts the other lines of the variant", async () => {
          const item = await variant(10)
          const cartId = await newCart()
          await shop.ok(add(cartId, item, 3, { metadata: { gift: "yes" } }))
          await shop.ok(add(cartId, item, 1, { metadata: { gift: "no" } }))
          const line = (await linesOf(cartId)).find((l) => l.quantity === 1)

          expect(await update(cartId, line?.id as string, 3)).toMatchObject(
            OVER_LIMIT,
          )
          expect((await update(cartId, line?.id as string, 2)).status).toBe(200)
          expect(await quantitiesOf(cartId)).toEqual([2, 3])
        })

        it("refuses a fraction without a code", async () => {
          const item = await variant(10)
          const cartId = await newCart()
          await shop.ok(add(cartId, item, 2))
          const [line] = await linesOf(cartId)

          const response = await update(cartId, line.id, 1.5)

          expect(response.status).toBe(400)
          expect(response.data).toEqual({
            type: "invalid_data",
            message: expect.any(String),
          })
          expect(await quantitiesOf(cartId)).toEqual([2])
        })

        it("lets the customer fix and remove lines when stock is gone", async () => {
          const gone = await variant(10)
          const fine = await variant(10)
          const cartId = await newCart()
          await shop.ok(add(cartId, gone, 2))
          await shop.ok(add(cartId, fine, 1))
          const lines = await linesOf(cartId)
          const lineOf = (item: Variant) =>
            lines.find((line) => line.variant_id === item.id)?.id as string
          await setStock(gone, 0)

          expect(await update(cartId, lineOf(gone), 1)).toMatchObject(
            UNAVAILABLE,
          )
          // Another variant's line is checked on its own.
          expect((await update(cartId, lineOf(fine), 2)).status).toBe(200)
          await expect(
            updateLineItemInCartWorkflow(getContainer()).run({
              input: {
                cart_id: cartId,
                item_id: lineOf(gone),
                update: { metadata: { note: "kept" } },
              },
            }),
          ).resolves.toBeDefined()
          expect((await update(cartId, lineOf(gone), 0)).status).toBe(200)
          expect(await quantitiesOf(cartId)).toEqual([2])
        })
      })

      describe("create with items", () => {
        const items = (item: Variant, ...quantities: number[]) =>
          quantities.map((quantity, index) => ({
            variant_id: item.id,
            quantity,
            metadata: { index },
          }))

        it("refuses over the limit, summed across items, and creates no cart", async () => {
          const item = await variant(10)
          const before = await cartCount()

          expect(await createCart({ items: items(item, 6) })).toMatchObject(
            OVER_LIMIT,
          )
          expect(await createCart({ items: items(item, 3, 3) })).toMatchObject(
            OVER_LIMIT,
          )
          expect(await cartCount()).toBe(before)
          expect((await createCart({ items: items(item, 3, 2) })).status).toBe(
            200,
          )
        })

        it("refuses the Apple line", async () => {
          const item = await variant(10, { collectionId: appleCollectionId })

          expect(await createCart({ items: items(item, 1) })).toMatchObject(
            UNAVAILABLE,
          )
        })

        // Core prices and confirms inventory before the hook of this workflow,
        // so these two refusals carry its answer and not the store's codes.
        it("leaves an unpublished product and a stock shortage to core", async () => {
          const draft = await variant(10)
          await unpublish(draft)
          const empty = await variant(0)
          const before = await cartCount()

          const hidden = await createCart({ items: items(draft, 1) })
          const short = await createCart({ items: items(empty, 1) })

          expect(hidden.status).toBe(400)
          expect(hidden.data).toMatchObject({ type: "invalid_data" })
          expect(short.status).toBe(400)
          expect(short.data).toMatchObject({ code: "insufficient_inventory" })
          expect(await cartCount()).toBe(before)
        })

        it("refuses fractions that add up to an integer", async () => {
          const item = await variant(10)
          const before = await cartCount()

          const response = await createCart({ items: items(item, 0.5, 0.5) })

          expect(response.status).toBe(400)
          expect(response.data).toEqual({
            type: "invalid_data",
            message: expect.any(String),
          })
          expect(await cartCount()).toBe(before)
        })

        it("refuses allow_backorder in the workflow", async () => {
          const item = await variant(0)

          await expect(
            createCartWorkflow(getContainer()).run({
              input: {
                region_id: store.regionId,
                sales_channel_id: store.salesChannelId,
                // Core reads it, but its item type does not declare it.
                items: [
                  { variant_id: item.id, quantity: 1, allow_backorder: true },
                ] as never,
              },
            }),
          ).rejects.toMatchObject({ code: "backorder_override_not_allowed" })
        })
      })

      describe("complete", () => {
        /** The checkout driver for one variant; its cart holds 1 unit. */
        const shopFor = (item: Variant) =>
          checkoutDriver(api, () => ({ ...store, variantId: item.id }))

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

        const orderIdsOf = async (cartId: string) => {
          const { data } = await getContainer()
            .resolve(ContainerRegistrationKeys.QUERY)
            .graph({
              entity: "order_cart",
              fields: ["order_id"],
              filters: { cart_id: cartId },
            })
          return data.map((row: { order_id: string }) => row.order_id)
        }

        it("charges nothing when the stock ran out, and once after it is back", async () => {
          const item = await variant(3)
          const checkout = await shopFor(item).start()
          await setStock(item, 0)

          expect(await pay(checkout)).toMatchObject(UNAVAILABLE)
          expect(culqi.chargePosts()).toBe(0)
          expect(await orderIdsOf(checkout.cartId)).toEqual([])

          await setStock(item, 3)
          expect((await pay(checkout)).data.type).toBe("order")
          expect(culqi.chargePosts()).toBe(1)
        })

        it("charges once after the customer lowers the quantity", async () => {
          const item = await variant(3)
          const checkout = await shopFor(item).start()
          const [line] = await linesOf(checkout.cartId)
          await shop.ok(update(checkout.cartId, line.id, 2))
          await setStock(item, 1)
          // Medusa drops the session when the total changes.
          const sessionId = await shop.newSession(checkout.collectionId)

          expect(await pay(checkout, sessionId)).toMatchObject(OVER_LIMIT)
          expect(culqi.chargePosts()).toBe(0)

          await shop.ok(update(checkout.cartId, line.id, 1))
          const fixed = await shop.newSession(checkout.collectionId)
          expect((await pay(checkout, fixed)).data.type).toBe("order")
          expect(culqi.chargePosts()).toBe(1)
        })

        it("refuses a product unpublished after it was added", async () => {
          const item = await variant(3)
          const checkout = await shopFor(item).start()
          await unpublish(item)

          expect(await pay(checkout)).toMatchObject(UNAVAILABLE)
          expect(culqi.chargePosts()).toBe(0)
        })

        it("answers the placed order again when its stock is now zero", async () => {
          const item = await variant(1)
          const checkout = await shopFor(item).start()
          const first = await pay(checkout)
          expect(first.data.type).toBe("order")
          await setStock(item, 0)

          const again = await shop.complete(checkout)

          expect(again.status).toBe(200)
          expect(again.data.order.id).toBe(first.data.order.id)
          expect(culqi.chargePosts()).toBe(1)
        })

        it("gives the last unit to one of two orders and charges only that one", async () => {
          const item = await variant(1)
          const checkouts = [
            await shopFor(item).start("first@example.com"),
            await shopFor(item).start("second@example.com"),
          ]
          for (const checkout of checkouts) {
            await shop.sendClientData(checkout, { token_id: culqi.newToken() })
          }
          // Holds both completions until the two are past the earlier checks,
          // so both read the unit as available.
          const billing =
            getContainer().resolve<SunatBillingModuleService>(
              SUNAT_BILLING_MODULE,
            )
          const original = billing.assertReceiptAllowsCompletion.bind(billing)
          let arrived = 0
          let release = () => {}
          const both = new Promise<void>((done) => {
            release = done
          })
          const barrier = jest
            .spyOn(billing, "assertReceiptAllowsCompletion")
            .mockImplementation(async (type) => {
              if (++arrived === 2) release()
              await both
              return original(type)
            })

          const answers = await Promise.all(
            checkouts.map((checkout) => shop.complete(checkout)),
          )
          barrier.mockRestore()

          const orders = await Promise.all(
            checkouts.map((checkout) => orderIdsOf(checkout.cartId)),
          )
          expect(orders.flat()).toHaveLength(1)
          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.charges).toHaveLength(1)
          expect(culqi.refunds).toHaveLength(0)
          const loser = answers[orders.findIndex((ids) => ids.length === 0)]
          expect(loser.status).toBe(400)
          const reservations = await getContainer()
            .resolve(Modules.INVENTORY)
            .listReservationItems({
              inventory_item_id: item.inventoryItemId,
            })
          expect(reservations).toHaveLength(1)
        })

        // Records what happens today; recovering this charge is not built.
        it("leaves a charge whose answer was lost unrefunded when the stock is gone at the retry", async () => {
          const item = await variant(1)
          culqi.script("createCharge", "drop")
          culqi.script("listCharges", "approve", { status: 503 })
          const checkout = await shopFor(item).start()
          expect((await pay(checkout)).status).toBe(400)
          expect(culqi.charges).toHaveLength(1)
          await setStock(item, 0)

          expect(await pay(checkout)).toMatchObject(UNAVAILABLE)
          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.refunds).toHaveLength(0)
          expect(await orderIdsOf(checkout.cartId)).toEqual([])
        })
      })
    })
  },
})
