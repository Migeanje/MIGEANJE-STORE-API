/**
 * The report's reads at Culqi: bounded, read-only, and never silent about what
 * they could not see.
 */
import { isApprovedCharge, isDeniedCharge, readCharge } from "../culqi/charge"
import { COLLECTION_KEY, type CulqiClient, SESSION_KEY } from "../culqi/client"
import {
  CHARGE_PAGE_SIZE,
  PAGE_SIZE,
  type VisitResult,
  walkNewestFirst,
} from "../culqi/paging"
import { asEpochMs, asObject, asString, type JsonObject } from "../culqi/read"
import { readRefund } from "../culqi/refunds"
import {
  CHARGE_WINDOW_MS,
  HISTORY_MS,
  type Problem,
  type ProblemCode,
  type ReportCharge,
  type ReportRefund,
} from "./facts"

/** 2000 charges, or 1000 refunds: far above what this store can reach. */
const MAX_PAGES = 20
/** Single charge reads per report. */
const MAX_LOOKUPS = 200

/** `undefined` unless every fact the report needs is there. */
function toReportCharge(
  body: JsonObject,
  listedAt?: number,
): ReportCharge | undefined {
  const charge = readCharge(body)
  const createdAt = listedAt ?? charge?.createdAt
  if (!charge || createdAt === undefined) return undefined
  const { amount, currency, amountRefunded, metadata } = charge
  if (amount === undefined || !currency) return undefined
  return {
    id: charge.id,
    createdAt,
    amountCents: amount,
    currency,
    amountRefunded,
    sessionId: asString(metadata?.[SESSION_KEY]),
    collectionId: asString(metadata?.[COLLECTION_KEY]),
  }
}

/** One charge by id, when Culqi answers with that very charge. */
async function getCharge(client: CulqiClient, id: string) {
  const answer = await client.getCharge(id)
  const body =
    answer.kind === "response" && answer.status === 200
      ? asObject(answer.body)
      : undefined
  return body && asString(body.id) === id ? body : undefined
}

// Enough to decide without fetching the charge.
const isComplete = (item: JsonObject) => {
  const charge = readCharge(item)
  return (
    isApprovedCharge(item) &&
    charge?.metadata !== undefined &&
    charge.amount !== undefined &&
    charge.amountRefunded !== undefined
  )
}

/** Why a walk that did not finish leaves the report short. */
const walkProblem = (
  reason: string,
  list: "charges" | "refunds",
  readSome: boolean,
): Problem => {
  const kind =
    reason === "page_limit" ? "limit" : readSome ? "partial" : "unread"
  return { code: `${list}_${kind}` satisfies ProblemCode }
}

export async function readRecentCharges(client: CulqiClient, now: number) {
  const sinceMs = now - CHARGE_WINDOW_MS
  const charges: ReportCharge[] = []
  const problems: Problem[] = []
  const unmarked: ReportCharge[] = []
  let lookups = 0
  let readSome = false

  async function visit(item: JsonObject): Promise<VisitResult> {
    readSome = true
    const listedAt = asEpochMs(item.creation_date)
    const seen = { createdAt: listedAt }
    if (listedAt !== undefined && listedAt < sinceMs) return seen
    if (isDeniedCharge(item)) return seen
    const id = String(item.id)

    let body = item
    if (!isComplete(item)) {
      const detail =
        ++lookups > MAX_LOOKUPS ? undefined : await getCharge(client, id)
      if (!detail) {
        problems.push({ code: "charge_lookup_failed", id })
        return seen
      }
      if (isDeniedCharge(detail)) return seen
      // Either one may carry what the other leaves out.
      body = { ...item, ...detail, metadata: detail.metadata ?? item.metadata }
    }
    const charge = toReportCharge(body, listedAt)
    if (!charge || !isApprovedCharge(body)) {
      problems.push({ code: "charge_unreadable", id })
      return seen
    }
    if (charge.createdAt >= sinceMs) {
      if (charge.sessionId || charge.collectionId) charges.push(charge)
      else unmarked.push(charge)
    }
    return { createdAt: charge.createdAt }
  }

  const failure = await walkNewestFirst({
    sinceMs,
    visit,
    maxPages: MAX_PAGES,
    pageSize: CHARGE_PAGE_SIZE,
    list: (after) => client.listCharges({ limit: CHARGE_PAGE_SIZE, after }),
  })
  if (failure) problems.push(walkProblem(failure, "charges", readSome))
  return { charges, unmarked, problems }
}

export async function readRefunds(client: CulqiClient, now: number) {
  const sinceMs = now - HISTORY_MS
  const refunds: ReportRefund[] = []
  const problems: Problem[] = []
  let readSome = false

  const failure = await walkNewestFirst({
    sinceMs,
    maxPages: MAX_PAGES,
    list: (after) => client.listRefunds({ limit: PAGE_SIZE, after }),
    visit: async (item) => {
      readSome = true
      const createdAt = asEpochMs(item.creation_date)
      if (createdAt !== undefined && createdAt < sinceMs) return { createdAt }
      const refund = readRefund(item)
      if (!refund || createdAt === undefined) {
        problems.push({ code: "refund_unreadable", id: String(item.id) })
        return { createdAt }
      }
      const { id, chargeId, amount, status } = refund
      refunds.push({ id, chargeId, amountCents: amount, status, createdAt })
      return { createdAt }
    },
  })
  if (failure) problems.push(walkProblem(failure, "refunds", readSome))
  return { refunds, problems }
}

export async function readChargesById(client: CulqiClient, ids: string[]) {
  const charges: ReportCharge[] = []
  const problems: Problem[] = []
  for (const [index, id] of ids.entries()) {
    const body = index < MAX_LOOKUPS ? await getCharge(client, id) : undefined
    const charge = body && toReportCharge(body)
    if (charge) charges.push(charge)
    else problems.push({ code: "charge_lookup_failed", id })
  }
  return { charges, problems }
}

/**
 * The charges that payments of the store hold and the list did not show.
 * `absent` means Culqi answered that it has no such approved charge; a read
 * that got no such answer is a problem, never an accusation.
 */
export async function readPaidCharges(client: CulqiClient, ids: string[]) {
  const charges: ReportCharge[] = []
  const absent: string[] = []
  const problems: Problem[] = []
  for (const [index, id] of ids.entries()) {
    const answer = index < MAX_LOOKUPS ? await client.getCharge(id) : undefined
    const response = answer?.kind === "response" ? answer : undefined
    const body = asObject(response?.body)
    const found =
      response?.status === 200 &&
      body?.object === "charge" &&
      asString(body.id) === id
    if (found && isApprovedCharge(body)) {
      // Without its amount or date it still exists, which is what matters.
      const charge = toReportCharge(body)
      if (charge) charges.push(charge)
    } else if (
      found ||
      (response?.status === 404 && body?.type === "resource_error")
    ) {
      absent.push(id)
    } else {
      problems.push({ code: "charge_lookup_failed", id })
    }
  }
  return { charges, absent, problems }
}
