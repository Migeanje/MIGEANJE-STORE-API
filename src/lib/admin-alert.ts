import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { allowAgainIn, oncePerHour } from "./throttle"

const RETRY_AFTER_MS = 5 * 60 * 1000

/**
 * The owner's alert channel (ADR 0009 M33, L51). `text` is plain text in
 * Spanish and must hold no personal data.
 *
 * Throws when the message is not delivered. It goes as `content` for the
 * Telegram provider and as `data` because the local provider logs only that.
 */
export const sendAdminAlert = async (
  container: MedusaContainer,
  { text }: { text: string },
): Promise<void> => {
  await container.resolve(Modules.NOTIFICATION).createNotifications({
    // The recipient is the provider's configured chat.
    to: "owner",
    channel: "admin-alert",
    template: "admin-alert",
    content: { text },
    data: { text },
  })
}

/**
 * Sends `text` at most once per hour per `cause` and per process, without
 * making the caller wait or fail. A failed delivery is logged, and the cause may
 * alert again 5 minutes later.
 */
export const alertOncePerHour = (
  container: MedusaContainer,
  cause: string,
  text: string,
): void => {
  const key = `owner-alert:${cause}`
  if (!oncePerHour(key)) {
    return
  }
  sendAdminAlert(container, { text }).catch((error: unknown) => {
    allowAgainIn(key, RETRY_AFTER_MS)
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(
        `Owner alert was not delivered (${cause}): ${(error as Error).message}`,
      )
  })
}
