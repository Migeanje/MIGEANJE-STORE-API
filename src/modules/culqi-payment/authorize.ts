/**
 * `authorizePayment` (ADR 0005 decisions 4, 7 and 8; designs D-c to D-e). The
 * one place a charge is posted. When in doubt it does not charge.
 */
import type { Logger } from "@medusajs/framework/types"
import {
  type CulqiCharge,
  type CulqiClient,
  classifyChargeAnswer,
  declineReason,
  findRefunds,
  isApprovedCharge,
  LOOKUP_WINDOW_MS,
  lookupCharge,
  readCharge,
  refundState,
} from "../../lib/culqi"
import { collectionCreatedAt } from "./collection-time"
import { logChargeFailure } from "./log"
import { digest, type OwnedData, ownedData } from "./session"

/** An empty lookup says nothing this soon after an unanswered charge. */
const UNTRUSTED_EMPTY_MS = 2 * 60_000
/** Culqi dates charges with its own clock. */
const CLOCK_MARGIN_MS = 5 * 60_000
const CHECK_BUDGET_MS = 15_000

const earliest = (...times: (number | undefined)[]) => {
  const known = times.filter((time) => time !== undefined)
  return known.length ? Math.min(...known) : undefined
}

export type AuthorizeDeps = {
  client: CulqiClient
  /**
   * When a charge with no known outcome was last sent, per payment collection.
   * It outlives a replaced session, which starts with clean data; not the
   * process.
   */
  unanswered: Map<string, number>
  logger: Pick<Logger, "warn">
  yapeEnabled: boolean
}

export type Authorization = {
  status: "captured" | "requires_more" | "error"
  data: Record<string, unknown>
}

type ClientData = {
  token_id?: unknown
  email?: unknown
  device_finger_print_id?: unknown
  authentication_3DS?: unknown
}

const SETTLED = {
  decline_reason: null,
  attempted_at: null,
  unknown_since: null,
  threeds_token_hash: null,
  threeds_stale_hash: null,
} satisfies OwnedData

const NOT_WAITING = {
  threeds_token_hash: null,
  threeds_stale_hash: null,
} satisfies OwnedData

export async function authorize(
  { client, logger, yapeEnabled, unanswered }: AuthorizeDeps,
  input: Record<string, unknown> | undefined,
  sessionId: string,
): Promise<Authorization> {
  const data = ownedData(input)
  const wasUnknown = data.charge_status === "unknown"

  const end = (
    status: Authorization["status"],
    patch: OwnedData,
  ): Authorization => ({ status, data: { ...data, ...patch } })

  const unknown = (patch: OwnedData = {}) =>
    end("error", {
      ...NOT_WAITING,
      ...patch,
      charge_status: "unknown",
      decline_reason: "pending",
    })

  // No charge request is sent. An unknown earlier attempt stays unknown.
  const refuse = () =>
    wasUnknown
      ? unknown()
      : end("error", {
          ...NOT_WAITING,
          charge_status: "failed",
          decline_reason: "try_again",
        })

  const captured = (chargeId: string) =>
    end("captured", {
      ...SETTLED,
      charge_status: "captured",
      charge_id: chargeId,
    })

  const { amount_cents: amountCents, currency_code: currency } = data
  const paymentCollectionId = data.payment_collection_id
  if (!amountCents || !currency || !paymentCollectionId || !sessionId) {
    return refuse()
  }

  const sameMoney = (charge: CulqiCharge) =>
    charge.amount === amountCents && charge.currency === currency.toUpperCase()

  // A charged session is only ever checked, never charged again.
  if (data.charge_id) {
    const intact = await chargeIsIntact(client, data.charge_id, sameMoney)
    return intact && !data.refunds?.length
      ? captured(data.charge_id)
      : unknown()
  }

  const sent = (input?.client ?? {}) as ClientData
  const { token_id: token, email } = sent
  const isSource =
    typeof token === "string" &&
    (token.startsWith("tkn_") || (yapeEnabled && token.startsWith("ype_")))
  if (!isSource || typeof email !== "string" || !email) return refuse()

  const since = data.unknown_since ?? undefined
  // Survives a replaced session and a process that died before saving.
  const collectionTime = collectionCreatedAt(paymentCollectionId, Date.now())
  const search = (unknownSince: number | undefined) => {
    const from = earliest(collectionTime, unknownSince)
    return lookupCharge(client, {
      email,
      sessionId,
      paymentCollectionId,
      amountCents,
      currency,
      now: new Date(),
      since: from === undefined ? undefined : new Date(from - CLOCK_MARGIN_MS),
      deniedChargeIds: data.denied_charge_ids ?? undefined,
    })
  }

  const found = await search(since)
  if (found.kind === "adopt") return captured(found.charge.id)
  if (found.kind === "failed") {
    logChargeFailure(logger, {
      session_id: sessionId,
      type: `lookup_${found.reason}`,
    })
    // The customer's authentication is still good: do not ask for it again.
    if (data.charge_status === "requires_3ds") {
      return end("requires_more", { decline_reason: "try_again" })
    }
    return refuse()
  }
  if (found.kind === "unknown") {
    logChargeFailure(logger, {
      session_id: sessionId,
      type: `lookup_${found.reason}`,
    })
    // Remember how far back its charge may be, or the window would lose it.
    return unknown({ unknown_since: since ?? Date.now() - LOOKUP_WINDOW_MS })
  }
  const attemptedAt = Math.max(
    (wasUnknown && data.attempted_at) || 0,
    unanswered.get(paymentCollectionId) ?? 0,
  )
  if (Date.now() - attemptedAt < UNTRUSTED_EMPTY_MS) {
    return unknown({
      attempted_at: attemptedAt,
      unknown_since: Math.min(since ?? attemptedAt, attemptedAt),
    })
  }

  // 3DS data survives later client updates: send it only for the waiting token.
  const authentication =
    data.charge_status === "requires_3ds" &&
    data.threeds_token_hash === digest(token) &&
    typeof sent.authentication_3DS === "object" &&
    sent.authentication_3DS !== null &&
    digest(sent.authentication_3DS) !== data.threeds_stale_hash
      ? sent.authentication_3DS
      : undefined

  const sentAt = Date.now()
  for (const [id, at] of unanswered) {
    if (sentAt - at >= UNTRUSTED_EMPTY_MS) unanswered.delete(id)
  }
  unanswered.set(paymentCollectionId, sentAt)
  const outcome = classifyChargeAnswer(
    await client.createCharge({
      amountCents,
      currency,
      email,
      sourceId: token,
      sessionId,
      paymentCollectionId,
      deviceFingerPrintId:
        typeof sent.device_finger_print_id === "string"
          ? sent.device_finger_print_id
          : undefined,
      authentication3DS: authentication,
    }),
  )
  if (outcome.kind !== "ambiguous") unanswered.delete(paymentCollectionId)
  const attempt = { attempted_at: sentAt, unknown_since: since ?? sentAt }

  switch (outcome.kind) {
    case "approved": {
      if (sameMoney(outcome.charge)) return captured(outcome.charge.id)
      logChargeFailure(logger, {
        session_id: sessionId,
        charge_id: outcome.charge.id,
        type: "amount_mismatch",
      })
      return unknown({ ...attempt, charge_id: outcome.charge.id })
    }
    case "review": {
      if (authentication) {
        logChargeFailure(logger, {
          session_id: sessionId,
          type: "authentication_failed",
        })
        return end("error", {
          ...NOT_WAITING,
          charge_status: "failed",
          decline_reason: "authentication_failed",
        })
      }
      return end("requires_more", {
        charge_status: "requires_3ds",
        decline_reason: null,
        threeds_token_hash: digest(token),
        threeds_stale_hash: digest(sent.authentication_3DS),
      })
    }
    case "declined": {
      const { chargeId, declineCode } = outcome
      logChargeFailure(logger, {
        session_id: sessionId,
        charge_id: chargeId,
        type: "card_error",
        decline_code: declineCode,
      })
      return end("error", {
        ...NOT_WAITING,
        charge_status: "declined",
        decline_reason: declineReason(declineCode),
        denied_charge_ids: chargeId
          ? [...(data.denied_charge_ids ?? []), chargeId]
          : data.denied_charge_ids,
      })
    }
    case "rejected": {
      logChargeFailure(logger, {
        session_id: sessionId,
        type: outcome.errorType ?? "rejected",
      })
      // A rejected retry (a spent token) says nothing about the earlier one.
      return refuse()
    }
    case "ambiguous": {
      logChargeFailure(logger, {
        session_id: sessionId,
        type: `ambiguous_${outcome.reason}`,
      })
      const second = await search(attempt.unknown_since)
      // Even an empty second lookup proves nothing: stay unknown.
      return second.kind === "adopt"
        ? captured(second.charge.id)
        : unknown(attempt)
    }
  }
}

/** Approved, for the same money and not refunded, as Culqi shows it now. */
async function chargeIsIntact(
  client: CulqiClient,
  chargeId: string,
  sameMoney: (charge: CulqiCharge) => boolean,
): Promise<boolean> {
  const signal = AbortSignal.timeout(CHECK_BUDGET_MS)
  const answer = await client.getCharge(chargeId, { signal })
  if (answer.kind !== "response" || answer.status !== 200) return false
  const charge = readCharge(answer.body)
  if (charge?.id !== chargeId || !isApprovedCharge(answer.body)) return false
  if (!sameMoney(charge)) return false
  const search = await findRefunds(client, {
    chargeId,
    sinceMs: charge.createdAt,
    signal,
  })
  return (
    search.kind === "found" &&
    refundState(charge, search.refunds) === "not_refunded"
  )
}
