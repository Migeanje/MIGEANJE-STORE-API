import { defineMiddlewares } from "@medusajs/framework/http"
import { accountLimitRoutes } from "./middleware-routes/account-limits"
import { authThrottleRoutes } from "./middleware-routes/auth-throttle"
import { checkoutGuardRoutes } from "./middleware-routes/checkout-guards"
import { complaintGuardRoutes } from "./middleware-routes/complaint-guards"
import { orderGuardRoutes } from "./middleware-routes/order-guards"
import { orderViewRoutes } from "./middleware-routes/order-views"
import { routeGuardRoutes } from "./middleware-routes/route-guards"
import { applySessionLifetime } from "./session-lifetime"

// Each concern owns its file under ./middleware-routes. Order matters within
// a matcher: throttles run before account limits on the same route.
export default defineMiddlewares({
  routes: [
    // Global (no method): refuses spellings that dodge the literal matchers below.
    ...routeGuardRoutes,
    {
      method: ["POST"],
      matcher: "/auth/session",
      middlewares: [applySessionLifetime],
    },
    ...authThrottleRoutes,
    ...accountLimitRoutes,
    ...orderGuardRoutes,
    ...orderViewRoutes,
    ...checkoutGuardRoutes,
    ...complaintGuardRoutes,
  ],
})
