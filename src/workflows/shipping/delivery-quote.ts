import type { MedusaContainer } from "@medusajs/framework/types"
import { graphRows } from "../../lib/graph-rows"
import type { ShippingZone } from "../../modules/ubigeo-shipping/domain/shipping-zone"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"

/** What the cart estimate and the order's frozen estimate share. */

type OptionRow = {
  transit_time?: {
    zone: ShippingZone
    min_days: number
    max_days: number
  } | null
}

/** The zone and transit of a shipping option, or null without them. */
export const readOptionTransit = async (
  container: MedusaContainer,
  optionId: string | null | undefined,
) => {
  if (!optionId) return null
  const [option] = await graphRows<OptionRow>(
    container,
    "shipping_option",
    ["transit_time.zone", "transit_time.min_days", "transit_time.max_days"],
    { id: optionId },
  )
  const transit = option?.transit_time
  return transit
    ? {
        zone: transit.zone,
        days: { min: transit.min_days, max: transit.max_days },
      }
    : null
}

/** The largest minimum and the largest maximum, or null without any. */
export const longestLeadTime = (
  leadTimes: ReadonlyArray<{ min: number; max: number }>,
) =>
  leadTimes.length
    ? {
        min: Math.max(...leadTimes.map((leadTime) => leadTime.min)),
        max: Math.max(...leadTimes.map((leadTime) => leadTime.max)),
      }
    : null

/**
 * The years of `dates` without any holiday. The calendar skips only the
 * holidays it has, so such a year gives a date that is too early.
 */
export const missingHolidayYears = async (
  ubigeo: UbigeoShippingModuleService,
  dates: string[],
) => {
  const missing: string[] = []
  for (const year of new Set(dates.map((date) => date.slice(0, 4)))) {
    const holidays = await ubigeo.listHolidays(
      { date: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } },
      { select: ["id"], take: 1 },
    )
    if (!holidays.length) missing.push(year)
  }
  return missing
}
