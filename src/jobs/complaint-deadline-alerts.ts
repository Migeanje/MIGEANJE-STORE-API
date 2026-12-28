import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendAdminAlert } from "../lib/admin-alert"
import { writeDeadlineAlert } from "../lib/complaint-alerts/message"
import { isAlertTime } from "../lib/complaint-alerts/schedule"
import { limaDate } from "../lib/lima-date"
import { REPORT_CRON, tickOf } from "../lib/payment-report/schedule"
import { COMPLAINTS_MODULE } from "../modules/complaints"
import type ComplaintsModuleService from "../modules/complaints/service"

/** Ticks after 08:00 that try again when the message was not delivered. */
const MAX_RETRIES = 4

// The in-memory engine runs a tick twice when its timer fires early.
let lastTick: number | undefined
let retriesLeft = 0

/**
 * The sheets close to their legal deadline or past it, in one message at 08:00
 * Lima (ADR 0009, M31). A message that could not be sent is tried again every
 * 15 minutes until 09:00.
 */
export default async function complaintDeadlineAlerts(
  container: MedusaContainer,
  context?: { scheduledFor?: Date },
) {
  const scheduledFor = context?.scheduledFor ?? new Date()
  const tick = tickOf(scheduledFor)
  if (tick === lastTick) return
  if (isAlertTime(scheduledFor)) retriesLeft = MAX_RETRIES
  else if (retriesLeft > 0) retriesLeft--
  else return
  lastTick = tick

  try {
    const due = await container
      .resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
      .dueForAlerts(limaDate(scheduledFor))
    if (due.length) {
      await sendAdminAlert(container, { text: writeDeadlineAlert(due) })
    }
    retriesLeft = 0
  } catch {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(
        `complaint_alerts_not_sent: ${retriesLeft ? "trying again in 15 minutes" : "giving up until tomorrow"}`,
      )
  }
}

export const config = {
  name: "complaint-deadline-alerts",
  schedule: REPORT_CRON,
}
