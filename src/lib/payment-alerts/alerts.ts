import type { Logger, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendAdminAlert } from "../admin-alert"

const sent = new Set<string>()

/**
 * Sends `text` once per `key` and per process. A failed delivery is logged, and
 * the next call with the key tries again. Never throws.
 */
export const alertOncePerSession = async (
  container: MedusaContainer,
  key: string,
  text: string,
): Promise<void> => {
  if (sent.has(key)) return
  sent.add(key)
  try {
    await sendAdminAlert(container, { text })
  } catch (error) {
    sent.delete(key)
    container
      .resolve<Logger>(ContainerRegistrationKeys.LOGGER)
      .error(
        `Owner alert was not delivered (${key}): ${(error as Error).message}`,
      )
  }
}
