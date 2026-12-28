import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { sendAdminAlert } from "../lib/admin-alert"
import { writeFiledAlert } from "../lib/complaint-alerts/message"
import { limaDate } from "../lib/lima-date"
import { COMPLAINTS_MODULE } from "../modules/complaints"
import { businessDaysLeft } from "../modules/complaints/domain/deadline"
import type ComplaintsModuleService from "../modules/complaints/service"

/**
 * Alerts the owner of every new Hoja de Reclamación (ADR 0009, M31). A failed
 * alert throws, so the Redis event bus delivers the event again (3 attempts,
 * `src/config/redis.ts`). The local event bus only logs it.
 */
export default async function complaintFiledHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const { number, kind, response_due_date } = await container
    .resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
    .getForAdmin(data.id)

  await sendAdminAlert(container, {
    text: writeFiledAlert({
      number,
      kind,
      response_due_date,
      business_days_left: businessDaysLeft(
        limaDate(new Date()),
        response_due_date,
      ),
    }),
  })
}

export const config: SubscriberConfig = {
  event: "complaint.filed",
}
