import type { MedusaContainer } from "@medusajs/framework/types"
import { readFavorites } from "./read-favorites"
import type { Favorite } from "./rules"

/**
 * `listFavorites` (contract map): a read, so a Query helper the route calls
 * and not a workflow (Medusa workflows hold mutations; reads use `query.graph`).
 * Newest first through the link's extra column (spike, L29), published
 * products only. It reads every stored link, not a fixed window: hidden links
 * are not capped, so a window could push visible favorites out of the list.
 */
export const listFavorites = async (
  container: MedusaContainer,
  customerId: string,
): Promise<Favorite[]> => readFavorites(container, customerId)
