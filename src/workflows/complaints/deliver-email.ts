import type {
  Context,
  INotificationModuleService,
  MedusaContainer,
} from "@medusajs/framework/types"
import {
  MedusaContextType,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"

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

/**
 * Sends a complaints email through the Notification Module and throws unless
 * the notification ends as sent.
 *
 * In the installed 2.22.7 module a provider failure stores the notification as
 * `failure` and throws; a repeated idempotency key sends nothing (or re-sends a
 * failed one) and returns no row. So the outcome is read back by the key.
 *
 * It passes its own context: a workflow step would otherwise put the module's
 * events in the workflow's group, which the Redis event bus stages in Redis
 * before this call returns, so it would hang while Redis is down.
 */
export const deliverComplaintEmail = async (
  container: MedusaContainer,
  message: ComplaintEmailMessage,
): Promise<{ notification_id: string }> => {
  const notifications = container.resolve<INotificationModuleService>(
    Modules.NOTIFICATION,
  )
  const { to, template, subject, text, html, data } = message
  const { idempotency_key, resource_id } = message
  await notifications.createNotifications(
    {
      to,
      channel: "email",
      template,
      content: { subject, text, html },
      data,
      idempotency_key,
      resource_id,
      resource_type: "complaint",
      trigger_type: template,
    },
    { __type: MedusaContextType } as Context,
  )
  // `idempotency_key` filters in the module; its filter type leaves it out.
  const [stored] = await notifications.listNotifications({
    idempotency_key,
  } as object)
  if (stored?.status !== "success") {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "The complaints email was not sent",
    )
  }
  return { notification_id: stored.id }
}
