import { refundState } from "../culqi/refunds"
import {
  type Checkout,
  type Facts,
  GRACE_MS,
  type Problem,
  type ReportCharge,
  type ReportOrder,
  type ReportRefund,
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
  /**
   * What was returned is not certain, so no refund may be asked for before
   * the owner checks.
   */
  checkFirst?: true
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

const REFUND_PROBLEMS = new Set([
  "refunds_unread",
  "refunds_partial",
  "refunds_limit",
  "refund_unreadable",
])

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

  const refundsKnown = !facts.problems.some(({ code }) =>
    REFUND_PROBLEMS.has(code),
  )

  const moneyOf = (chargeId: string) => {
    const charge = charges.get(chargeId)
    const own = refundsOf(chargeId)
    const completed = own
      .filter((refund) => refund.status === "completa")
      .reduce((sum, refund) => sum + refund.amountCents, 0)
    const shown = charge?.amountRefunded ?? 0
    return {
      amountCents: charge?.amountCents,
      currency: charge?.currency,
      returnedCents: Math.max(completed, shown),
      // The charge may count a refund the list does not show, or not yet.
      ...(refundsKnown && shown <= completed
        ? {}
        : { checkFirst: true as const }),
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

  /**
   * The rejected refunds of a charge that nothing replaced yet, one per amount.
   * Culqi does not say which refund retries which, so each rejection needs its
   * own later completion of the same amount; anything less clear is for the
   * owner to check, and none may hide another.
   */
  const rejectionsOf = (chargeId: string) => {
    const own = refundsOf(chargeId).sort((a, b) => a.createdAt - b.createdAt)
    const rejected = own.filter(({ status }) => status === "rechazado")
    const completed = own.filter(({ status }) => status === "completa")
    const open = own.filter(
      ({ status }) => status === "pendiente" || status === "unknown",
    )
    // Oldest first on both sides: each rejection takes its nearest retry.
    const free = new Set(completed)
    const left = rejected.filter((refund) => {
      const retry = [...free].find(
        ({ amountCents, createdAt }) =>
          amountCents === refund.amountCents && createdAt >= refund.createdAt,
      )
      return !retry || !free.delete(retry)
    })
    // Rejections of one amount may be attempts of one refund: the latest speaks.
    const latest = new Map(left.map((refund) => [refund.amountCents, refund]))
    let coveredCents = 0
    const uncovered = [...latest.values()]
      .sort((a, b) => b.amountCents - a.amountCents)
      .filter(({ amountCents, createdAt }) => {
        // An open refund made after the rejection may well be its retry.
        const openCents = open
          .filter((refund) => refund.createdAt >= createdAt)
          .reduce((sum, refund) => sum + refund.amountCents, 0)
        if (openCents - coveredCents < amountCents) return true
        coveredCents += amountCents
        return false
      })
    const clear =
      left.length === 1 &&
      open.length === 0 &&
      !completed.some(({ createdAt }) => createdAt >= rejected[0].createdAt) &&
      charges.has(chargeId) &&
      !moneyOf(chargeId).checkFirst
    return { refunds: uncovered, clear }
  }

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

  // One charge, one instruction: what to do with it already covers its refunds.
  const listed = new Set(items.map((item) => item.chargeId))
  for (const chargeId of new Set(refunds.map((refund) => refund.chargeId))) {
    const charge = charges.get(chargeId)
    if (listed.has(chargeId) || (charge && settled(charge))) continue
    const orderNumber =
      canceled.get(chargeId)?.orderNumber ??
      orderOf(checkouts.get(chargeId))?.number
    const push = (refund: ReportRefund, kind: ItemKind, checkFirst: boolean) =>
      items.push({
        kind,
        chargeId,
        amountCents: refund.amountCents,
        currency: charge?.currency,
        at: refund.createdAt,
        returnedCents: 0,
        openRefund: refund.status !== "rechazado",
        ...(checkFirst ? { checkFirst: true as const } : {}),
        ...(orderNumber ? { orderNumber } : {}),
      })

    const rejections = rejectionsOf(chargeId)
    for (const refund of rejections.refunds) {
      push(refund, "refund_rejected", !rejections.clear)
    }
    for (const refund of refundsOf(chargeId)) {
      if (refund.status === "pendiente") {
        push(refund, "refund_pending", !refundsKnown)
      } else if (refund.status === "unknown") {
        push(refund, "refund_unknown", !refundsKnown)
      }
    }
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
