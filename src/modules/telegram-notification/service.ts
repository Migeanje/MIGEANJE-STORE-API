import type {
  ProviderSendNotificationDTO,
  ProviderSendNotificationResultsDTO,
} from "@medusajs/framework/types"
import {
  AbstractNotificationProviderService,
  MedusaError,
} from "@medusajs/framework/utils"
import { assertTelegramApiUrl, type TelegramOptions } from "./options"

/**
 * Notification provider for the `admin-alert` channel, through the Bot API's
 * `sendMessage` (https://core.telegram.org/bots/api#sendmessage), as plain text.
 *
 * - A message over 4096 characters is split at line breaks and sent in order.
 * - Success is HTTP 200 with `ok: true`. Anything else throws.
 * - Only a 429 with a short `retry_after` is retried, once: Telegram refused it,
 *   so it was not posted. A timeout or network failure is ambiguous and a retry
 *   could post twice.
 * - The token is part of the URL, so no error carries the URL, a `fetch` error
 *   message or its cause.
 */
const API_URL = "https://api.telegram.org"
const MAX_TEXT_LENGTH = 4096
const REQUEST_TIMEOUT_MS = 10_000
const TOTAL_TIMEOUT_MS = 30_000
const MAX_RETRY_AFTER_SECONDS = 5

type TelegramAnswer = {
  ok?: boolean
  description?: string
  parameters?: { retry_after?: number }
}

const failed = (message: string) =>
  new MedusaError(MedusaError.Types.UNEXPECTED_STATE, message)

/** Parts of at most 4096 UTF-16 units; a longer single line is cut. */
const splitText = (text: string): string[] => {
  const parts: string[] = []
  let part: string | undefined
  for (let line of text.split("\n")) {
    if (
      part !== undefined &&
      part.length + 1 + line.length <= MAX_TEXT_LENGTH
    ) {
      part += `\n${line}`
      continue
    }
    if (part !== undefined) {
      parts.push(part)
    }
    while (line.length > MAX_TEXT_LENGTH) {
      // Never between the two halves of a surrogate pair.
      const last = line.charCodeAt(MAX_TEXT_LENGTH - 1)
      const cut =
        last >= 0xd800 && last <= 0xdbff ? MAX_TEXT_LENGTH - 1 : MAX_TEXT_LENGTH
      parts.push(line.slice(0, cut))
      line = line.slice(cut)
    }
    part = line
  }
  parts.push(part ?? "")
  return parts.filter((candidate) => candidate.trim() !== "")
}

class TelegramNotificationService extends AbstractNotificationProviderService {
  static identifier = "notification-telegram"

  protected readonly options_: TelegramOptions

  constructor(_: unknown, options: TelegramOptions) {
    super()
    this.options_ = options
  }

  static validateOptions(options: Record<string, unknown>): void {
    for (const key of ["bot_token", "chat_id"]) {
      if (typeof options?.[key] !== "string" || !options[key]) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Telegram notification provider: option "${key}" is required`,
        )
      }
    }
    if (options.api_url !== undefined) {
      assertTelegramApiUrl(String(options.api_url), process.env.NODE_ENV)
    }
  }

  async send(
    notification: ProviderSendNotificationDTO,
  ): Promise<ProviderSendNotificationResultsDTO> {
    const parts = splitText(notification.content?.text ?? "")
    if (parts.length === 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Telegram notification needs content with a text",
      )
    }

    const deadline = Date.now() + TOTAL_TIMEOUT_MS
    let retried = false
    for (const [index, text] of parts.entries()) {
      const where = `(part ${index + 1} of ${parts.length})`
      for (;;) {
        const { status, body } = await this.post(text, deadline, where)
        if (status === 200 && body.ok === true) {
          break
        }
        const wait = body.parameters?.retry_after
        if (
          status === 429 &&
          !retried &&
          typeof wait === "number" &&
          wait <= MAX_RETRY_AFTER_SECONDS &&
          Date.now() + wait * 1000 < deadline
        ) {
          retried = true
          await new Promise((done) => setTimeout(done, wait * 1000))
          continue
        }
        throw failed(
          `Telegram answered ${status} ${where}${this.describe(body)}`,
        )
      }
    }
    return {}
  }

  private async post(
    text: string,
    deadline: number,
    where: string,
  ): Promise<{ status: number; body: TelegramAnswer }> {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw failed(`Telegram request ran out of time ${where}`)
    }
    const { api_url = API_URL, bot_token, chat_id } = this.options_
    try {
      const response = await fetch(
        `${api_url.replace(/\/+$/, "")}/bot${bot_token}/sendMessage`,
        {
          method: "POST",
          // A redirect would carry the token somewhere else.
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id, text }),
          signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)),
        },
      )
      const body = (await response.json().catch(() => null)) as TelegramAnswer
      return { status: response.status, body: body ?? {} }
    } catch (error) {
      // Only the name: the message and the cause can hold the URL.
      throw failed(`Telegram request failed ${where}: ${(error as Error).name}`)
    }
  }

  /** Telegram's own words, unless they could carry the token or a URL. */
  private describe({ description }: TelegramAnswer): string {
    return typeof description === "string" &&
      !description.includes(this.options_.bot_token) &&
      !description.includes("://")
      ? `: ${description}`
      : ""
  }
}

export default TelegramNotificationService
