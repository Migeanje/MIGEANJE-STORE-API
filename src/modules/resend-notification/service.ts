import type {
  Logger,
  ProviderSendNotificationDTO,
  ProviderSendNotificationResultsDTO,
} from "@medusajs/framework/types"
import {
  AbstractNotificationProviderService,
  MedusaError,
} from "@medusajs/framework/utils"

/**
 * Notification provider for the `email` channel, through Resend's send-email
 * endpoint (https://resend.com/docs/api-reference/emails/send-email). It uses
 * `fetch`, not the SDK.
 *
 * - The `Idempotency-Key` header comes from the notification id. The
 *   notification module reuses that id when it re-sends a failed notification
 *   with the same idempotency key, so Resend drops a duplicate for 24 hours.
 * - A non-2xx answer or a network failure throws, so the event bus retries.
 * - Nothing here logs the API key or an email body, and error messages carry
 *   only Resend's status and error name.
 */
export type ResendOptions = {
  api_key: string
  from: string
}

const ENDPOINT = "https://api.resend.com/emails"
const TIMEOUT_MS = 10_000
// Resend rejects requests without a User-Agent with a 403.
const USER_AGENT = "migeanje-store-api/1.0"

type SendInput = ProviderSendNotificationDTO & { id?: string }

class ResendNotificationService extends AbstractNotificationProviderService {
  static identifier = "notification-resend"

  protected readonly options_: ResendOptions
  protected readonly logger_: Logger

  constructor({ logger }: { logger: Logger }, options: ResendOptions) {
    super()
    this.options_ = options
    this.logger_ = logger
  }

  static validateOptions(options: Record<string, unknown>): void {
    for (const key of ["api_key", "from"]) {
      if (typeof options?.[key] !== "string" || !options[key]) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Resend notification provider: option "${key}" is required`,
        )
      }
    }
  }

  async send(
    notification: ProviderSendNotificationDTO,
  ): Promise<ProviderSendNotificationResultsDTO> {
    const { id, to, content } = notification as SendInput
    if (!content?.subject || (!content.html && !content.text)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Resend notification needs content with a subject and an html or text body",
      )
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options_.api_key}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    }
    if (id) {
      headers["Idempotency-Key"] = `notification/${id}`
    }

    let response: Response
    try {
      response = await fetch(ENDPOINT, {
        method: "POST",
        headers,
        body: JSON.stringify({
          from: notification.from?.trim() || this.options_.from,
          to: [to],
          subject: content.subject,
          html: content.html,
          text: content.text,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Resend request failed: ${(error as Error).name}`,
      )
    }

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        name?: string
      }
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Resend answered ${response.status}${body.name ? ` (${body.name})` : ""}`,
      )
    }

    const body = (await response.json().catch(() => ({}))) as { id?: string }
    return body.id ? { id: body.id } : {}
  }
}

export default ResendNotificationService
