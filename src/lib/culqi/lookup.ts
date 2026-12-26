/**
 * "Has this checkout been charged already?" (ADR 0005 decision 8, design D-b
 * and D-c). Anything unclear is `unknown` or `failed`: only `none` allows a
 * charge.
 */
import {
  type CulqiCharge,
  isApprovedCharge,
  isDeniedCharge,
  readCharge,
  readMetadata,
} from "./charge"
import { COLLECTION_KEY, type CulqiClient, SESSION_KEY } from "./client"
import { CHARGE_PAGE_SIZE, type VisitResult, walkNewestFirst } from "./paging"
import { asEpochMs, asObject, asString, type JsonObject } from "./read"
import { findRefunds, refundState } from "./refunds"

export const LOOKUP_WINDOW_MS = 20 * 60_000
// Lookup, charge and second lookup must stay under 60 s (design D-h).
const LOOKUP_BUDGET_MS = 15_000

export type LookupInput = {
  /**
   * Only tells apart a charge without any metadata: charges are not filtered
   * by it. Never returned or logged.
   */
  email: string
  sessionId: string
  paymentCollectionId: string
  amountCents: number
  currency: string
  now: Date
  /** Search from here when it is older than the window (design D-e). */
  since?: Date
  /** Charges Culqi already denied to this session (the error's `charge_id`). */
  deniedChargeIds?: string[]
}

export type LookupResult =
  /** No charge of this checkout in the window. */
  | { kind: "none" }
  /** Charged, in full and not refunded: use it instead of charging. */
  | { kind: "adopt"; charge: CulqiCharge }
  /** A charge of this checkout exists and cannot be settled. Never charge. */
  | {
      kind: "unknown"
      reason:
        | "amount_mismatch"
        | "several_charges"
        | "refund_unconfirmed"
        | "refunds_unreadable"
        | "incomplete_search"
    }
  /** The search did not complete. Do not charge. `reason` is for the log. */
  | { kind: "failed"; reason: string }

export async function lookupCharge(
  client: CulqiClient,
  input: LookupInput,
  { budgetMs = LOOKUP_BUDGET_MS }: { budgetMs?: number } = {},
): Promise<LookupResult> {
  const signal = AbortSignal.timeout(budgetMs)
  const windowStart = input.now.getTime() - LOOKUP_WINDOW_MS
  const sinceMs = Math.min(windowStart, input.since?.getTime() ?? windowStart)
  const matches: CulqiCharge[] = []

  const denied = new Set(input.deniedChargeIds)
  const email = input.email.toLowerCase()

  const isOurs = (metadata: JsonObject) =>
    metadata[SESSION_KEY] === input.sessionId ||
    metadata[COLLECTION_KEY] === input.paymentCollectionId

  // Metadata that names another checkout: none of this lookup's business.
  const isForeign = (body: JsonObject) => {
    const metadata = readMetadata(body)
    return metadata !== undefined && !isOurs(metadata)
  }

  // Readable, and none of them is the checkout's.
  const isSomeoneElses = (...bodies: JsonObject[]) => {
    const emails = bodies.flatMap((body) => asString(body.email) ?? [])
    return (
      email !== "" &&
      emails.length > 0 &&
      emails.every((other) => other.toLowerCase() !== email)
    )
  }

  // Enough to decide about one of ours without fetching it.
  const isComplete = (item: JsonObject, charge = readCharge(item)) =>
    isApprovedCharge(item) &&
    charge?.createdAt !== undefined &&
    charge.metadata !== undefined &&
    charge.amount !== undefined &&
    charge.currency !== undefined &&
    charge.amountRefunded !== undefined

  async function visit(item: JsonObject): Promise<VisitResult> {
    const listedAt = asEpochMs(item.creation_date)
    const skip = { createdAt: listedAt }
    if (listedAt !== undefined && listedAt < sinceMs) return skip
    // Culqi itself said this one was denied, however the list shows it.
    if (denied.has(String(item.id)) && !isApprovedCharge(item)) return skip
    // Ownership first: other customers' charges never block this checkout.
    if (isForeign(item) || isDeniedCharge(item)) return skip

    let body = item
    if (!isComplete(item)) {
      const answer = await client.getCharge(String(item.id), { signal })
      const detail =
        answer.kind === "response" && answer.status === 200
          ? asObject(answer.body)
          : undefined
      if (!detail || asString(detail.id) !== item.id) {
        return { failed: "detail_unavailable" }
      }
      const listed = readMetadata(item)
      if (!listed && isForeign(detail)) return skip
      if (isDeniedCharge(detail)) return skip
      if (!listed && !readMetadata(detail) && isSomeoneElses(item, detail)) {
        return skip
      }
      body = detail
    }
    const charge = readCharge(body)
    const createdAt = listedAt ?? charge?.createdAt
    if (!isApprovedCharge(body) || !charge?.metadata || !createdAt) {
      return { failed: "unreadable_charge" }
    }
    // Foreign ones are gone, so listed metadata is ours. The list and the
    // detail may disagree: either one naming this checkout is enough.
    const ours = readMetadata(item) !== undefined || isOurs(charge.metadata)
    if (createdAt >= sinceMs && ours) {
      matches.push({ ...charge, createdAt })
    }
    return { createdAt }
  }

  const failure = await walkNewestFirst({
    sinceMs,
    visit,
    pageSize: CHARGE_PAGE_SIZE,
    // No filter: the customer may have changed the email since the charge.
    list: (after) =>
      client.listCharges({ limit: CHARGE_PAGE_SIZE, after }, { signal }),
  })
  if (failure) {
    return matches.length
      ? { kind: "unknown", reason: "incomplete_search" }
      : { kind: "failed", reason: failure }
  }

  const live: CulqiCharge[] = []
  for (const charge of matches) {
    const search = await findRefunds(client, {
      chargeId: charge.id,
      sinceMs: charge.createdAt,
      signal,
    })
    if (search.kind === "failed") {
      return { kind: "unknown", reason: "refunds_unreadable" }
    }
    const state = refundState(charge, search.refunds)
    if (state === "unconfirmed") {
      return { kind: "unknown", reason: "refund_unconfirmed" }
    }
    if (state === "not_refunded") live.push(charge)
  }

  const [charge, ...others] = live
  if (!charge) return { kind: "none" }
  if (others.length) return { kind: "unknown", reason: "several_charges" }
  const sameMoney =
    charge.amount === input.amountCents &&
    charge.currency === input.currency.toUpperCase()
  return sameMoney
    ? { kind: "adopt", charge }
    : { kind: "unknown", reason: "amount_mismatch" }
}
