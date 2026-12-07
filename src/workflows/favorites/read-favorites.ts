import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import customerProductFavorite from "../../links/customer-product-favorite"
import type { Favorite, FavoriteLinkRow } from "./rules"
import { toFavoriteList } from "./rules"

const PAGE_SIZE = 100

/**
 * Reads all of a customer's favorite links, newest first, with each product's
 * handle and status. Links to unpublished products stay stored, so a customer
 * can hold more than 100 rows while at most 100 are visible (owner decision,
 * F3b T3 review): the rows are read in pages until a short page, and callers
 * keep only the published ones through `toFavoriteList`.
 */
export const readFavoriteRows = async (
  container: MedusaContainer,
  customerId: string,
): Promise<FavoriteLinkRow[]> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const rows: FavoriteLinkRow[] = []
  for (let skip = 0; ; skip += PAGE_SIZE) {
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
      pagination: {
        order: { favorited_at: "DESC" },
        take: PAGE_SIZE,
        skip,
      },
    })
    rows.push(...(data as FavoriteLinkRow[]))
    if (data.length < PAGE_SIZE) {
      return rows
    }
  }
}

/** The customer's visible favorites: published products, newest first. */
export const readFavorites = async (
  container: MedusaContainer,
  customerId: string,
): Promise<Favorite[]> =>
  toFavoriteList(await readFavoriteRows(container, customerId))
