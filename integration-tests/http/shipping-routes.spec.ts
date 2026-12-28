import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createProductsWorkflow,
  createShippingOptionsWorkflow,
  deleteShippingOptionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { graphRows } from "../../src/lib/graph-rows"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { UBIGEO_SHIPPING_MODULE } from "../../src/modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../src/modules/ubigeo-shipping/service"
import { runSeed } from "../../src/scripts/seed/run"
import { stockVariant } from "../support/checkout"

jest.setTimeout(240 * 1000)

type OptionRow = {
  id: string
  type: { code: string } | null
  service_zone_id: string
  shipping_profile_id: string
}

type Fixture = {
  key: string
  regionId: string
  options: Record<string, OptionRow>
}

const ubigeoOf = (container: MedusaContainer) =>
  container.resolve<UbigeoShippingModuleService>(UBIGEO_SHIPPING_MODULE)

const buildFixture = async (container: MedusaContainer): Promise<Fixture> => {
  await runSeed(container, ["reference", "setup"], { nodeEnv: "test" })
  const [key] = await graphRows<{ token: string }>(
    container,
    "api_key",
    ["token"],
    { type: "publishable" },
  )
  const [region] = await graphRows<{ id: string }>(container, "region", ["id"])
  const options = await graphRows<OptionRow>(container, "shipping_option", [
    "id",
    "type.code",
    "service_zone_id",
    "shipping_profile_id",
  ])
  return {
    key: key.token,
    regionId: region.id,
    options: Object.fromEntries(options.map((o) => [o.type?.code, o])),
  }
}

type Extra = {
  code: string
  like: OptionRow
  amount: number
  /** The zone of its transit time; no transit link without one. */
  zone?: "lima_metro" | "callao" | "rest_of_peru"
  enabledInStore?: boolean
  isReturn?: boolean
  regionPriceOnly?: string
}

/** One more shipping option beside the seeded ones. */
const addOption = async (container: MedusaContainer, extra: Extra) => {
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const {
    result: [option],
  } = await createShippingOptionsWorkflow(container).run({
    input: [
      {
        name: extra.code,
        price_type: "flat" as const,
        provider_id: "manual_manual",
        service_zone_id: extra.like.service_zone_id,
        shipping_profile_id: extra.like.shipping_profile_id,
        type: { label: extra.code, description: "", code: extra.code },
        prices: extra.regionPriceOnly
          ? [{ region_id: extra.regionPriceOnly, amount: extra.amount }]
          : [{ currency_code: "pen", amount: extra.amount }],
        rules: [
          {
            attribute: "enabled_in_store",
            value: String(extra.enabledInStore ?? true),
            operator: "eq" as const,
          },
          {
            attribute: "is_return",
            value: String(extra.isReturn ?? false),
            operator: "eq" as const,
          },
        ],
      },
    ],
  })
  if (extra.zone) {
    const transit = await ubigeoOf(container).createTransitTimes({
      zone: extra.zone,
      min_days: 7,
      max_days: 9,
    })
    await link.create({
      [Modules.FULFILLMENT]: { shipping_option_id: option.id },
      [UBIGEO_SHIPPING_MODULE]: { transit_time_id: transit.id },
    })
  }
  return option.id
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let fixture: Fixture

    beforeAll(async () => {
      fixture = await buildFixture(getContainer())
    })

    const config = () => ({
      headers: { "x-publishable-api-key": fixture.key },
      validateStatus: () => true,
    })
    const get = (path: string) => api.get(`/store/${path}`, config())

    const createCart = async () => {
      const response = await api.post(
        "/store/carts",
        { region_id: fixture.regionId },
        config(),
      )
      return response.data.cart.id as string
    }

    const createShippedCart = async (zone: string, province: string) => {
      const cartId = await createCart()
      await api.post(
        `/store/carts/${cartId}`,
        { shipping_address: { country_code: "pe", province } },
        config(),
      )
      const response = await api.post(
        `/store/carts/${cartId}/shipping-methods`,
        { option_id: fixture.options[zone].id },
        config(),
      )
      expect(response.status).toBe(200)
      return cartId
    }

    it.each(["ubigeo", "shipping-rates", "carts/cart_x/delivery-estimate"])(
      "%s requires a publishable key",
      async (path) => {
        const response = await api.get(`/store/${path}`, {
          validateStatus: () => true,
        })

        expect(response.status).toBe(400)
        expect(response.data.message).toContain("x-publishable-api-key")
      },
    )

    it("answers the whole ubigeo tree, sorted by code", async () => {
      const response = await get("ubigeo")

      expect(response.status).toBe(200)
      const { ubigeo } = response.data
      expect(ubigeo).toEqual(await ubigeoOf(getContainer()).tree())
      expect(ubigeo).toHaveLength(25)
      const lima = ubigeo.find((d: { code: string }) => d.code === "15")
      expect(Object.keys(lima).sort()).toEqual([
        "code",
        "iso_3166_2",
        "name",
        "provincias",
      ])
      expect(Object.keys(lima.provincias[0]).sort()).toEqual([
        "code",
        "distritos",
        "name",
      ])
      expect(lima.provincias[0].distritos).toContainEqual({
        code: "150122",
        name: "Miraflores",
      })
    })

    const rate = (
      zone: string,
      name: string,
      amount: number,
      min: number,
      max: number,
    ) => ({
      zone,
      name,
      amount,
      currency_code: "pen",
      transit_days: { min, max },
    })
    const SEEDED_RATES = [
      rate("lima_metro", "Lima Metropolitana", 10, 1, 2),
      rate("callao", "Callao", 12, 1, 2),
      rate("rest_of_peru", "Resto del Perú", 20, 3, 5),
    ]

    it("answers one rate per zone, in zone order", async () => {
      const response = await get("shipping-rates")

      expect(response.status).toBe(200)
      expect(response.data).toEqual({ shipping_rates: SEEDED_RATES })
    })

    it("skips the options a storefront cannot pick", async () => {
      const container = getContainer()
      const like = fixture.options.lima_metro
      const hidden = { like, amount: 1, zone: "lima_metro" as const }
      await addOption(container, {
        ...hidden,
        code: "admin-only",
        enabledInStore: false,
      })
      await addOption(container, { ...hidden, code: "return", isReturn: true })
      await addOption(container, {
        ...hidden,
        code: "region-price",
        regionPriceOnly: fixture.regionId,
      })
      await addOption(container, {
        code: "no-transit",
        like,
        amount: 1,
      })
      const deleted = await addOption(container, {
        ...hidden,
        code: "deleted",
      })
      await deleteShippingOptionsWorkflow(container).run({
        input: { ids: [deleted] },
      })

      const response = await get("shipping-rates")

      expect(response.data).toEqual({ shipping_rates: SEEDED_RATES })
    })

    it("answers the cheapest option of a zone", async () => {
      const container = getContainer()
      const like = fixture.options.callao
      for (const [code, amount] of [
        ["cheaper", 8.5],
        ["dearer", 30],
      ] as const) {
        await addOption(container, { code, like, amount, zone: "callao" })
      }

      const response = await get("shipping-rates")

      expect(response.data.shipping_rates[1]).toEqual(
        rate("callao", "Callao", 8.5, 7, 9),
      )
    })

    it("estimates the delivery of the cart's shipping method", async () => {
      const cartId = await createShippedCart("rest_of_peru", "pe-are")
      const estimate = () =>
        ubigeoOf(getContainer()).estimateDelivery({
          placedAt: new Date(),
          transit: { min: 3, max: 5 },
          leadTimeDays: null,
        })
      const before = await estimate()

      const response = await get(`carts/${cartId}/delivery-estimate`)

      expect(response.status).toBe(200)
      // Either side of a Lima midnight.
      expect(
        [before, await estimate()].map(({ from, to }) => ({
          delivery_estimate: {
            delivery_from: from,
            delivery_to: to,
            transit_days: { min: 3, max: 5 },
            lead_time_days: null,
          },
        })),
      ).toContainEqual(response.data)
    })

    /** A variant of its own, sold on order when it gets a lead time. */
    const createVariant = async (
      title: string,
      stock: number,
      leadTime?: [number, number],
    ) => {
      const container = getContainer()
      const [channel] = await graphRows<{ id: string }>(
        container,
        "sales_channel",
        ["id"],
      )
      const [location] = await graphRows<{ id: string }>(
        container,
        "stock_location",
        ["id"],
      )
      const {
        result: [product],
      } = await createProductsWorkflow(container).run({
        input: {
          products: [
            {
              title,
              status: "published",
              options: [{ title: "Size", values: ["One"] }],
              sales_channels: [{ id: channel.id }],
              shipping_profile_id:
                fixture.options.rest_of_peru.shipping_profile_id,
              variants: [
                {
                  title: "One",
                  options: { Size: "One" },
                  manage_inventory: true,
                  allow_backorder: Boolean(leadTime),
                  prices: [{ currency_code: "pen", amount: 100 }],
                },
              ],
            },
          ],
        },
      })
      const variantId = product.variants[0].id
      await stockVariant(container, variantId, location.id, stock)
      if (!leadTime) return { variantId, offerId: "" }

      const procurement =
        container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
      const supplier = await procurement.createSupplier({
        name: title,
        type: "local_importer",
      })
      const offer = await procurement.createOffer({
        supplier_id: supplier.id,
        lead_time_min_days: leadTime[0],
        lead_time_max_days: leadTime[1],
        priority: 0,
      })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.PRODUCT]: { product_variant_id: variantId },
        [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
      })
      return { variantId, offerId: offer.id }
    }

    it("adds the largest minimum and maximum of the backorder lines", async () => {
      const lines = [
        await createVariant("In stock", 5),
        await createVariant("Short then long", 0, [10, 30]),
        await createVariant("Long then short", 0, [15, 20]),
        await createVariant("Withdrawn", 0, [40, 50]),
      ]
      const cartId = await createShippedCart("rest_of_peru", "pe-are")
      for (const { variantId } of lines) {
        const added = await api.post(
          `/store/carts/${cartId}/line-items`,
          { variant_id: variantId, quantity: 1 },
          config(),
        )
        expect(added.status).toBe(200)
      }
      // Its line stays in the cart, unavailable, so it adds no lead time.
      await getContainer()
        .resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
        .updateOffer(lines[3].offerId, { active: false })
      const estimate = () =>
        ubigeoOf(getContainer()).estimateDelivery({
          placedAt: new Date(),
          transit: { min: 3, max: 5 },
          leadTimeDays: { min: 15, max: 30 },
        })
      const before = await estimate()

      const response = await get(`carts/${cartId}/delivery-estimate`)

      expect(response.status).toBe(200)
      // Either side of a Lima midnight.
      expect(
        [before, await estimate()].map(({ from, to }) => ({
          delivery_estimate: {
            delivery_from: from,
            delivery_to: to,
            transit_days: { min: 3, max: 5 },
            lead_time_days: { min: 15, max: 30 },
          },
        })),
      ).toContainEqual(response.data)
    })

    it("answers null while the cart has no shipping method", async () => {
      const response = await get(
        `carts/${await createCart()}/delivery-estimate`,
      )

      expect(response.status).toBe(200)
      expect(response.data).toEqual({ delivery_estimate: null })
    })

    it("answers null when the option has no transit time", async () => {
      const container = getContainer()
      const cartId = await createShippedCart("callao", "pe-cal")
      const link = container.resolve(ContainerRegistrationKeys.LINK)
      const [option] = await graphRows<{ transit_time: { id: string } }>(
        container,
        "shipping_option",
        ["transit_time.id"],
        { id: fixture.options.callao.id },
      )
      await link.dismiss({
        [Modules.FULFILLMENT]: {
          shipping_option_id: fixture.options.callao.id,
        },
        [UBIGEO_SHIPPING_MODULE]: { transit_time_id: option.transit_time.id },
      })

      const response = await get(`carts/${cartId}/delivery-estimate`)

      expect(response.status).toBe(200)
      expect(response.data).toEqual({ delivery_estimate: null })
    })

    it("fails when only the last delivery date passes the calendar's end", async () => {
      const cartId = await createShippedCart("callao", "pe-cal")
      const service = ubigeoOf(getContainer())
      const [transit] = await service.listTransitTimes({ zone: "callao" })
      // About 14 months of business days: always reaches another year.
      await service.updateTransitTimes({ id: transit.id, max_days: 300 })
      const year = new Date().getUTCFullYear()
      const later = await service.listHolidays(
        { date: { $gt: `${year}-12-31` } },
        { take: null },
      )
      await service.deleteHolidays(later.map(({ id }) => id))

      const response = await get(`carts/${cartId}/delivery-estimate`)

      expect(response.status).toBe(500)
      expect(response.data.message).toContain("holiday calendar")
    })

    it("fails instead of guessing when the holiday calendar ends early", async () => {
      const cartId = await createShippedCart("callao", "pe-cal")
      const service = ubigeoOf(getContainer())
      const holidays = await service.listHolidays({}, { take: null })
      await service.deleteHolidays(holidays.map(({ id }) => id))

      const response = await get(`carts/${cartId}/delivery-estimate`)

      expect(response.status).toBe(500)
      expect(response.data.type).toBe("unexpected_state")
      expect(response.data.message).toContain("holiday calendar")
    })

    it("answers 404 for an unknown cart", async () => {
      const response = await get("carts/cart_unknown/delivery-estimate")

      expect(response.status).toBe(404)
      expect(response.data.type).toBe("not_found")
    })
  },
})
