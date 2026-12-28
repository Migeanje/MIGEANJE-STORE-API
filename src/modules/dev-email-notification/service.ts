import type {
  Logger,
  ProviderSendNotificationDTO,
  ProviderSendNotificationResultsDTO,
} from "@medusajs/framework/types"
import {
  AbstractNotificationProviderService,
  MedusaError,
} from "@medusajs/framework/utils"

const LINK = /https?:\/\/\S+/g

/**
 * The `email` channel of a development server without Resend: it logs the
 * subject and the links, so an account can be confirmed or a password reset by
 * hand. Medusa's local provider logs only `data`, which never holds them.
 *
 * Those links carry one-time credentials, so it refuses to exist in production.
 * It logs neither the text nor `data`: both can hold personal details.
 */
class DevEmailNotificationService extends AbstractNotificationProviderService {
  static identifier = "notification-dev-email"

  protected readonly logger_: Logger

  constructor({ logger }: { logger: Logger }) {
    super()
    if (process.env.NODE_ENV === "production") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "The dev-email provider is for development only",
      )
    }
    this.logger_ = logger
  }

  async send({
    to,
    content,
  }: ProviderSendNotificationDTO): Promise<ProviderSendNotificationResultsDTO> {
    const links = content?.text?.match(LINK) ?? []
    this.logger_.info(
      [`Email to ${to}: ${content?.subject ?? "(no subject)"}`, ...links].join(
        "\n  ",
      ),
    )
    return {}
  }
}

export default DevEmailNotificationService
