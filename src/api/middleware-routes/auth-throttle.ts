import type { MiddlewareRoute } from "@medusajs/framework/http"

/** Sign-in, registration and reset throttles (ADR 0004 point 8, ADR 0009 M4, M5, M7, M8). */
export const authThrottleRoutes: MiddlewareRoute[] = []
