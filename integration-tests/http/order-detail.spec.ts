import type { IEventBusModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  cancelOrderWorkflow,
  createOrderWorkflow,
  createProductsWorkflow,
  createReservationsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  medusaIntegrationTestRunner,
  TestEventUtils,
} from "@medusajs/test-utils"
import { formatOrderNumber, limaYearOf } from "../../src/lib/order-number"
import { quitRedisClient } from "../../src/lib/redis-client"
import { clear, throttleKey } from "../../src/lib/throttle"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { UBIGEO_SHIPPING_MODULE } from "../../src/modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../src/modules/ubigeo-shipping/service"
import procurementOrderPlacedHandler from "../../src/subscribers/procurement-order-placed"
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
const CULQI_PORT = 47916
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "order-detail-test-secret",
  CULQI_SECRET_KEY: "sk_test_simulated",
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

const PASSWORD = "order-detail-password"
const ADDRESS = {
  first_name: "Zoila Rosalinda",
  last_name: "Huamanchumo",
  address_1: "Jirón Cuzco 4567 departamento 902",
  address_2: "Frente al parque Kennedy",
  phone: "987654321",
  postal_code: "150122",
}
const BUYER = {
  recipient: "Zoila H.",
  street: "Jirón…",
  distrito: "Miraflores",
  provincia: "Lima",
  departamento: "Lima",
}
const SHIPPING = {
  zone: "lima_metro",
  zone_name: "Lima Metropolitana",
  departamento: "Lima",
}

type Order = {
  id: string
  number: string
  email: string
  createdAt: string
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("order detail for tracking and confirmation (S13)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      let transitId: string
      let supplierId: string
      let counter = 0
      let alerts: string[] = []
      const usedEmails = new Set<string>()
      const shop = checkoutDriver(api, () => store)

      const resolve = <T>(key: string) => getContainer().resolve<T>(key)
      const bus = () => resolve<IEventBusModuleService>(Modules.EVENT_BUS)
      const ubigeo = () =>
        resolve<UbigeoShippingModuleService>(UBIGEO_SHIPPING_MODULE)
      const procurement = () =>
        resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
      const query = () =>
        getContainer().resolve(ContainerRegistrationKeys.QUERY)
      const link = () => getContainer().resolve(ContainerRegistrationKeys.LINK)

      const nextEmail = () => {
        const email = `detail-${++counter}@example.com`
        usedEmails.add(email)
        return email
      }

      const options = (headers: Record<string, string> = {}) => ({
        headers: {
          "x-publishable-api-key": store.publishableKey,
          ...headers,
        },
        validateStatus: () => true,
      })

      /** A variant with no stock, sold on order, with a 2 to 3 day offer. */
      const backorderVariant = async () => {
        const {
          result: [product],
        } = await createProductsWorkflow(getContainer()).run({
          input: {
            products: [
              {
                title: `Dock ${++counter}`,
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
          0,
        )
        const offer = await procurement().createOffer({
          supplier_id: supplierId,
          lead_time_min_days: 2,
          lead_time_max_days: 3,
          priority: 0,
        })
        await link().create({
          [Modules.PRODUCT]: { product_variant_id: variantId },
          [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
        })
        return { variantId, inventoryItemId }
      }

      /** An order that has not emitted `order.placed`. */
      const order = async ({
        shipped = true,
        address = ADDRESS as Record<string, string> | null,
        backorder = false,
      } = {}): Promise<Order> => {
        const email = nextEmail()
        const dock = backorder ? await backorderVariant() : null
        const { result } = await createOrderWorkflow(getContainer()).run({
          input: {
            region_id: store.regionId,
            sales_channel_id: store.salesChannelId,
            currency_code: "pen",
            email,
            ...(address
              ? { shipping_address: { ...address, country_code: "pe" } }
              : {}),
            ...(shipped
              ? {
                  shipping_methods: [
                    {
                      name: "Standard",
                      amount: 10,
                      shipping_option_id: store.shippingOptionId,
                    },
                  ],
                }
              : {}),
            items: [
              dock
                ? {
                    variant_id: dock.variantId,
                    title: "Dock",
                    quantity: 1,
                    unit_price: 100,
                  }
                : { title: "Case", quantity: 1, unit_price: 100 },
            ],
          },
        })
        const {
          data: [row],
        } = await query().graph({
          entity: "order",
          fields: ["display_id", "created_at", "items.id"],
          filters: { id: result.id },
        })
        if (dock) {
          await createReservationsWorkflow(getContainer()).run({
            input: {
              reservations: [
                {
                  inventory_item_id: dock.inventoryItemId,
                  location_id: store.locationId,
                  line_item_id: row.items?.[0]?.id as string,
                  quantity: 1,
                  allow_backorder: true,
                },
              ],
            },
          })
        }
        const createdAt = new Date(row.created_at as string).toISOString()
        return {
          id: result.id,
          number: formatOrderNumber(Number(row.display_id), createdAt),
          email,
          createdAt,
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

      const deliver = ({ id }: { id: string }) =>
        procurementOrderPlacedHandler({
          event: { name: "order.placed", data: { id } },
          container: getContainer(),
          pluginOptions: {},
        })

      const tracked = async ({ number, email }: Order) =>
        (await api.post("/store/order-tracking", { number, email }, options()))
          .data.order

      const confirmed = async ({ id, number }: Order) =>
        (
          await api.get(
            `/store/order-confirmations/${id}`,
            options({ cookie: `mg_order=${number}.${id}` }),
          )
        ).data.order

      /** The new keys, which both routes must answer alike. */
      const detail = async (o: Order) => {
        const view = await tracked(o)
        const other = await confirmed(o)
        const keys = (body: Record<string, unknown>) => ({
          delivery_estimate: body.delivery_estimate,
          shipping: body.shipping,
          receipt: body.receipt,
          buyer: body.buyer,
          availability: (body.items as Array<{ availability: unknown }>).map(
            (item) => item.availability,
          ),
        })
        expect(keys(other)).toEqual(keys(view))
        return keys(view)
      }

      const estimates = async ({ id }: Order) => {
        const {
          data: [row],
        } = await query().graph({
          entity: "order",
          fields: ["delivery_estimate.id"],
          filters: { id },
        })
        return {
          linked: (row as unknown as { delivery_estimate?: { id: string } })
            .delivery_estimate?.id,
          rows: (await ubigeo().listDeliveryEstimates({}, { take: null }))
            .length,
        }
      }

      const expected = async (
        createdAt: string,
        transit = { min: 1, max: 2 },
        lead: { min: number; max: number } | null = null,
      ) => {
        const quote = await ubigeo().estimateDelivery({
          placedAt: createdAt,
          transit,
          leadTimeDays: lead,
        })
        return {
          delivery_from: quote.from,
          delivery_to: quote.to,
          transit_days: transit,
          lead_time_days: lead,
        }
      }

      beforeAll(async () => {
        culqi = await startCulqiServer({ port: CULQI_PORT })
        store = await setupCheckoutStore(getContainer(), api)
        const departamento = await ubigeo().createUbigeoDepartamentos({
          code: "15",
          name: "Lima",
          iso_3166_2: "pe-lim",
        })
        const provincia = await ubigeo().createUbigeoProvincias({
          code: "1501",
          name: "Lima",
          departamento_id: departamento.id,
        })
        await ubigeo().createUbigeoDistritos({
          code: "150122",
          name: "Miraflores",
          provincia_id: provincia.id,
        })
        const transit = await ubigeo().createTransitTimes({
          zone: "lima_metro",
          min_days: 1,
          max_days: 2,
        })
        transitId = transit.id
        await link().create({
          [Modules.FULFILLMENT]: {
            shipping_option_id: store.shippingOptionId,
          },
          [UBIGEO_SHIPPING_MODULE]: { transit_time_id: transit.id },
        })
        const year = new Date().getUTCFullYear()
        await ubigeo().createHolidays(
          [year, year + 1].map((y) => ({
            date: `${y}-01-01`,
            name: "Año Nuevo",
          })),
        )
        supplierId = (
          await procurement().createSupplier({
            name: "Importador",
            type: "local_importer",
          })
        ).id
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
      })

      beforeEach(() => {
        alerts = []
      })

      afterAll(async () => {
        await clear(
          [...usedEmails].map((email) =>
            throttleKey("order-tracking-email", email),
          ),
        )
        await culqi?.close()
        await quitRedisClient()
        for (const [name, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      })

      it("freezes a real checkout's estimate and answers it with the buyer masked", async () => {
        const email = nextEmail()
        const checkout = await shop.start(email, undefined, {
          address: ADDRESS,
        })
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
          fields: ["display_id", "created_at"],
          filters: { id: orderId },
        })
        const createdAt = new Date(row.created_at as string).toISOString()
        const o = {
          id: orderId,
          number: formatOrderNumber(Number(row.display_id), createdAt),
          email,
          createdAt,
        }

        expect(await detail(o)).toEqual({
          delivery_estimate: await expected(createdAt),
          shipping: SHIPPING,
          receipt: { type: "boleta" },
          buyer: BUYER,
          availability: [{ status: "in_stock", lead_time_days: null }],
        })
        const body = JSON.stringify([await tracked(o), await confirmed(o)])
        for (const secret of [
          ADDRESS.last_name,
          ADDRESS.first_name,
          ADDRESS.address_1,
          ADDRESS.address_2,
          ADDRESS.phone,
          ADDRESS.postal_code,
          email,
          "12345678",
          "Ana Quispe",
        ]) {
          expect(body).not.toContain(secret)
        }
        expect(body).not.toMatch(/email|address|customer_id/i)

        // The account list keeps its shape.
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email, password: PASSWORD },
        )
        await api.post(
          "/store/customers",
          { email },
          options({ authorization: `Bearer ${registration.data.token}` }),
        )
        await verifyCustomerEmail(getContainer(), email)
        const login = await api.post("/auth/customer/emailpass", {
          email,
          password: PASSWORD,
        })
        const list = await api.get(
          "/store/customers/me/orders",
          options({ authorization: `Bearer ${login.data.token}` }),
        )
        expect(Object.keys(list.data.orders[0])).toEqual([
          "id",
          "number",
          "created_at",
          "status",
          "total",
          "currency_code",
          "item_count",
        ])
      })

      it("answers null before the event and writes one row, once, for repeats", async () => {
        const o = await order({ backorder: true })

        expect(await detail(o)).toEqual({
          delivery_estimate: null,
          shipping: { zone: null, zone_name: null, departamento: "Lima" },
          receipt: null,
          buyer: BUYER,
          availability: [null],
        })
        const before = (await estimates(o)).rows

        await Promise.all([deliver(o), deliver(o)])
        const lead = { min: 2, max: 3 }
        const frozen = {
          delivery_estimate: await expected(o.createdAt, undefined, lead),
          shipping: SHIPPING,
          receipt: null,
          buyer: BUYER,
          availability: [{ status: "backorder", lead_time_days: lead }],
        }
        expect(await detail(o)).toEqual(frozen)
        const written = await estimates(o)
        expect(written.rows).toBe(before + 1)

        await ubigeo().updateTransitTimes({
          id: transitId,
          min_days: 8,
          max_days: 9,
        })
        try {
          await placed(o)
          expect(await detail(o)).toEqual(frozen)
          expect(await estimates(o)).toEqual(written)
        } finally {
          await ubigeo().updateTransitTimes({
            id: transitId,
            min_days: 1,
            max_days: 2,
          })
        }
        expect(alerts).toEqual([])
      })

      it("leaves no orphan when the link fails, and the redelivery writes it", async () => {
        const o = await order()
        const before = (await estimates(o)).rows
        const fail = jest
          .spyOn(link(), "create")
          .mockRejectedValueOnce(new Error("link down"))

        // The workflow engine rethrows a plain copy of the error.
        await expect(deliver(o)).rejects.toMatchObject({
          message: "link down",
        })
        fail.mockRestore()

        expect(await estimates(o)).toEqual({
          linked: undefined,
          rows: before,
        })
        await deliver(o)
        expect((await estimates(o)).rows).toBe(before + 1)
        expect((await estimates(o)).linked).toBeDefined()
        expect(alerts).toEqual([
          expect.stringContaining(`Pedido ${o.number}: falló`),
        ])
        expect(alerts[0]).not.toContain(o.email)
      })

      it("freezes the longest lead time of lines with different ones", async () => {
        const o = await order()
        const offers = await procurement().createOffer({
          supplier_id: supplierId,
          lead_time_min_days: 5,
          lead_time_max_days: 6,
          priority: 0,
        })
        const other = await procurement().createOffer({
          supplier_id: supplierId,
          lead_time_min_days: 2,
          lead_time_max_days: 9,
          priority: 0,
        })
        const { items } = await procurement().createItems(
          [offers, other].map((offer, index) => ({
            line_item_id: `ordli_${o.id}_${index}`,
            supplier_offer_id: offer.id,
            quantity: 1,
            expected_by: "2027-01-15",
          })),
        )
        await link().create(
          items.map((item) => ({
            [Modules.ORDER]: { order_id: o.id },
            [PROCUREMENT_MODULE]: { procurement_item_id: item.id },
          })),
        )

        await placed(o)

        expect((await detail(o)).delivery_estimate).toEqual(
          await expected(o.createdAt, undefined, { min: 5, max: 9 }),
        )
      })

      it("writes none for a canceled order or one without a shipping option", async () => {
        const canceled = await order()
        await handled("order.canceled", () =>
          cancelOrderWorkflow(getContainer()).run({
            input: { order_id: canceled.id },
          }),
        )
        const unshipped = await order({ shipped: false, address: null })
        const before = (await estimates(canceled)).rows

        await placed(canceled)
        await placed(unshipped)

        expect((await estimates(canceled)).rows).toBe(before)
        expect(await detail(unshipped)).toEqual({
          delivery_estimate: null,
          shipping: null,
          receipt: null,
          buyer: null,
          availability: [null],
        })
        expect(alerts).toEqual([])
      })

      it("writes none and alerts once for a year without holidays", async () => {
        const o = await order()
        const year = limaYearOf(o.createdAt) + 5
        const createdAt = `${year}-03-03T15:00:00.000Z`
        await getContainer()
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw('update "order" set created_at = ? where id = ?', [
            createdAt,
            o.id,
          ])
        const moved = {
          ...o,
          createdAt,
          number: o.number.replace(/-\d{4}-/, `-${year}-`),
        }
        const before = (await estimates(o)).rows

        await placed(moved)
        await placed(moved)

        expect((await estimates(o)).rows).toBe(before)
        expect((await tracked(moved)).delivery_estimate).toBeNull()
        expect(alerts).toEqual([
          expect.stringContaining(`Pedido ${moved.number}`),
        ])
        expect(alerts[0]).toContain(String(year))
      })
    })
  },
})
