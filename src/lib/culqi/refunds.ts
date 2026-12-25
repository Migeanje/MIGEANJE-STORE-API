import { type CulqiAnswer, errorObject } from "./answers"
import type { CulqiCharge } from "./charge"
import type { CulqiClient } from "./client"
import { PAGE_SIZE, walkNewestFirst } from "./paging"
import { asEpochMs, asInteger, asObject, asString } from "./read"

export type RefundStatus = "completa" | "pendiente" | "rechazado" | "unknown"

export type CulqiRefund = {
  id: string
  chargeId: string
  /** Céntimos. */
  amount: number
  status: RefundStatus
}

// The documentation spells them in several ways.
const STATUSES = new Map<string, RefundStatus>([
  ["completa", "completa"],
  ["completado", "completa"],
  ["pendiente", "pendiente"],
  ["rechazado", "rechazado"],
])

export function readRefund(body: unknown): CulqiRefund | undefined {
  const refund = asObject(body)
  const id = asString(refund?.id)
  const chargeId = asString(refund?.charge_id)
  const amount = asInteger(refund?.amount)
  if (refund?.object !== "refund" || !id?.startsWith("ref_")) return undefined
  if (!chargeId || amount === undefined) return undefined
  const status = asString(refund.status)?.toLowerCase() ?? ""
  return { id, chargeId, amount, status: STATUSES.get(status) ?? "unknown" }
}

export type RefundOutcome =
  | { kind: "refund"; refund: CulqiRefund }
  | { kind: "rejected"; status: number; errorType?: string }
  /** The refund may exist. */
  | { kind: "ambiguous" }

/** For the answer to a refund creation or fetch. */
export function classifyRefundAnswer(answer: CulqiAnswer): RefundOutcome {
  if (answer.kind === "no_answer") return { kind: "ambiguous" }
  const { status, body } = answer
  const refund = status < 300 ? readRefund(body) : undefined
  if (refund) return { kind: "refund", refund }
  const failure = status >= 400 && status < 500 ? errorObject(body) : undefined
  return failure
    ? { kind: "rejected", status, errorType: failure.type }
    : { kind: "ambiguous" }
}

export type RefundState = "not_refunded" | "fully_refunded" | "unconfirmed"

/**
 * Where a charge's money is (design D-c). `fully_refunded` needs a completed
 * refund, none open, and the larger of the two totals covering the charge.
 */
export function refundState(
  { amount, amountRefunded }: CulqiCharge,
  refunds: CulqiRefund[],
): RefundState {
  if (refunds.length === 0 && amountRefunded === 0) return "not_refunded"
  const completed = refunds
    .filter((refund) => refund.status === "completa")
    .reduce((sum, refund) => sum + refund.amount, 0)
  const settled = refunds.every(
    ({ status }) => status === "completa" || status === "rechazado",
  )
  const returned = Math.max(completed, amountRefunded ?? 0)
  return settled && completed > 0 && amount && returned >= amount
    ? "fully_refunded"
    : "unconfirmed"
}

export type RefundSearch =
  | { kind: "found"; refunds: CulqiRefund[] }
  /** The list could not be read in full: assume nothing about the charge. */
  | { kind: "failed"; reason: string }

// A refund cannot precede its charge; the margin covers coarse dates.
const SINCE_MARGIN_MS = 5 * 60_000

/**
 * A charge's refunds. `GET /v2/refunds` documents no charge filter, so it walks
 * the list back to the charge's creation (`sinceMs`), or to its end.
 */
export async function findRefunds(
  client: CulqiClient,
  {
    chargeId,
    sinceMs,
    signal,
  }: { chargeId: string; sinceMs?: number; signal?: AbortSignal },
): Promise<RefundSearch> {
  const refunds: CulqiRefund[] = []
  const reason = await walkNewestFirst({
    sinceMs: sinceMs === undefined ? undefined : sinceMs - SINCE_MARGIN_MS,
    list: (after) =>
      client.listRefunds({ limit: PAGE_SIZE, after }, { signal }),
    visit: async (item) => {
      const createdAt = asEpochMs(item.creation_date)
      const refund = readRefund(item)
      // Without its charge id or date, it could be one of ours.
      if (createdAt === undefined || !asString(item.charge_id)) {
        return { failed: "unreadable_refund" }
      }
      if (item.charge_id === chargeId) {
        if (!refund) return { failed: "unreadable_refund" }
        refunds.push(refund)
      }
      return { createdAt }
    },
  })
  return reason ? { kind: "failed", reason } : { kind: "found", refunds }
}
