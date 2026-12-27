import type { MedusaContainer } from "@medusajs/framework/types"
import { graphRows } from "../../lib/graph-rows"

export type SalesChannelRow = { id: string } | null

/** The first of `channelIds` that sells the product, if any. */
export const sellingChannel = (
  channels: SalesChannelRow[] | undefined,
  channelIds: string[],
): string | undefined =>
  channelIds.find((id) => channels?.some((channel) => channel?.id === id))

/**
 * The requested products a storefront may see: published and in one of the
 * publishable key's sales channels, in the requested order. `linkField` reads
 * one linked record; products without it are left out.
 */
export const readPublishedLinks = async (
  container: MedusaContainer,
  productIds: string[],
  salesChannelIds: string[],
  linkField: "product_spec_sheet" | "expert_review",
): Promise<{ product_id: string; linked_id: string }[]> => {
  const rows = await graphRows<
    {
      id: string
      sales_channels?: SalesChannelRow[]
    } & Partial<Record<typeof linkField, { id: string } | null>>
  >(container, "product", ["id", "sales_channels.id", `${linkField}.id`], {
    id: productIds,
    status: "published",
  })
  const byId = new Map(rows.map((row) => [row.id, row]))
  return productIds.flatMap((id) => {
    const row = byId.get(id)
    const linked = row?.[linkField]
    return linked && sellingChannel(row?.sales_channels, salesChannelIds)
      ? [{ product_id: id, linked_id: linked.id }]
      : []
  })
}
