import type { MedusaContainer } from "@medusajs/framework/types"
import { alertOncePerHour } from "../../lib/admin-alert"

/** The alerts that guards send to the owner as soon as they happen (L51). */

const STOREFRONT_DEFECT_TEXT =
  "🟡 Migeanje Store: la tienda envió solicitudes sin una IP de cliente válida, así que no se pueden limitar por IP. Revisa que el servidor de la tienda envíe X-Forwarded-For."

const CAP_OUTAGE_TEXT =
  "🔴 Migeanje Store: Redis no responde desde hace más de 5 minutos y los intentos de pago pasan sin límite. Revisa que Redis esté funcionando."

const CAP_OUTAGE_MS = 5 * 60 * 1000

/** P13: the storefront credential arrived without a usable client IP. */
export const alertStorefrontDefect = (container: MedusaContainer): void =>
  alertOncePerHour(container, "storefront-defect", STOREFRONT_DEFECT_TEXT)

// The first failure of the current outage, per process.
let capUnavailableSince: number | null = null

export const cartCapAnswered = (): void => {
  capUnavailableSince = null
}

/** P37, ADR 0005 decision 4: completions pass uncounted for over 5 minutes. */
export const cartCapUnavailable = (container: MedusaContainer): void => {
  const now = Date.now()
  capUnavailableSince ??= now
  if (now - capUnavailableSince > CAP_OUTAGE_MS) {
    alertOncePerHour(container, "cart-cap-outage", CAP_OUTAGE_TEXT)
  }
}
