import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { alertOncePerHour } from "../../lib/admin-alert"
import { resolveClientKey } from "../../lib/client-ip"
import {
  reserve,
  ThrottleUnavailableError,
  throttleKey,
  warnOncePerHour,
} from "../../lib/throttle"
import { alertStorefrontDefect } from "./owner-alerts"

/** Guards of the complaints book routes (ADR 0006 decision 3, ADR 0009). */

export const FILING_LIMIT = 30
export const FILING_WINDOW_SECONDS = 60 * 60

const THROTTLED_MESSAGE =
  "Recibimos varias Hojas de Reclamación desde tu conexión en poco tiempo. Espera unos minutos y vuelve a intentarlo."

const OUTAGE_TEXT =
  "Migeanje Store: Redis no responde y las Hojas de Reclamación se están registrando sin límite por conexión. Revisa que Redis esté funcionando."

/** Sheets hold personal data: no answer of these routes is cached. */
export const noStore = (
  _req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  res.setHeader("Cache-Control", "no-store")
  return next()
}

/**
 * 30 filings per hour per client IP, every request counted. With Redis down it
 * fails OPEN: the book must stay open.
 */
export const throttleFiling = async (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  try {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    const client = resolveClientKey({
      headers: req.headers,
      remoteAddress: req.socket?.remoteAddress,
    })
    if (client.storefrontDefect) {
      warnOncePerHour(
        "complaint:storefront-defect",
        "Complaint filing: a storefront request carried no usable client IP; not throttled",
        logger,
      )
      alertStorefrontDefect(req.scope)
    }
    if (!client.ip) return next()

    try {
      const { reserved } = await reserve([
        {
          key: throttleKey("complaint-ip", client.ip),
          limit: FILING_LIMIT,
          windowSeconds: FILING_WINDOW_SECONDS,
        },
      ])
      if (!reserved) {
        return res.status(429).json({
          code: "throttled",
          type: "too_many_requests",
          message: THROTTLED_MESSAGE,
        })
      }
    } catch (error) {
      if (!(error instanceof ThrottleUnavailableError)) {
        throw error
      }
      logger.error(
        "Throttle store unavailable; complaint filing allowed without the limit (fail open)",
      )
      alertOncePerHour(req.scope, "complaint-throttle-outage", OUTAGE_TEXT)
    }
    return next()
  } catch (error) {
    return next(error)
  }
}

export const complaintGuardRoutes: MiddlewareRoute[] = [
  {
    method: ["POST"],
    matcher: "/store/complaints",
    middlewares: [noStore, throttleFiling],
  },
  {
    method: ["GET"],
    matcher: "/store/complaints/:number",
    middlewares: [noStore],
  },
]
