import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { culqiClientOptions } from "../config/culqi"
import {
  isReportTime,
  REPORT_CRON,
  tickOf,
} from "../lib/payment-report/schedule"
import { paymentReportWorkflow } from "../workflows/payment-report/payment-report"

/** Ticks after 09:00 that try again when the message was not delivered. */
const MAX_RETRIES = 4

// The in-memory engine runs a tick twice when its timer fires early.
let lastTick: number | undefined
let retriesLeft = 0

/**
 * The payment report at 09:00 Lima (ADR 0009, M20); see `schedule.ts`. A report
 * that could not be sent is tried again every 15 minutes until 10:00.
 */
export default async function dailyPaymentReport(
  container: MedusaContainer,
  context?: { scheduledFor?: Date },
) {
  const scheduledFor = context?.scheduledFor ?? new Date()
  const tick = tickOf(scheduledFor)
  if (tick === lastTick) return
  if (isReportTime(scheduledFor)) retriesLeft = MAX_RETRIES
  else if (retriesLeft > 0) retriesLeft--
  else return
  lastTick = tick

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  if (!culqiClientOptions(process.env)) {
    retriesLeft = 0
    logger.info("Daily payment report skipped: Culqi is not configured")
    return
  }
  try {
    await paymentReportWorkflow(container).run({ input: {} })
    retriesLeft = 0
  } catch {
    // `runPaymentReport` logged why.
    logger.error(
      `payment_report_not_sent: ${retriesLeft ? "trying again in 15 minutes" : "giving up until tomorrow"}`,
    )
  }
}

export const config = { name: "daily-payment-report", schedule: REPORT_CRON }
