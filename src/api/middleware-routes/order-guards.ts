import type {
  AuthenticatedMedusaRequest,
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import {
  authenticate,
  validateAndTransformBody,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { resolveClientKey } from "../../lib/client-ip"
import {
  release,
  reserve,
  type ThrottleRule,
  throttleKey,
  warnOncePerHour,
} from "../../lib/throttle"
import { alertStorefrontDefect } from "./owner-alerts"

/**
 * Order lookup guards (ADR 0002 decision 5, contract map).
 *
 * Ordering, verified in the installed 2.22.7 router: project middlewares for
 * `/store/orders/:id` run after core's own for the same matcher (its query
 * validation), before core's handler. `/store/order-tracking` has no core
 * route.
 */

/** The one answer for every lookup mismatch: never says which part failed. */
export const ORDER_NOT_FOUND_MESSAGE = "Order was not found"

/** F1's tracking throttle: 10 failures per 15 minutes (ADR 0002, decision 5). */
export const TRACKING_LIMIT = 10
export const TRACKING_WINDOW_SECONDS = 15 * 60

export const TrackOrderBody = z.object({
  number: z.string().max(64),
  email: z.string().max(320),
})
export type TrackOrderBodyType = z.infer<typeof TrackOrderBody>

/**
 * Only the signed-in owner reads `GET /store/orders/:id` (the guide "Restrict
 * order retrieval"). Core's route answers any caller who knows the order id.
 * Another customer's order, a guest order and an unknown id all answer the
 * same 404, so the route never confirms that an id exists.
 */
export const ensureOrderOwner = async (
  req: AuthenticatedMedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const {
      data: [order],
    } = await query.graph({
      entity: "order",
      fields: ["id", "customer_id"],
      filters: { id: req.params.id },
    })
    const actorId = req.auth_context?.actor_id
    if (!order || !actorId || order.customer_id !== actorId) {
      return next(
        new MedusaError(MedusaError.Types.NOT_FOUND, ORDER_NOT_FOUND_MESSAGE),
      )
    }
    return next()
  } catch (error) {
    return next(error)
  }
}

const sendTooManyRequests = (res: MedusaResponse) =>
  res.status(429).json({
    code: "throttled",
    type: "too_many_requests",
    message: "Too many attempts. Try again later.",
  })

/**
 * Per client IP and per email: reserves one slot on both counters before the
 * lookup, atomically, so a burst of parallel guesses cannot all read the same
 * count. A request that finds either counter at 10 answers 429 without running
 * the lookup and takes no slot, so a correct number and email is refused too.
 * The slot is given back unless the answer is the 404 of a failed lookup
 * (a 200, a 400 from validation or a 500 never count). Fails closed when
 * Redis cannot answer.
 *
 * A credentialed request without a forwarded IP skips the per-IP rule, never
 * keyed on the storefront server's address (contract map C5), and alerts.
 */
export const throttleOrderTracking = async (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  const client = resolveClientKey({
    headers: req.headers,
    remoteAddress: req.socket?.remoteAddress,
  })
  if (client.storefrontDefect) {
    warnOncePerHour(
      "order-tracking:storefront-defect",
      "Order tracking: a storefront request carried no usable client IP; counting per email only",
      req.scope.resolve(ContainerRegistrationKeys.LOGGER),
    )
    alertStorefrontDefect(req.scope)
  }

  const email = (req.body as { email?: unknown } | undefined)?.email
  const rules: ThrottleRule[] = []
  if (client.ip) {
    rules.push({
      key: throttleKey("order-tracking-ip", client.ip),
      limit: TRACKING_LIMIT,
      windowSeconds: TRACKING_WINDOW_SECONDS,
    })
  }
  if (typeof email === "string" && email.trim() !== "") {
    rules.push({
      key: throttleKey("order-tracking-email", email),
      limit: TRACKING_LIMIT,
      windowSeconds: TRACKING_WINDOW_SECONDS,
    })
  }

  try {
    if (rules.length > 0 && !(await reserve(rules)).reserved) {
      return sendTooManyRequests(res)
    }
  } catch {
    return sendTooManyRequests(res)
  }
  if (rules.length > 0) {
    res.once("finish", () => {
      if (res.statusCode === 404) {
        return
      }
      release(rules).catch(() =>
        req.scope
          .resolve(ContainerRegistrationKeys.LOGGER)
          .warn("Order tracking: a lookup slot was not released"),
      )
    })
  }
  return next()
}

export const orderGuardRoutes: MiddlewareRoute[] = [
  {
    method: ["GET"],
    matcher: "/store/orders/:id",
    middlewares: [
      authenticate("customer", ["session", "bearer"]),
      ensureOrderOwner,
    ],
  },
  {
    method: ["POST"],
    matcher: "/store/order-tracking",
    middlewares: [
      throttleOrderTracking,
      validateAndTransformBody(TrackOrderBody),
    ],
  },
]
