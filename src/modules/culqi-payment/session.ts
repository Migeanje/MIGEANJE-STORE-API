/**
 * The session and payment data the provider owns. The storefront can read all
 * of it: no secret, token, email, raw Culqi answer or decline code goes here.
 */
import { createHash } from "node:crypto"
import type { DeclineReason } from "../../lib/culqi"

export type ChargeStatus =
  | "none"
  | "requires_3ds"
  | "captured"
  | "declined"
  | "failed"
  | "unknown"

export type RecordedRefund = {
  id: string
  amount_cents: number
  status: string
}

export type OwnedData = {
  payment_collection_id?: string | null
  amount_cents?: number | null
  currency_code?: string | null
  charge_status?: ChargeStatus | null
  charge_id?: string | null
  decline_reason?: DeclineReason | "authentication_failed" | "pending" | null
  denied_charge_ids?: string[] | null
  refunds?: RecordedRefund[] | null
  /** Returned by a cancel and not yet claimed by a refund (D-f). */
  canceled_cents?: number | null
  /** When the last charge request with an unknown outcome was sent (D-e). */
  attempted_at?: number | null
  /** The earliest time a charge of this session may exist (D-e). */
  unknown_since?: number | null
  /** Digests only: which token is waiting for 3DS, and what not to resend. */
  threeds_token_hash?: string | null
  threeds_stale_hash?: string | null
}

const OWNED_KEYS = [
  "payment_collection_id",
  "amount_cents",
  "currency_code",
  "charge_status",
  "charge_id",
  "decline_reason",
  "denied_charge_ids",
  "refunds",
  "canceled_cents",
  "attempted_at",
  "unknown_since",
  "threeds_token_hash",
  "threeds_stale_hash",
] as const satisfies readonly (keyof OwnedData)[]

/** Every owned key set to `null`: Medusa's merge keeps an omitted one. */
export const RESET = Object.fromEntries(
  OWNED_KEYS.map((key) => [key, null]),
) as OwnedData

/** The provider's keys only, so `client` never reaches a payment record. */
export function ownedData(
  data: Record<string, unknown> | undefined,
): OwnedData {
  return Object.fromEntries(
    OWNED_KEYS.filter((key) => data?.[key] !== undefined).map((key) => [
      key,
      data?.[key],
    ]),
  ) as OwnedData
}

export const digest = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(value) ?? "")
    .digest("hex")
