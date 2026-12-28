import { MedusaError } from "@medusajs/framework/utils"
import { assertTelegramApiUrl } from "../modules/telegram-notification/options"

/**
 * Transactional email (ADR 0004 points 5 and 7, ADR 0009 M2 and M3).
 *
 * - `RESEND_API_KEY` and `RESEND_FROM` together register the Resend provider
 *   (`src/modules/resend-notification`) for the `email` channel.
 * - Without them, a development server logs each email's subject and links
 *   (`src/modules/dev-email-notification`), test and any other environment use
 *   `@medusajs/medusa/notification-local`, and production refuses to boot.
 * - Only one of the two is a configuration mistake in every environment.
 * - `STOREFRONT_URL` is the base of the links inside the emails. It is
 *   required in production and must use https there.
 *
 * Owner alerts, channel `admin-alert` (ADR 0009 M33, L51):
 *
 * - `TELEGRAM_BOT_TOKEN` and `TELEGRAM_PAYMENTS_CHAT_ID` together register the
 *   Telegram provider (`src/modules/telegram-notification`); only one of them is
 *   a configuration mistake.
 * - Without them, development and test log the alerts locally; production
 *   refuses to boot, because nobody would see a duplicate charge.
 * - `TELEGRAM_API_URL` points at a simulated Telegram: loopback only, never in
 *   production. A test process uses Telegram only through it, so no test can
 *   reach the real API even with the variables in `.env`.
 *
 * Replacing the notification module drops Medusa's default registration, so the
 * local `feed` provider is kept to preserve the default behavior.
 */
export type NotificationEnv = {
  NODE_ENV?: string
  RESEND_API_KEY?: string
  RESEND_FROM?: string
  STOREFRONT_URL?: string
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_PAYMENTS_CHAT_ID?: string
  TELEGRAM_API_URL?: string
  /** Set by Jest in every worker. */
  JEST_WORKER_ID?: string
}

export type NotificationModuleConfig = {
  resolve: string
  options: { providers: Record<string, unknown>[] }
}

export type NotificationSetup = {
  modules: NotificationModuleConfig[]
  storefrontUrl: string
}

/** The only Resend key a test process accepts: its specs replace `fetch`. */
const INVENTED_RESEND_KEY = "re_test_key_not_real"

/** Medusa loads `.env` in tests too, so real credentials are present there. */
const isTestProcess = (env: NotificationEnv) =>
  env.NODE_ENV === "test" || Boolean(env.JEST_WORKER_ID)

const DEFAULT_STOREFRONT_URL = "http://localhost:3000"

export const storefrontBaseUrl = (env: NotificationEnv): string => {
  const raw = env.STOREFRONT_URL?.trim()
  const production = env.NODE_ENV === "production"

  if (!raw) {
    if (production) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "STOREFRONT_URL is required in production (links in emails)",
      )
    }
    return DEFAULT_STOREFRONT_URL
  }

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    url = new URL("invalid:")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "STOREFRONT_URL must be an http(s) URL",
    )
  }
  if (production && url.protocol !== "https:") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "STOREFRONT_URL must use https in production",
    )
  }

  return raw.replace(/\/+$/, "")
}

/** The Telegram provider, or nothing when alerts are only logged. */
const telegramProvider = (
  env: NotificationEnv,
): Record<string, unknown> | undefined => {
  const token = env.TELEGRAM_BOT_TOKEN?.trim() || undefined
  const chatId = env.TELEGRAM_PAYMENTS_CHAT_ID?.trim() || undefined
  const apiUrl = env.TELEGRAM_API_URL?.trim() || undefined

  if (Boolean(token) !== Boolean(chatId)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "TELEGRAM_BOT_TOKEN and TELEGRAM_PAYMENTS_CHAT_ID must be set together",
    )
  }
  if (apiUrl) {
    assertTelegramApiUrl(apiUrl, env.NODE_ENV)
  }
  if (!token && env.NODE_ENV === "production") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "TELEGRAM_BOT_TOKEN and TELEGRAM_PAYMENTS_CHAT_ID are required in production (ADR 0009, M33)",
    )
  }

  if (!token || (isTestProcess(env) && !apiUrl)) {
    return undefined
  }
  return {
    resolve: "./src/modules/telegram-notification",
    id: "telegram",
    options: {
      channels: ["admin-alert"],
      bot_token: token,
      chat_id: chatId,
      ...(apiUrl ? { api_url: apiUrl } : {}),
    },
  }
}

export const notificationSetup = (env: NotificationEnv): NotificationSetup => {
  const apiKey = env.RESEND_API_KEY?.trim() || undefined
  const from = env.RESEND_FROM?.trim() || undefined
  const storefrontUrl = storefrontBaseUrl(env)

  if (Boolean(apiKey) !== Boolean(from)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "RESEND_API_KEY and RESEND_FROM must be set together",
    )
  }

  if (!apiKey && env.NODE_ENV === "production") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "RESEND_API_KEY and RESEND_FROM are required in production (ADR 0004, points 5 and 7)",
    )
  }

  const resendKey =
    isTestProcess(env) && apiKey !== INVENTED_RESEND_KEY ? undefined : apiKey
  // The links are credentials: only an explicit development server logs them.
  const devEmail =
    !resendKey && env.NODE_ENV === "development" && !isTestProcess(env)
  const telegram = telegramProvider(env)
  const localChannels = [
    "feed",
    ...(resendKey || devEmail ? [] : ["email"]),
    ...(telegram ? [] : ["admin-alert"]),
  ]
  const providers: Record<string, unknown>[] = [
    {
      resolve: "@medusajs/medusa/notification-local",
      id: "local",
      options: {
        name: "Local Notification Provider",
        channels: localChannels,
      },
    },
  ]
  if (resendKey) {
    providers.push({
      resolve: "./src/modules/resend-notification",
      id: "resend",
      options: { channels: ["email"], api_key: resendKey, from },
    })
  }
  if (devEmail) {
    providers.push({
      resolve: "./src/modules/dev-email-notification",
      id: "dev-email",
      options: { channels: ["email"] },
    })
  }
  if (telegram) {
    providers.push(telegram)
  }

  return {
    modules: [
      { resolve: "@medusajs/medusa/notification", options: { providers } },
    ],
    storefrontUrl,
  }
}
