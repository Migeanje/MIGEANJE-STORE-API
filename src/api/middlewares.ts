import { defineMiddlewares } from "@medusajs/framework/http"
import { applySessionLifetime } from "./session-lifetime"

export default defineMiddlewares({
  routes: [
    {
      method: ["POST"],
      matcher: "/auth/session",
      middlewares: [applySessionLifetime],
    },
  ],
})
