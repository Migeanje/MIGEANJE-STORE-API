import type { MedusaContainer } from "@medusajs/framework/types"
import { graphRows } from "../../lib/graph-rows"
import { type SalesChannelRow, sellingChannel } from "./published-products"
import {
  readVariantAvailability,
  type VariantAvailabilityRow,
} from "./read-variant-availability"

type VariantRow = {
  id: string
  product?: { status: string; sales_channels?: SalesChannelRow[] } | null
}

/**
 * `readVariantAvailability` for the storefront: only variants of published
 * products in one of the publishable key's sales channels.
 */
export const listVariantAvailability = async (
  container: MedusaContainer,
  variantIds: string[],
  salesChannelIds: string[],
): Promise<VariantAvailabilityRow[]> => {
  const rows = await graphRows<VariantRow>(
    container,
    "product_variant",
    ["id", "product.status", "product.sales_channels.id"],
    { id: variantIds },
  )
  const byChannel = new Map<string, string[]>()
  for (const row of rows) {
    if (row.product?.status !== "published") continue
    const channel = sellingChannel(row.product.sales_channels, salesChannelIds)
    if (!channel) continue
    byChannel.set(channel, [...(byChannel.get(channel) ?? []), row.id])
  }
  const found = new Map<string, VariantAvailabilityRow>()
  for (const [channel, ids] of byChannel) {
    for (const row of await readVariantAvailability(container, ids, channel)) {
      found.set(row.variant_id, row)
    }
  }
  return variantIds.flatMap((id) => found.get(id) ?? [])
}
