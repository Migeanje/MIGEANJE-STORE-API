import type { MiddlewareRoute } from "@medusajs/framework/http"
import { authenticate } from "@medusajs/framework/http"

/**
 * Order views: the confirmation and the account order list.
 *
 * - `GET /store/order-confirmations/:order_id` is public; its credential is the
 *   `mg_order` cookie, checked in the route (cookie-parser fills `req.cookies`
 *   in Medusa's express loader).
 * - `GET /store/customers/me/orders` is already authenticated by core's
 *   `/store/customers/me*` entry. The explicit entry here keeps the route
 *   closed (401 for anonymous callers) even if that entry changes; running it
 *   twice is harmless.
 */
export const orderViewRoutes: MiddlewareRoute[] = [
  {
    method: ["GET"],
    matcher: "/store/customers/me/orders",
    middlewares: [authenticate("customer", ["session", "bearer"])],
  },
]
