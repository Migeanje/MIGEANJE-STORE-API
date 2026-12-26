import { refundState } from "../culqi/refunds"
import {
  type Checkout,
  type Facts,
  GRACE_MS,
  type Problem,
  type ReportCharge,
  type ReportOrder,
} from "./facts"

export type ItemKind =
  | "missing_charge"
  | "orphan"
  | "duplicate"
  | "canceled"
  | "refund_rejected"
  | "refund_unknown"
  | "unresolved"
  | "refund_pending"
  | "unchecked"

export type ReportItem = {
  kind: ItemKind
  chargeId: string
  /** Absent when the charge could not be read. */
  amountCents?: number
  currency?: string
  at: number
  orderNumber?: string
  /** Already returned to the customer. */
  returnedCents: number
  /** A refund is still open: asking for another could pay twice. */
  openRefund: boolean
}

export type Report = {
  /** Most urgent first. */
  items: ReportItem[]
  matched: number
  recent: number
  unmarked: number
  noMetadata: number
  problems: Problem[]
}

// Goods about to leave unpaid come first, then money taken for nothing.
const URGENCY: ItemKind[] = [
  "missing_charge",
  "orphan",
  "duplicate",
  "canceled",
  "refund_rejected",
  "refund_unknown",
  "unresolved",
  "refund_pending",
  "unchecked",
]

const REFUND_KINDS = {
  pendiente: "refund_pending",
  rechazado: "refund_rejected",
  unknown: "refund_unknown",
} as const

const orderOf = (checkout: Checkout | undefined): ReportOrder | undefined =>
  checkout?.kind === "order" ? checkout.order : undefined

/** Where a charge that holds money belongs; nothing for a matched one. */
function kindOf(
  chargeId: string,
  checkout: Checkout | undefined,
): ItemKind | undefined {
  if (!checkout) return "unchecked"
  if (checkout.kind === "not_found") return "unresolved"
  if (checkout.kind === "no_order") return "orphan"
  const { chargeIds } = checkout.order
  if (chargeIds.includes(chargeId)) return undefined
  return chargeIds.length ? "duplicate" : "orphan"
}

/**
 * Classifies what was read (ADR 0005 decision 15, steps 2 and 3). The charge
 * ids in the orders' payments decide, never a status alone.
 */
export function classify(facts: Facts): Report {
  const { now, refunds, checkouts } = facts
  const charges = new Map(
    [...facts.olderCharges, ...facts.charges].map((c) => [c.id, c]),
  )
  const refundsOf = (chargeId: string) =>
    refunds.filter((refund) => refund.chargeId === chargeId)

  const moneyOf = (chargeId: string) => {
    const charge = charges.get(chargeId)
    const own = refundsOf(chargeId)
    const completed = own
      .filter((refund) => refund.status === "completa")
      .reduce((sum, refund) => sum + refund.amountCents, 0)
    return {
      amountCents: charge?.amountCents,
      currency: charge?.currency,
      returnedCents: Math.max(completed, charge?.amountRefunded ?? 0),
      openRefund: own.some(
        ({ status }) => status === "pendiente" || status === "unknown",
      ),
    }
  }

  const settled = ({ id, amountCents, amountRefunded }: ReportCharge) =>
    refundState(
      { id, amount: amountCents, amountRefunded },
      refundsOf(id).map((refund) => ({
        id: refund.id,
        chargeId: id,
        amount: refund.amountCents,
        status: refund.status,
      })),
    ) === "fully_refunded"

  const items: ReportItem[] = []
  const canceled = new Map(
    facts.canceled.map((entry) => [entry.chargeId, entry]),
  )
  for (const { chargeId, amountCents, currency, createdAt } of facts.missing) {
    const order = orderOf(checkouts.get(chargeId))
    // Nothing else can be said about a charge Culqi does not have.
    canceled.delete(chargeId)
    items.push({
      kind: "missing_charge",
      chargeId,
      amountCents,
      currency,
      at: createdAt,
      returnedCents: 0,
      openRefund: false,
      ...(order ? { orderNumber: order.number } : {}),
    })
  }
  let matched = 0
  let recent = 0

  for (const charge of facts.charges) {
    if (settled(charge)) continue
    const checkout = checkouts.get(charge.id)
    const order = orderOf(checkout)
    if (order?.canceled && order.chargeIds.includes(charge.id)) {
      if (!canceled.has(charge.id)) {
        canceled.set(charge.id, {
          orderNumber: order.number,
          canceledAt: charge.createdAt,
          chargeId: charge.id,
        })
      }
      continue
    }
    if (now - charge.createdAt < GRACE_MS) {
      recent++
      continue
    }
    const kind = kindOf(charge.id, checkout)
    if (!kind) {
      matched++
      continue
    }
    items.push({
      kind,
      chargeId: charge.id,
      at: charge.createdAt,
      ...moneyOf(charge.id),
      ...(order ? { orderNumber: order.number } : {}),
    })
  }

  for (const { chargeId, orderNumber, canceledAt } of canceled.values()) {
    const charge = charges.get(chargeId)
    if (charge && settled(charge)) continue
    items.push({
      kind: "canceled",
      chargeId,
      orderNumber,
      at: canceledAt,
      ...moneyOf(chargeId),
    })
  }

  for (const refund of refunds) {
    if (refund.status === "completa") continue
    const charge = charges.get(refund.chargeId)
    // A rejected refund that a later one made good.
    if (charge && settled(charge)) continue
    const orderNumber =
      canceled.get(refund.chargeId)?.orderNumber ??
      orderOf(checkouts.get(refund.chargeId))?.number
    items.push({
      kind: REFUND_KINDS[refund.status],
      chargeId: refund.chargeId,
      amountCents: refund.amountCents,
      currency: charge?.currency,
      at: refund.createdAt,
      returnedCents: 0,
      openRefund: refund.status !== "rechazado",
      ...(orderNumber ? { orderNumber } : {}),
    })
  }

  items.sort(
    (a, b) => URGENCY.indexOf(a.kind) - URGENCY.indexOf(b.kind) || a.at - b.at,
  )
  return {
    items,
    matched,
    recent,
    unmarked: facts.unmarked,
    noMetadata: facts.noMetadata,
    problems: facts.problems,
  }
}
