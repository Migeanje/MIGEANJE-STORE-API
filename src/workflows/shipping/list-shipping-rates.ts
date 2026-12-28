import type { MedusaContainer } from "@medusajs/framework/types"
import { MathBN, Modules } from "@medusajs/framework/utils"
import { graphRows } from "../../lib/graph-rows"
import {
  SHIPPING_ZONE_LABELS,
  SHIPPING_ZONES,
  type ShippingZone,
} from "../../modules/ubigeo-shipping/domain/shipping-zone"

const CURRENCY = "pen"

type OptionRow = {
  id: string
  price_type: string
  transit_time?: {
    zone: ShippingZone
    min_days: number
    max_days: number
  } | null
  prices?: ({
    amount: number | string
    currency_code: string
    rules_count?: number | null
    price_list_id?: string | null
  } | null)[]
}

/** The option's flat PEN price without rules, in major units. */
const flatPrice = (option: OptionRow): number | undefined => {
  if (option.price_type !== "flat") return undefined
  const price = option.prices?.find(
    (candidate) =>
      candidate?.currency_code === CURRENCY &&
      !candidate.rules_count &&
      !candidate.price_list_id,
  )
  return price ? MathBN.convert(price.amount).toNumber() : undefined
}

/** The options a storefront may pick, filtered by their rules as core does. */
const storeOptionIds = async (container: MedusaContainer) => {
  const fulfillment = container.resolve(Modules.FULFILLMENT)
  const options = await fulfillment.listShippingOptionsForContext(
    { context: { is_return: "false", enabled_in_store: "true" } },
    { relations: ["rules"], take: null },
  )
  return options.map(({ id }) => id)
}

/** The cheapest store shipping option of each zone, in zone order. */
export const listShippingRates = async (container: MedusaContainer) => {
  const ids = await storeOptionIds(container)
  if (!ids.length) return []
  const options = await graphRows<OptionRow>(
    container,
    "shipping_option",
    [
      "id",
      "price_type",
      "transit_time.zone",
      "transit_time.min_days",
      "transit_time.max_days",
      "prices.amount",
      "prices.currency_code",
      "prices.rules_count",
      "prices.price_list_id",
    ],
    { id: ids },
  )
  const priced = options
    .flatMap((option) => {
      const amount = flatPrice(option)
      const transit = option.transit_time
      return transit && amount !== undefined
        ? [{ id: option.id, amount, transit }]
        : []
    })
    // Equal prices fall back to the id, so the answer never flips.
    .sort((a, b) => a.amount - b.amount || a.id.localeCompare(b.id))

  return SHIPPING_ZONES.flatMap((zone) => {
    const cheapest = priced.find((option) => option.transit.zone === zone)
    return cheapest
      ? [
          {
            zone,
            name: SHIPPING_ZONE_LABELS[zone],
            amount: cheapest.amount,
            currency_code: CURRENCY,
            transit_days: {
              min: cheapest.transit.min_days,
              max: cheapest.transit.max_days,
            },
          },
        ]
      : []
  })
}
