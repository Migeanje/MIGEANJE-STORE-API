import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { graphRows } from "../../lib/graph-rows"
import { UBIGEO_SHIPPING_MODULE } from "../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"
import { readVariantAvailability } from "../catalog/read-variant-availability"
import {
  longestLeadTime,
  missingHolidayYears,
  readOptionTransit,
} from "./delivery-quote"

type CartRow = {
  id: string
  sales_channel_id?: string | null
  items?: ({ variant_id?: string | null } | null)[]
  shipping_methods?: ({ shipping_option_id?: string | null } | null)[]
}

const readCart = async (container: MedusaContainer, cartId: string) => {
  const [cart] = await graphRows<CartRow>(
    container,
    "cart",
    [
      "id",
      "sales_channel_id",
      "items.variant_id",
      "shipping_methods.shipping_option_id",
    ],
    { id: cartId },
  )
  if (!cart) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Cart with id: ${cartId} was not found`,
    )
  }
  return cart
}

/**
 * The calendar skips only the holidays it has, so a year without any would
 * answer a date that is too early. Fail instead.
 */
const assertHolidaysCover = async (
  ubigeo: UbigeoShippingModuleService,
  dates: string[],
) => {
  const [year] = await missingHolidayYears(ubigeo, dates)
  if (year) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `The holiday calendar has no dates for ${year}`,
    )
  }
}

/**
 * The largest minimum and the largest maximum lead time of the cart's
 * backorder lines, or null when no line is on order.
 */
const cartLeadTime = async (container: MedusaContainer, cart: CartRow) => {
  const variantIds = (cart.items ?? []).flatMap(
    (item) => item?.variant_id ?? [],
  )
  if (!cart.sales_channel_id) return null
  const rows = await readVariantAvailability(
    container,
    [...new Set(variantIds)],
    cart.sales_channel_id,
  )
  return longestLeadTime(rows.flatMap((row) => row.lead_time_days ?? []))
}

/** When an order of this cart would arrive if placed now. */
export const estimateCartDelivery = async (
  container: MedusaContainer,
  cartId: string,
) => {
  const cart = await readCart(container, cartId)
  const option = await readOptionTransit(
    container,
    cart.shipping_methods?.[0]?.shipping_option_id,
  )
  const transit = option?.days
  if (!transit) return null
  const ubigeo = container.resolve<UbigeoShippingModuleService>(
    UBIGEO_SHIPPING_MODULE,
  )
  const quote = await ubigeo.estimateDelivery({
    placedAt: new Date(),
    transit,
    leadTimeDays: await cartLeadTime(container, cart),
  })
  await assertHolidaysCover(ubigeo, [quote.from, quote.to])
  return {
    delivery_from: quote.from,
    delivery_to: quote.to,
    transit_days: quote.transitDays,
    lead_time_days: quote.leadTimeDays,
  }
}
