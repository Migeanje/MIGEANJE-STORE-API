import type { Logger } from "@medusajs/framework/types"

export type ChargeFailure = {
  session_id: string
  charge_id?: string | null
  type: string
  decline_code?: string
}

// Culqi sends the code as free text: only a plain token is logged.
const CODE = /^[a-z0-9_]{1,64}$/

/** Which charge may still hold money that a refund or cancel left there. */
export function logRefundFailure(
  logger: Pick<Logger, "error">,
  failure: {
    operation: "refund" | "cancel"
    charge_id?: string | null
    amount_cents?: number
    reason: string
  },
): void {
  logger.error(`culqi_refund_failed ${JSON.stringify(failure)}`)
}

/** The one structured line for a charge that did not succeed (decision 9). */
export function logChargeFailure(
  logger: Pick<Logger, "warn">,
  { session_id, charge_id, type, decline_code }: ChargeFailure,
): void {
  logger.warn(
    `culqi_charge_failed ${JSON.stringify({
      session_id,
      charge_id: charge_id ?? null,
      type,
      decline_code:
        decline_code === undefined || CODE.test(decline_code)
          ? (decline_code ?? null)
          : "unreadable",
    })}`,
  )
}
