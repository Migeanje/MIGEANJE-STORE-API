/** Shared with `src/config/notification.ts`. */
import { MedusaError } from "@medusajs/framework/utils"

export type TelegramOptions = {
  bot_token: string
  chat_id: string
  /** A simulated Telegram on this machine. Never in production. */
  api_url?: string
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

const isLocal = (address: string) => {
  try {
    const { protocol, hostname } = new URL(address)
    return /^https?:$/.test(protocol) && LOCAL_HOSTS.has(hostname)
  } catch {
    return false
  }
}

const refuse = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

/** The messages name variables and never echo a value. */
export function assertTelegramApiUrl(
  apiUrl: string,
  nodeEnv: string | undefined,
): void {
  if (!isLocal(apiUrl)) refuse("TELEGRAM_API_URL must be a localhost address")
  if (nodeEnv === "production") {
    refuse("TELEGRAM_API_URL is refused in production")
  }
}
