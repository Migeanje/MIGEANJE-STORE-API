import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { resolveClientKey } from "../../lib/client-ip"
import {
  reserve,
  type ThrottleRule,
  ThrottleUnavailableError,
  throttleKey,
  warnOncePerHour,
} from "../../lib/throttle"
import {
  alertStorefrontDefect,
  cartCapAnswered,
  cartCapUnavailable,
} from "./owner-alerts"

/**
 * Guards around cart completion (ADR 0005 decision 4, ADR 0009 M13).
 *
 * Ordering, verified in the installed 2.22.7 router (`routes-sorter.js`):
 * core and project middlewares of one matcher sit in the same bucket in load
 * order, so these run after core's validators and before core's handler.
 * A percent-encoded spelling of either path is refused by `route-guards.ts`.
 */

export const CULQI_PROVIDER_ID = "pp_culqi_culqi"

export const CART_ATTEMPT_LIMIT = 10
export const IP_ATTEMPT_LIMIT = 30
export const ATTEMPT_WINDOW_SECONDS = 60 * 60

const CAP_MESSAGE =
  "Hiciste muchos intentos de pago. Vuelve a intentarlo en una hora."

/**
 * M13. Every completion takes a slot and none is given back, successful ones
 * included. `reserve` is all-or-nothing, so a concurrent burst cannot overrun
 * the cap and a refused attempt costs nothing.
 *
 * With Redis down this cap fails OPEN, unlike the other throttles (ADR 0005;
 * the owner decides again before live keys).
 */
export const capCartCompletion = async (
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
        "checkout:storefront-defect",
        "Cart completion: a storefront request carried no usable client IP; counting per cart only",
        logger,
      )
      alertStorefrontDefect(req.scope)
    }

    const rules: ThrottleRule[] = [
      {
        key: throttleKey("checkout-cart", req.params.id),
        limit: CART_ATTEMPT_LIMIT,
        windowSeconds: ATTEMPT_WINDOW_SECONDS,
      },
    ]
    if (client.ip) {
      rules.push({
        key: throttleKey("checkout-ip", client.ip),
        limit: IP_ATTEMPT_LIMIT,
        windowSeconds: ATTEMPT_WINDOW_SECONDS,
      })
    }

    try {
      const { reserved } = await reserve(rules)
      if (!reserved) {
        return res.status(429).json({
          code: "throttled",
          type: "too_many_requests",
          message: CAP_MESSAGE,
        })
      }
      // Only now: a refusal writes nothing, so it does not prove Redis can.
      cartCapAnswered()
    } catch (error) {
      if (!(error instanceof ThrottleUnavailableError)) {
        throw error
      }
      logger.error(
        "Throttle store unavailable; cart completion allowed without the attempt cap (fail open)",
      )
      cartCapUnavailable(req.scope)
    }
    return next()
  } catch (error) {
    return next(error)
  }
}

/**
 * D-a. A Culqi session is bound to the collection in the path: whatever `data`
 * the caller sent is dropped. Core's handler reads `req.body`, not
 * `req.validatedBody`; both are replaced so neither order nor a later reader
 * can bring the caller's `data` back.
 */
export const bindCulqiPaymentSession = (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  for (const body of [req.body, req.validatedBody]) {
    const session = body as
      | { provider_id?: unknown; data?: Record<string, unknown> }
      | undefined
    if (session?.provider_id === CULQI_PROVIDER_ID) {
      session.data = { payment_collection_id: req.params.id }
    }
  }
  return next()
}

export const checkoutGuardRoutes: MiddlewareRoute[] = [
  {
    method: ["POST"],
    matcher: "/store/carts/:id/complete",
    middlewares: [capCartCompletion],
  },
  {
    method: ["POST"],
    matcher: "/store/payment-collections/:id/payment-sessions",
    middlewares: [bindCulqiPaymentSession],
  },
]
