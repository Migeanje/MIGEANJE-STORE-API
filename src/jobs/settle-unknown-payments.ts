import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { culqiClientOptions } from "../config/culqi"
import { settleUnknownPaymentsWorkflow } from "../workflows/settle-payment/settle-unknown-payments"

/**
 * Every 5 minutes, frees the carts whose payment stayed unknown with no charge
 * (ADR 0009). Runs that overlap, or a tick run twice, are harmless: each session
 * is read again under its cart lock.
 */
export default async function settleUnknownPayments(
  container: MedusaContainer,
) {
  if (!culqiClientOptions(process.env)) return
  try {
    await settleUnknownPaymentsWorkflow(container).run()
  } catch (error) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(`settle_unknown_payments_failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "settle-unknown-payments",
  schedule: "*/5 * * * *",
}
