import { ProcurementRuleError } from "./errors"
import { integerAtLeast, requiredText } from "./fields"

export const ITEM_STATUSES = [
  "pending",
  "purchased",
  "in_transit",
  "received",
  "canceled",
] as const

export type ItemStatus = (typeof ITEM_STATUSES)[number]

export const CANCEL_REASONS = ["order_canceled"] as const

export type CancelReason = (typeof CANCEL_REASONS)[number]

/** The statuses a cancel moves from (docs/state-machines/procurement-item.md). */
export const CANCELABLE_STATUSES: readonly ItemStatus[] = [
  "pending",
  "purchased",
  "in_transit",
]

export const canCancelItem = (status: ItemStatus): boolean =>
  CANCELABLE_STATUSES.includes(status)

export const DATE_PATTERN = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"

/** One order line to buy, with the offer chosen for it. */
export type ProcurementLine = {
  line_item_id: string
  supplier_offer_id: string
  quantity: number
  /** Lima date, computed by the caller from the offer's maximum lead time. */
  expected_by: string
}

export function assertProcurementLine(line: ProcurementLine): void {
  requiredText("line_item_id", line.line_item_id)
  requiredText("supplier_offer_id", line.supplier_offer_id)
  integerAtLeast("quantity", line.quantity, 1)
  if (!new RegExp(DATE_PATTERN).test(line.expected_by)) {
    throw new ProcurementRuleError("expected_by must be YYYY-MM-DD")
  }
}
