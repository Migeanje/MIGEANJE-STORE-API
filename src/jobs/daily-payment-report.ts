import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { culqiClientOptions } from "../config/culqi"
import {
  isReportTime,
  REPORT_CRON,
  tickOf,
} from "../lib/payment-report/schedule"
import { paymentReportWorkflow } from "../workflows/payment-report/payment-report"

// The in-memory engine runs a tick twice when its timer fires early.
let lastTick: number | undefined

/** The payment report at 09:00 Lima (ADR 0009, M20); see `schedule.ts`. */
export default async function dailyPaymentReport(
  container: MedusaContainer,
  context?: { scheduledFor?: Date },
) {
  const scheduledFor = context?.scheduledFor ?? new Date()
  if (!isReportTime(scheduledFor) || tickOf(scheduledFor) === lastTick) return
  lastTick = tickOf(scheduledFor)
  if (!culqiClientOptions(process.env)) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .info("Daily payment report skipped: Culqi is not configured")
    return
  }
  await paymentReportWorkflow(container).run({ input: {} })
}

export const config = { name: "daily-payment-report", schedule: REPORT_CRON }
