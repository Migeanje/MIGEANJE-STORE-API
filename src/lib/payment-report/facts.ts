/**
 * What the daily payment report knows (ADR 0009, M20 and M21). Ids, amounts
 * and dates only: no personal data ever enters it. Times are epoch
 * milliseconds and amounts are céntimos.
 */
import type { RefundStatus } from "../culqi/refunds"

/** An approved Culqi charge that carries this store's metadata. */
export type ReportCharge = {
  id: string
  createdAt: number
  amountCents: number
  /** Uppercase ISO code. */
  currency: string
  amountRefunded?: number
  sessionId?: string
  collectionId?: string
}

export type ReportRefund = {
  id: string
  chargeId: string
  amountCents: number
  status: RefundStatus
  createdAt: number
}

export type ReportOrder = {
  number: string
  canceled: boolean
  /** The charge ids its payments hold. */
  chargeIds: string[]
}

export type Checkout =
  | { kind: "order"; order: ReportOrder }
  | { kind: "no_order" }
  | { kind: "not_found" }

/** A canceled order whose payments still hold a charge. */
export type CanceledCharge = {
  orderNumber: string
  canceledAt: number
  chargeId: string
}

/** A payment of the store whose charge Culqi does not have as approved. */
export type MissingCharge = {
  chargeId: string
  amountCents?: number
  currency?: string
  /** When the payment was recorded. */
  createdAt: number
}

/** Why the report could not see everything. */
export type ProblemCode =
  | "charges_unread"
  | "charges_partial"
  | "charges_limit"
  | "refunds_unread"
  | "refunds_partial"
  | "refunds_limit"
  | "charge_unreadable"
  | "refund_unreadable"
  | "charge_lookup_failed"
  | "orders_unread"
  | "orders_limit"
  | "payments_unread"
  | "payments_limit"

export type Problem = { code: ProblemCode; id?: string }

export type Facts = {
  now: number
  /** The charges of the report window. */
  charges: ReportCharge[]
  /** Older charges, fetched because a refund or a canceled order names them. */
  olderCharges: ReportCharge[]
  /** Approved charges of the window without this store's metadata. */
  unmarked: number
  refunds: ReportRefund[]
  /** By charge id. A missing entry means the store could not be read. */
  checkouts: Map<string, Checkout>
  canceled: CanceledCharge[]
  missing: MissingCharge[]
  /** Charges a payment holds that Culqi returned without our metadata. */
  noMetadata: number
  problems: Problem[]
}

export const CHARGE_WINDOW_MS = 48 * 3_600_000
/** Younger charges may belong to a completion still running. */
export const GRACE_MS = 30 * 60_000
/** How far back refunds and canceled orders are read. */
export const HISTORY_DAYS = 30
export const HISTORY_MS = HISTORY_DAYS * 24 * 3_600_000
