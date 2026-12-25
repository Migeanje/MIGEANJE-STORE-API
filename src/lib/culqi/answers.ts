import { type CulqiCharge, isApprovedCharge, readCharge } from "./charge"
import { asObject, asString } from "./read"

/**
 * One HTTP exchange with Culqi. `body` is raw and may hold the email or the
 * token: never log it.
 */
export type CulqiAnswer =
  | { kind: "response"; status: number; body: unknown }
  | { kind: "no_answer"; reason: "timeout" | "network" | "unparseable" }

export type ChargeOutcome =
  | { kind: "approved"; charge: CulqiCharge }
  | { kind: "review" }
  | { kind: "declined"; declineCode?: string; chargeId?: string }
  | { kind: "rejected"; status: number; errorType?: string }
  /** The charge may exist. Never treat it as "no charge was made". */
  | {
      kind: "ambiguous"
      reason:
        | "server_error"
        | "unrecognized"
        | "timeout"
        | "network"
        | "unparseable"
    }

const ERROR_TYPES = new Set([
  "invalid_request_error",
  "authentication_error",
  "parameter_error",
  "card_error",
  "limit_api_error",
  "resource_error",
  "api_error",
])

export function errorObject(body: unknown) {
  const error = asObject(body)
  if (!error) return undefined
  const type = asString(error.type)
  const known = type !== undefined && ERROR_TYPES.has(type)
  if (error.object !== "error" && !known) return undefined
  // Only documented types are passed on, so no free text reaches a log.
  return { error, type: known ? type : undefined }
}

/** Classifies by body, never by 200 versus 201 (ADR 0005 decision 4). */
export function classifyChargeAnswer(answer: CulqiAnswer): ChargeOutcome {
  if (answer.kind === "no_answer") {
    return { kind: "ambiguous", reason: answer.reason }
  }
  const { status, body } = answer
  if (status >= 500) return { kind: "ambiguous", reason: "server_error" }

  if (status >= 200 && status < 300) {
    const charge = readCharge(body)
    if (charge && isApprovedCharge(body)) return { kind: "approved", charge }
    if (asObject(body)?.action_code === "REVIEW") return { kind: "review" }
  }

  const failure = status >= 400 ? errorObject(body) : undefined
  if (!failure) return { kind: "ambiguous", reason: "unrecognized" }
  if (failure.type !== "card_error") {
    return { kind: "rejected", status, errorType: failure.type }
  }
  return {
    kind: "declined",
    declineCode:
      asString(failure.error.decline_code) ??
      asString(failure.error.declined_code),
    chargeId: asString(failure.error.charge_id),
  }
}
