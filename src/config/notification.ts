import { MedusaError } from "@medusajs/framework/utils"

/**
 * Transactional email (ADR 0004 points 5 and 7, ADR 0009 M2 and M3).
 *
 * - `RESEND_API_KEY` and `RESEND_FROM` together register the Resend provider
 *   (`src/modules/resend-notification`) for the `email` channel.
 * - Without them, development and test log emails through
 *   `@medusajs/medusa/notification-local`; production refuses to boot.
 * - Only one of the two is a configuration mistake in every environment.
 * - `STOREFRONT_URL` is the base of the links inside the emails. It is
 *   required in production and must use https there.
 *
 * Replacing the notification module drops Medusa's default registration, so the
 * local `feed` provider is kept to preserve the default behavior.
 */
export type NotificationEnv = {
  NODE_ENV?: string
  RESEND_API_KEY?: string
  RESEND_FROM?: string
  STOREFRONT_URL?: string
}

export type NotificationModuleConfig = {
  resolve: string
  options: { providers: Record<string, unknown>[] }
}

export type NotificationSetup = {
  modules: NotificationModuleConfig[]
  storefrontUrl: string
}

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

  const localName = "Local Notification Provider"
  const providers: Record<string, unknown>[] = apiKey
    ? [
        {
          resolve: "@medusajs/medusa/notification-local",
          id: "local",
          options: { name: localName, channels: ["feed"] },
        },
        {
          resolve: "./src/modules/resend-notification",
          id: "resend",
          options: { channels: ["email"], api_key: apiKey, from },
        },
      ]
    : [
        {
          resolve: "@medusajs/medusa/notification-local",
          id: "local",
          options: { name: localName, channels: ["feed", "email"] },
        },
      ]

  return {
    modules: [
      { resolve: "@medusajs/medusa/notification", options: { providers } },
    ],
    storefrontUrl,
  }
}
