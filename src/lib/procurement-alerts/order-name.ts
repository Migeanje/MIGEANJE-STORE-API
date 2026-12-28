import type { MedusaContainer } from "@medusajs/framework/types"
import { graphRows } from "../graph-rows"
import { formatOrderNumber } from "../order-number"

/**
 * The order number an alert names, or the order id when it cannot be read:
 * the alert of a failure must go out even with the database down.
 */
export const orderName = async (
  container: MedusaContainer,
  orderId: string,
): Promise<string> => {
  try {
    const [order] = await graphRows<{ display_id: number; created_at: string }>(
      container,
      "order",
      ["display_id", "created_at"],
      { id: orderId },
    )
    return formatOrderNumber(Number(order.display_id), order.created_at)
  } catch {
    return orderId
  }
}
