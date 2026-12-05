import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import customerProductFavorite from "../../links/customer-product-favorite"
import {
  type Favorite,
  type FavoriteLinkRow,
  MAX_FAVORITES,
  toFavoriteList,
} from "./rules"

// Twice the limit: a 101-favorites race is accepted (C6) and Query's default
// take would hide rows.
const LIST_TAKE = MAX_FAVORITES * 2

/**
 * `listFavorites` (contract map): a read, so a Query helper the route calls
 * and not a workflow (Medusa workflows hold mutations; reads use `query.graph`).
 * Newest first through the link's extra column (spike, L29).
 */
export const listFavorites = async (
  container: MedusaContainer,
  customerId: string,
): Promise<Favorite[]> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: customerProductFavorite.entryPoint,
    fields: [
      "product_id",
      "favorited_at",
      "product.id",
      "product.handle",
      "product.status",
    ],
    filters: { customer_id: customerId },
    pagination: { order: { favorited_at: "DESC" }, take: LIST_TAKE },
  })
  return toFavoriteList(data as FavoriteLinkRow[])
}
