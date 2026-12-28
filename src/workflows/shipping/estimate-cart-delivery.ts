import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { graphRows } from "../../lib/graph-rows"
import { UBIGEO_SHIPPING_MODULE } from "../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"

type CartRow = {
  id: string
  shipping_methods?: ({ shipping_option_id?: string | null } | null)[]
}

type OptionRow = {
  transit_time?: { min_days: number; max_days: number } | null
}

/** The transit of the cart's shipping option, or null without one. */
const cartTransit = async (container: MedusaContainer, cartId: string) => {
  const [cart] = await graphRows<CartRow>(
    container,
    "cart",
    ["id", "shipping_methods.shipping_option_id"],
    { id: cartId },
  )
  if (!cart) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Cart with id: ${cartId} was not found`,
    )
  }
  const optionId = cart.shipping_methods?.[0]?.shipping_option_id
  if (!optionId) return null
  const [option] = await graphRows<OptionRow>(
    container,
    "shipping_option",
    ["transit_time.min_days", "transit_time.max_days"],
    { id: optionId },
  )
  const transit = option?.transit_time
  return transit ? { min: transit.min_days, max: transit.max_days } : null
}

/**
 * The calendar skips only the holidays it has, so a year without any would
 * answer a date that is too early. Fail instead.
 */
const assertHolidaysCover = async (
  ubigeo: UbigeoShippingModuleService,
  dates: string[],
) => {
  for (const year of new Set(dates.map((date) => date.slice(0, 4)))) {
    const holidays = await ubigeo.listHolidays(
      { date: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } },
      { select: ["id"], take: 1 },
    )
    if (!holidays.length) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `The holiday calendar has no dates for ${year}`,
      )
    }
  }
}

/**
 * When an order of this cart would arrive if placed now. Backorder lead times
 * are null until procurement exists.
 */
export const estimateCartDelivery = async (
  container: MedusaContainer,
  cartId: string,
) => {
  const transit = await cartTransit(container, cartId)
  if (!transit) return null
  const ubigeo = container.resolve<UbigeoShippingModuleService>(
    UBIGEO_SHIPPING_MODULE,
  )
  const quote = await ubigeo.estimateDelivery({
    placedAt: new Date(),
    transit,
    leadTimeDays: null,
  })
  await assertHolidaysCover(ubigeo, [quote.from, quote.to])
  return {
    delivery_from: quote.from,
    delivery_to: quote.to,
    transit_days: quote.transitDays,
    lead_time_days: quote.leadTimeDays,
  }
}
