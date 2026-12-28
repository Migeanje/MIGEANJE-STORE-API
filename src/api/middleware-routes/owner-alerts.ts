import type { MedusaContainer } from "@medusajs/framework/types"
import { alertOncePerHour } from "../../lib/admin-alert"
import { probeStore } from "../../lib/throttle"

/** The alerts that guards send to the owner as soon as they happen (L51). */

const STOREFRONT_DEFECT_TEXT =
  "🟡 Migeanje Store: la tienda envió solicitudes sin una IP de cliente válida, así que no se pueden limitar por IP. Revisa que el servidor de la tienda envíe X-Forwarded-For."

const CAP_OUTAGE_TEXT =
  "🔴 Migeanje Store: Redis no responde o no puede guardar datos desde hace más de 5 minutos y los intentos de pago pasan sin límite. Revisa que Redis esté funcionando y tenga memoria libre."

const CAP_OUTAGE_MS = 5 * 60 * 1000
const WATCH_EVERY_MS = 60 * 1000

/** P13: the storefront credential arrived without a usable client IP. */
export const alertStorefrontDefect = (container: MedusaContainer): void =>
  alertOncePerHour(container, "storefront-defect", STOREFRONT_DEFECT_TEXT)

// The watch over the current outage, per process.
let watch: NodeJS.Timeout | null = null

export const cartCapAnswered = (): void => {
  if (watch) {
    clearInterval(watch)
    watch = null
  }
}

/**
 * P37, ADR 0005 decision 4: completions pass uncounted for over 5 minutes. The
 * first failure starts a watch that writes to Redis every minute until it can:
 * with few customers, completions alone cannot tell one long outage from two
 * short failures.
 */
export const cartCapUnavailable = (container: MedusaContainer): void => {
  if (watch) {
    return
  }
  const since = Date.now()
  const started = setInterval(async () => {
    try {
      await probeStore()
      if (watch === started) {
        cartCapAnswered()
      }
    } catch {
      if (watch === started && Date.now() - since > CAP_OUTAGE_MS) {
        alertOncePerHour(container, "cart-cap-outage", CAP_OUTAGE_TEXT)
      }
    }
  }, WATCH_EVERY_MS)
  started.unref()
  watch = started
}
