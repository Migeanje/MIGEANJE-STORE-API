import type { IEventBusModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  cancelOrderWorkflow,
  createOrderFulfillmentWorkflow,
  createOrderWorkflow,
  createProductsWorkflow,
  createReservationsWorkflow,
  updateInventoryLevelsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  medusaIntegrationTestRunner,
  TestEventUtils,
} from "@medusajs/test-utils"
import { formatOrderNumber } from "../../src/lib/order-number"
import { quitRedisClient } from "../../src/lib/redis-client"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { UBIGEO_SHIPPING_MODULE } from "../../src/modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../src/modules/ubigeo-shipping/service"
import { createProcurementItemsWorkflow } from "../../src/workflows/procurement/create-procurement-items"
import {
  type CheckoutStore,
  checkoutDriver,
  setupCheckoutStore,
  stockVariant,
} from "../support/checkout"
import { type CulqiSimulator, startCulqiServer } from "../support/culqi-server"
import { verifyCustomerEmail } from "../support/verify-customer"

jest.setTimeout(240 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here and restored after the file.
const CULQI_PORT = 47915
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "procurement-orders-test-secret",
  CULQI_SECRET_KEY: "sk_test_simulated",
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

const PASSWORD = "procurement-orders-password"
const SUPPLIER_NAME = "Importador Secreto"

type Item = {
  id: string
  status: string
  line_item_id: string
  quantity: number
  expected_by: string
}

type Order = {
  id: string
  number: string
  email: string
  lineIds: string[]
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("procurement items from orders (ADR 0007, point 8)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      let supplierId: string
      let counter = 0
      let alerts: string[] = []
      let events: Array<{ name: string; id: string }> = []
      const shop = checkoutDriver(api, () => store)

      const resolve = <T>(key: string) => getContainer().resolve<T>(key)
      const bus = () => resolve<IEventBusModuleService>(Modules.EVENT_BUS)
      const procurement = () =>
        resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
      const query = () =>
        getContainer().resolve(ContainerRegistrationKeys.QUERY)

      /** A variant with `stock` units, sold on order, with an offer or not. */
      const variant = async (stock: number, { offer = true } = {}) => {
        const title = `Dock ${++counter}`
        const {
          result: [product],
        } = await createProductsWorkflow(getContainer()).run({
          input: {
            products: [
              {
                title,
                status: "published",
                options: [{ title: "Size", values: ["One"] }],
                sales_channels: [{ id: store.salesChannelId }],
                shipping_profile_id: store.shippingProfileId,
                variants: [
                  {
                    title: "One",
                    options: { Size: "One" },
                    manage_inventory: true,
                    allow_backorder: true,
                    prices: [{ currency_code: "pen", amount: 100 }],
                  },
                ],
              },
            ],
          },
        })
        const variantId = product.variants[0].id
        const inventoryItemId = await stockVariant(
          getContainer(),
          variantId,
          store.locationId,
          stock,
        )
        if (offer) {
          const created = await procurement().createOffer({
            supplier_id: supplierId,
            lead_time_min_days: 2,
            lead_time_max_days: 3,
            priority: 0,
          })
          await getContainer()
            .resolve(ContainerRegistrationKeys.LINK)
            .create({
              [Modules.PRODUCT]: { product_variant_id: variantId },
              [PROCUREMENT_MODULE]: { supplier_offer_id: created.id },
            })
        }
        return { variantId, inventoryItemId }
      }

      type Variant = Awaited<ReturnType<typeof variant>>

      /**
       * An order with its reservations, as completion leaves it. It does not
       * emit `order.placed`; `placed` does.
       */
      const order = async (
        lines: Array<[Variant, number]>,
        { email = `buyer-${++counter}@example.com`, customerId = "" } = {},
      ): Promise<Order> => {
        const { result } = await createOrderWorkflow(getContainer()).run({
          input: {
            region_id: store.regionId,
            sales_channel_id: store.salesChannelId,
            currency_code: "pen",
            email,
            ...(customerId ? { customer_id: customerId } : {}),
            items: lines.map(([{ variantId }, quantity], index) => ({
              variant_id: variantId,
              title: "Dock",
              quantity,
              unit_price: 100,
              metadata: { index },
            })),
          },
        })
        const {
          data: [row],
        } = await query().graph({
          entity: "order",
          fields: ["display_id", "created_at", "items.id", "items.metadata"],
          filters: { id: result.id },
        })
        const lineIds = lines.map(
          (_, index) =>
            row.items?.find((item) => item?.metadata?.index === index)
              ?.id as string,
        )
        await createReservationsWorkflow(getContainer()).run({
          input: {
            reservations: lines.map(([{ inventoryItemId }, quantity], i) => ({
              inventory_item_id: inventoryItemId,
              location_id: store.locationId,
              line_item_id: lineIds[i],
              quantity,
              allow_backorder: true,
            })),
          },
        })
        return {
          id: result.id,
          number: formatOrderNumber(
            Number(row.display_id),
            row.created_at as string,
          ),
          email,
          lineIds,
        }
      }

      const handled = async (name: string, act: () => Promise<unknown>) => {
        const done = TestEventUtils.waitSubscribersExecution(name, bus())
        await act()
        await done
      }

      const placed = ({ id }: { id: string }) =>
        handled("order.placed", () =>
          bus().emit({ name: "order.placed", data: { id } }),
        )

      const cancel = ({ id }: { id: string }) =>
        handled("order.canceled", () =>
          cancelOrderWorkflow(getContainer()).run({ input: { order_id: id } }),
        )

      const itemsOf = async ({ lineIds }: Pick<Order, "lineIds">) => {
        const rows = (await procurement().listProcurementItems(
          { line_item_id: lineIds },
          { take: null },
        )) as unknown as Item[]
        return lineIds.map((id) => rows.find((r) => r.line_item_id === id))
      }

      const quantities = async (placedOrder: Order) =>
        (await itemsOf(placedOrder)).map((item) => item?.quantity ?? 0)

      const linkedIds = async ({ id }: Order) => {
        const {
          data: [row],
        } = await query().graph({
          entity: "order",
          fields: ["procurement_items.id"],
          filters: { id },
        })
        const linked = (row as unknown as { procurement_items?: Item[] })
          .procurement_items
        return (linked ?? []).map((item) => item.id).sort()
      }

      const emitted = (name: string, id: string) =>
        events.filter((e) => e.name === name && e.id === id).length

      /** Marks an item bought, or received, through a recorded purchase. */
      const buy = async (itemId: string, status: "purchased" | "received") => {
        const [purchase] = await procurement().createSupplierPurchases([
          {
            supplier_id: supplierId,
            comprobante_type: "factura",
            comprobante_reference: `F001-${++counter}`,
            issue_date: "2026-12-01",
            currency_code: "pen",
            goods_total: 10,
            total: 10,
            recorded_by: "test",
          },
        ])
        await procurement().updateProcurementItems({
          id: itemId,
          status,
          purchase_id: purchase.id,
          ...(status === "received" ? { received_at: new Date() } : {}),
        })
      }

      beforeAll(async () => {
        culqi = await startCulqiServer({ port: CULQI_PORT })
        store = await setupCheckoutStore(getContainer(), api)
        const supplier = await procurement().createSupplier({
          name: SUPPLIER_NAME,
          type: "local_importer",
        })
        supplierId = supplier.id
        const ubigeo = resolve<UbigeoShippingModuleService>(
          UBIGEO_SHIPPING_MODULE,
        )
        const year = new Date().getUTCFullYear()
        await ubigeo.createHolidays(
          [year, year + 1].map((y) => ({
            date: `${y}-01-01`,
            name: "Año Nuevo",
          })),
        )
        const notifications = resolve<{
          createNotifications: (data: {
            channel: string
            content: { text: string }
          }) => Promise<unknown>
        }>(Modules.NOTIFICATION)
        const send = notifications.createNotifications.bind(notifications)
        jest
          .spyOn(notifications, "createNotifications")
          .mockImplementation(async (data) => {
            if (data.channel === "admin-alert") alerts.push(data.content.text)
            return send(data)
          })
        for (const name of [
          "procurement-item.created",
          "procurement-item.canceled",
        ]) {
          bus().subscribe(
            name,
            async ({ data }) => {
              events.push({ name, id: (data as { id: string }).id })
            },
            { subscriberId: `spec:${name}` },
          )
        }
      })

      beforeEach(() => {
        alerts = []
        events = []
      })

      afterAll(async () => {
        await culqi?.close()
        await quitRedisClient()
        for (const [name, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      })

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

      const fulfill = (o: Order, quantity: number) =>
        createOrderFulfillmentWorkflow(getContainer()).run({
          input: {
            order_id: o.id,
            shipping_option_id: store.shippingOptionId,
            location_id: store.locationId,
            items: [{ id: o.lineIds[0], quantity }],
          },
        })

      it("still buys for a new order after an earlier one was fulfilled by hand", async () => {
        const dock = await variant(0)
        const a = await order([[dock, 2]])
        await placed(a)
        await setStock(dock, 2)
        await fulfill(a, 2)

        const b = await order([[dock, 2]])
        await placed(b)

        expect(await quantities(b)).toEqual([2])
      })

      it("counts goods already bought although their order was fulfilled", async () => {
        const dock = await variant(0)
        const a = await order([[dock, 2]])
        await placed(a)
        await buy((await itemsOf(a))[0]?.id as string, "purchased")
        await setStock(dock, 2)
        await fulfill(a, 2)

        const b = await order([[dock, 2]])
        await placed(b)

        expect(await quantities(b)).toEqual([0])
      })

      it("counts the open item of an offer removed since", async () => {
        const dock = await variant(0)
        const a = await order([[dock, 2]])
        await placed(a)
        const [item] = await itemsOf(a)
        const offerId = (item as unknown as { supplier_offer_id: string })
          .supplier_offer_id
        await procurement().softDeleteSupplierOffers([offerId])
        const offer = await procurement().createOffer({
          supplier_id: supplierId,
          lead_time_min_days: 2,
          lead_time_max_days: 3,
          priority: 0,
        })
        await getContainer()
          .resolve(ContainerRegistrationKeys.LINK)
          .create({
            [Modules.PRODUCT]: { product_variant_id: dock.variantId },
            [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
          })
        await setStock(dock, 1)

        const b = await order([[dock, 2]])
        await placed(b)

        expect(await quantities(b)).toEqual([1])
      })

      it("reports a line without an offer again when the event is redelivered", async () => {
        const served = await variant(0)
        const unserved = await variant(0, { offer: false })
        const o = await order([
          [served, 1],
          [unserved, 1],
        ])
        const link = getContainer().resolve(ContainerRegistrationKeys.LINK)
        const fail = jest
          .spyOn(link, "create")
          .mockRejectedValueOnce(new Error("link down"))
        await placed(o)
        fail.mockRestore()

        await placed(o)

        expect(await quantities(o)).toEqual([1, 0])
        expect(await linkedIds(o)).toHaveLength(1)
        expect(alerts).toContainEqual(
          expect.stringContaining("1 línea sin stock"),
        )
      })

      it("creates one pending item for a line fully short, linked and announced", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 2]])

        await placed(o)

        const [item] = await itemsOf(o)
        expect(item).toMatchObject({ status: "pending", quantity: 2 })
        const ubigeo = resolve<UbigeoShippingModuleService>(
          UBIGEO_SHIPPING_MODULE,
        )
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Lima",
        }).format(new Date())
        expect(item?.expected_by).toEqual(
          await ubigeo.addBusinessDays(today, 3),
        )
        expect(await linkedIds(o)).toEqual([item?.id])
        await new Promise((done) => setTimeout(done, 200))
        expect(emitted("procurement-item.created", item?.id as string)).toBe(1)
        expect(alerts).toEqual([])
      })

      it("buys only what the stock does not cover", async () => {
        const dock = await variant(1)
        const o = await order([[dock, 2]])

        await placed(o)

        expect(await quantities(o)).toEqual([1])
      })

      it("shares one variant's shortfall across its lines", async () => {
        const dock = await variant(1)
        const o = await order([
          [dock, 2],
          [dock, 2],
        ])

        await placed(o)

        const bought = await quantities(o)
        expect(bought[0] + bought[1]).toBe(3)
      })

      it("buys one unit when two orders take the last one", async () => {
        const dock = await variant(1)
        const first = await order([[dock, 1]])
        await placed(first)
        const second = await order([[dock, 1]])
        await placed(second)

        expect(await quantities(first)).toEqual([0])
        expect(await quantities(second)).toEqual([1])
      })

      it("creates nothing for an order in stock or unknown", async () => {
        const dock = await variant(5)
        const o = await order([[dock, 2]])

        await placed(o)
        await placed({ id: "order_unknown" })

        expect(await quantities(o)).toEqual([0])
        expect(alerts).toEqual([])
      })

      it("creates nothing new when the event comes again, also twice at once", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 2]])
        const run = () =>
          createProcurementItemsWorkflow(getContainer()).run({
            input: { order_id: o.id },
          })

        await Promise.all([run(), run()])
        const [item] = await itemsOf(o)
        await placed(o)

        expect(await quantities(o)).toEqual([2])
        expect(await linkedIds(o)).toEqual([item?.id])
        await new Promise((done) => setTimeout(done, 200))
        expect(emitted("procurement-item.created", item?.id as string)).toBe(1)
      })

      it("repairs a missing order-item link on redelivery", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 1]])
        await placed(o)
        const [item] = await itemsOf(o)
        await getContainer()
          .resolve(ContainerRegistrationKeys.LINK)
          .dismiss({
            [Modules.ORDER]: { order_id: o.id },
            [PROCUREMENT_MODULE]: { procurement_item_id: item?.id },
          })
        expect(await linkedIds(o)).toEqual([])

        await placed(o)

        expect(await linkedIds(o)).toEqual([item?.id])
      })

      it("alerts the owner and creates no item without an eligible offer", async () => {
        const dock = await variant(0, { offer: false })
        const o = await order([[dock, 1]])

        await placed(o)

        expect(await quantities(o)).toEqual([0])
        expect(alerts).toEqual([
          expect.stringContaining(`Pedido ${o.number}: 1 línea`),
        ])
        expect(alerts[0]).not.toContain(o.email)
      })

      it("alerts the owner once when the items cannot be stored", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 1]])
        const failure = jest
          .spyOn(procurement(), "createItems")
          .mockRejectedValue(new Error("database down"))
        try {
          await placed(o)
          await placed(o)
        } finally {
          failure.mockRestore()
        }

        expect(alerts).toEqual([
          expect.stringContaining(`Pedido ${o.number}: falló`),
        ])
        await placed(o)
        expect(await quantities(o)).toEqual([1])
      })

      it("leaves no item for an order canceled before the placed event", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 1]])

        await cancel(o)
        await placed(o)

        expect(await quantities(o)).toEqual([0])
        expect(alerts).toEqual([])
      })

      it("cancels the open items of a canceled order, once", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 1]])
        await placed(o)

        await cancel(o)
        const [item] = await itemsOf(o)
        await handled("order.canceled", () =>
          bus().emit({ name: "order.canceled", data: { id: o.id } }),
        )

        expect(item?.status).toBe("canceled")
        await new Promise((done) => setTimeout(done, 200))
        expect(emitted("procurement-item.canceled", item?.id as string)).toBe(1)
        expect(alerts).toEqual([])
      })

      it("cancels an item whose link failed", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 1]])
        await placed(o)
        const [item] = await itemsOf(o)
        await getContainer()
          .resolve(ContainerRegistrationKeys.LINK)
          .dismiss({
            [Modules.ORDER]: { order_id: o.id },
            [PROCUREMENT_MODULE]: { procurement_item_id: item?.id },
          })

        await cancel(o)

        expect((await itemsOf(o))[0]?.status).toBe("canceled")
      })

      it("alerts that bought goods of a canceled order are still coming", async () => {
        const dock = await variant(0)
        const o = await order([[dock, 1]])
        await placed(o)
        const [item] = await itemsOf(o)
        await buy(item?.id as string, "purchased")

        await cancel(o)

        expect((await itemsOf(o))[0]?.status).toBe("canceled")
        expect(alerts).toEqual([
          expect.stringContaining(`Pedido ${o.number} cancelado: 1 línea`),
        ])
      })

      describe("order views", () => {
        const options = (headers: Record<string, string> = {}) => ({
          headers: {
            "x-publishable-api-key": store.publishableKey,
            ...headers,
          },
          validateStatus: () => true,
        })

        const signUp = async (email: string) => {
          const registration = await api.post(
            "/auth/customer/emailpass/register",
            { email, password: PASSWORD },
          )
          const created = await api.post(
            "/store/customers",
            { email },
            options({
              authorization: `Bearer ${registration.data.token}`,
            }),
          )
          await verifyCustomerEmail(getContainer(), email)
          const login = await api.post("/auth/customer/emailpass", {
            email,
            password: PASSWORD,
          })
          return {
            headers: { authorization: `Bearer ${login.data.token}` },
            customerId: created.data.customer.id as string,
          }
        }

        it("shows en_importacion until received, and never the supplier data", async () => {
          const email = "views@example.com"
          const customer = await signUp(email)
          const dock = await variant(0)
          const o = await order([[dock, 1]], {
            email,
            customerId: customer.customerId,
          })
          const read = async () => {
            const tracked = await api.post(
              "/store/order-tracking",
              { number: o.number, email },
              options(),
            )
            const confirmation = await api.get(
              `/store/order-confirmations/${o.id}`,
              options({ cookie: `mg_order=${o.number}.${o.id}` }),
            )
            const list = await api.get(
              "/store/customers/me/orders",
              options(customer.headers),
            )
            const row = list.data.orders.find(
              (r: { id: string }) => r.id === o.id,
            )
            return {
              tracked: tracked.data.order,
              confirmation: confirmation.data.order,
              row,
              raw: JSON.stringify([tracked.data, confirmation.data, list.data]),
            }
          }
          const statuses = (view: Awaited<ReturnType<typeof read>>) => [
            view.tracked.status,
            view.confirmation.status,
            view.row.status,
          ]

          const before = await read()
          expect(statuses(before)).toEqual(["pagado", "pagado", "pagado"])

          await placed(o)
          const pending = await read()
          expect(statuses(pending)).toEqual(Array(3).fill("en_importacion"))
          expect(
            pending.tracked.timeline.map((s: { status: string }) => s.status),
          ).toEqual([
            "pagado",
            "en_importacion",
            "preparando",
            "en_camino",
            "entregado",
          ])
          expect(Object.keys(pending.tracked)).toEqual(
            Object.keys(before.tracked),
          )
          expect(Object.keys(pending.row)).toEqual(Object.keys(before.row))

          // Core's own order routes cannot be asked for the items.
          const probes = await Promise.all(
            [
              `/store/orders/${o.id}?fields=*procurement_items`,
              `/store/orders/${o.id}?fields=+procurement_items.supplier_id`,
              `/store/orders/${o.id}?fields=*items.variant.supplier_offers`,
              `/store/orders/${o.id}?fields=*items.variant.product.variants.supplier_offers`,
              "/store/orders?fields=*procurement_items",
              "/store/customers/me?fields=*orders.procurement_items",
            ].map((url) => api.get(url, options(customer.headers))),
          )
          const [item] = await itemsOf(o)
          const exposed =
            JSON.stringify(probes.map((probe) => probe.data)) + pending.raw
          for (const secret of [
            item?.id as string,
            supplierId,
            SUPPLIER_NAME,
            "procurement_items",
            "supplier_offer",
          ]) {
            expect(exposed).not.toContain(secret)
          }

          await buy(item?.id as string, "received")
          await updateInventoryLevelsWorkflow(getContainer()).run({
            input: {
              updates: [
                {
                  inventory_item_id: dock.inventoryItemId,
                  location_id: store.locationId,
                  stocked_quantity: 1,
                },
              ],
            },
          })
          // Received before the fulfillment exists (ADR 0003, rule 6).
          expect(statuses(await read())).toEqual(
            Array(3).fill("en_importacion"),
          )
          await createOrderFulfillmentWorkflow(getContainer()).run({
            input: {
              order_id: o.id,
              shipping_option_id: store.shippingOptionId,
              location_id: store.locationId,
              items: [{ id: o.lineIds[0], quantity: 1 }],
            },
          })
          expect(statuses(await read())).toEqual(Array(3).fill("preparando"))

          const other = await order([[await variant(0), 1]], {
            email,
            customerId: customer.customerId,
          })
          await placed(other)
          await cancel(other)
          const tracked = await api.post(
            "/store/order-tracking",
            { number: other.number, email },
            options(),
          )
          expect(tracked.data.order.status).toBe("cancelado")
        })
      })

      it("creates the items of an order placed by a real backorder checkout", async () => {
        const dock = await variant(0)
        const checkout = await (async () => {
          const original = store
          store = { ...store, variantId: dock.variantId }
          try {
            return await shop.start("checkout@example.com")
          } finally {
            store = original
          }
        })()
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })

        let orderId = ""
        await handled("order.placed", async () => {
          const response = await shop.complete(checkout)
          expect(response.data.type).toBe("order")
          orderId = response.data.order.id
        })

        const {
          data: [row],
        } = await query().graph({
          entity: "order",
          fields: ["items.id"],
          filters: { id: orderId },
        })
        const lineIds = (row.items ?? []).map((item) => item?.id as string)
        expect(await quantities({ lineIds } as Order)).toEqual([1])
      })
    })
  },
})
