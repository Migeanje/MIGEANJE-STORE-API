import { formatOrderNumber } from "./order-number"
import type { OrderStatus } from "./order-status"
import { buildOrderView, type OrderViewRecord } from "./order-view"

/**
 * One row of the account order list (contract map, `GET /store/customers/me/orders`):
 * "summaries". It carries no email, address, items or timeline; the detail is
 * the confirmation page's job. Money follows the order view (ADR 0001): a plain
 * number in major units with the lowercase `currency_code`.
 */
export type OrderSummary = {
  id: string
  /** `MG-YYYY-NNNNNN` (ADR 0002). */
  number: string
  created_at: string | Date
  /** The ADR 0003 status. */
  status: OrderStatus
  total: number | null
  currency_code: string
  /** Units across all line items (the sum of their quantities). */
  item_count: number
}

/**
 * Summarizes an order. The status comes from `buildOrderView`, so the list and
 * the detail can never disagree. `null` for a draft order (ADR 0003, decision
 * 8), which the caller leaves out.
 */
export const summarizeOrder = (order: OrderViewRecord): OrderSummary | null => {
  const view = buildOrderView(order)
  if (!view) {
    return null
  }
  return {
    id: view.id,
    number: formatOrderNumber(order.display_id, order.created_at),
    created_at: view.created_at,
    status: view.status,
    total: view.totals.total,
    currency_code: view.currency_code,
    item_count: view.items.reduce(
      (sum, item) => sum + Number(item.quantity),
      0,
    ),
  }
}
