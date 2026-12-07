/**
 * Pure rules for customer favorites (docs/data-model/customer-favorites.md).
 * No framework imports: the steps and the route feed them plain data.
 */

/** F1's `MAX_FAVORITES`; ADR 0004 point 9 keeps the limit on the server. */
export const MAX_FAVORITES = 100

/** Contract map, error codes: `favorites_limit` (NOT_ALLOWED) and its copy. */
export const FAVORITES_LIMIT_CODE = "favorites_limit"
export const FAVORITES_LIMIT_MESSAGE =
  "Tu lista de favoritos está llena: quita uno para guardar otro."

/** Contract map, error codes: `invalid_product` (404). The copy is F1's. */
export const INVALID_PRODUCT_CODE = "invalid_product"
export const INVALID_PRODUCT_MESSAGE = "Product was not found"

export type AddFavoriteFacts = {
  /** The product exists and its status is `published`. */
  published: boolean
  alreadyFavorite: boolean
  /**
   * The customer's visible favorites: links to published products only, the
   * set the list shows. Links to unpublished products stay stored and do not
   * count toward the limit.
   */
  count: number
}

export type AddFavoriteDecision =
  | "invalid_product"
  | "already"
  | "limit"
  | "add"

/**
 * Order matters: the product is checked first, then an existing favorite is a
 * no-op (even on a full list, so it keeps its position), then the limit.
 */
export const decideAddFavorite = (
  facts: AddFavoriteFacts,
): AddFavoriteDecision => {
  if (!facts.published) {
    return "invalid_product"
  }
  if (facts.alreadyFavorite) {
    return "already"
  }
  if (facts.count >= MAX_FAVORITES) {
    return "limit"
  }
  return "add"
}

export type FavoriteLinkRow = {
  product_id: string
  favorited_at: string | Date
  product?: { id: string; handle: string; status: string } | null
}

export type Favorite = {
  product_id: string
  /** The storefront's slug (seed plan, T9). */
  handle: string
  favorited_at: string
}

/**
 * Shapes link rows (already newest first) for the response and leaves out
 * unpublished products: the link keeps them (spike, L29).
 */
export const toFavoriteList = (rows: FavoriteLinkRow[]): Favorite[] =>
  rows.flatMap((row) =>
    row.product?.status === "published"
      ? [
          {
            product_id: row.product_id,
            handle: row.product.handle,
            favorited_at: new Date(row.favorited_at).toISOString(),
          },
        ]
      : [],
  )
