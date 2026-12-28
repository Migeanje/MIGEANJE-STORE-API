import type { RemoteQueryFunction } from "@medusajs/framework/types"

/** A cart that already has its order only answers it again: nothing to check. */
export const cartHasOrder = async (
  cartId: string,
  query: Pick<RemoteQueryFunction, "graph">,
): Promise<boolean> => {
  const {
    data: [link],
  } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cartId },
  })
  return Boolean(link?.order_id)
}
