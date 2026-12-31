import type { MedusaContainer } from "@medusajs/framework/types"
import { sendCustomerEmail } from "../../lib/customer-email"

export type ComplaintEmailMessage = {
  to: string
  template: "complaint-copy" | "complaint-answer"
  subject: string
  text: string
  html: string
  /** Stored on the notification: the proof of what was sent (ADR 0006). */
  data: Record<string, unknown>
  idempotency_key: string
  resource_id: string
}

/** Sends a complaints email and throws unless it ends as sent. */
export const deliverComplaintEmail = (
  container: MedusaContainer,
  message: ComplaintEmailMessage,
): Promise<{ notification_id: string }> =>
  sendCustomerEmail(
    container,
    { ...message, resource_type: "complaint" },
    "The complaints email was not sent",
  )
