import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  getVariantAvailability,
} from "@medusajs/framework/utils"
import { REGIME_CONFIG } from "../../config/regime"
import { graphRows } from "../../lib/graph-rows"
import {
  type VariantAvailability,
  variantAvailability,
} from "../../lib/variant-availability"
import { readEligibleOffers } from "./read-eligible-offers"

/** The Apple line is the brand collection with this handle (ADR 0007). */
export const APPLE_COLLECTION_HANDLE = "apple"

export type VariantAvailabilityRow = VariantAvailability & {
  variant_id: string
}

type VariantRow = {
  id: string
  manage_inventory: boolean
  allow_backorder: boolean
  product?: { collection?: { handle: string } | null } | null
}

/**
 * Availability of each existing variant at the stock locations of one sales
 * channel, in the requested order (ADR 0007, decisions 1 and 2). It applies no
 * publication or channel filter: callers that face the storefront do.
 */
export const readVariantAvailability = async (
  container: MedusaContainer,
  variantIds: string[],
  salesChannelId: string,
): Promise<VariantAvailabilityRow[]> => {
  if (variantIds.length === 0) return []
  const rows = await graphRows<VariantRow>(
    container,
    "product_variant",
    ["id", "manage_inventory", "allow_backorder", "product.collection.handle"],
    { id: variantIds },
  )
  // Medusa's own computation: stocked minus reserved at the channel's stock
  // locations, divided by each inventory item's required quantity.
  const stock = await getVariantAvailability(
    container.resolve(ContainerRegistrationKeys.QUERY),
    { variant_ids: variantIds, sales_channel_id: salesChannelId },
  )
  const byId = new Map(rows.map((row) => [row.id, row]))
  // Medusa's own computation can be negative (backorders) or null (no
  // inventory item).
  const availableOf = (id: string) =>
    Math.max(0, Math.floor(Number(stock[id]?.availability ?? 0)))
  // Only a sold-out variant that takes backorders reads its offers.
  const offers = await readEligibleOffers(
    container,
    rows
      .filter((row) => row.allow_backorder && availableOf(row.id) === 0)
      .map((row) => row.id),
  )
  const unmanaged: string[] = []
  const results = variantIds.flatMap((id) => {
    const row = byId.get(id)
    if (!row) return []
    const isAppleLine =
      row.product?.collection?.handle === APPLE_COLLECTION_HANDLE
    if (!row.manage_inventory) unmanaged.push(id)
    return [
      {
        variant_id: id,
        ...variantAvailability({
          is_apple_line: isAppleLine,
          apple_line_purchasable: REGIME_CONFIG.appleLinePurchasable,
          manage_inventory: row.manage_inventory,
          allow_backorder: row.allow_backorder,
          available: availableOf(id),
          offer: offers.get(id) ?? null,
        }),
      },
    ]
  })
  if (unmanaged.length > 0) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(
        `Configuration error: manage_inventory is off for variants ${unmanaged.join(", ")}`,
      )
  }
  return results
}
