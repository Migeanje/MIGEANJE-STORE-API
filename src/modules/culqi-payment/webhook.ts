/** M18: log only. The body is unsigned, so nothing in it is trusted. */
import type { Logger } from "@medusajs/framework/types"

const EVENT_ID = /^evt_[A-Za-z0-9_]{1,60}$/

const escapeControls = (value: string) =>
  value.replace(
    /[\p{Cc}\u2028\u2029]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )

export function logWebhook(logger: Pick<Logger, "info">, body: unknown) {
  const { id, type } = (body ?? {}) as { id?: unknown; type?: unknown }
  if (typeof id !== "string" || !EVENT_ID.test(id)) return
  const claimed = typeof type === "string" ? type.slice(0, 64) : "unknown"
  logger.info(
    `culqi_webhook (untrusted) id=${id} type=${escapeControls(claimed)}`,
  )
}
