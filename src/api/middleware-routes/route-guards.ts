import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

/**
 * Global guard against route-spelling bypasses.
 *
 * Express compares a literal matcher such as `/auth/customer/emailpass` with
 * the raw, undecoded pathname, while a parameterised matcher such as core's
 * `/auth/:actor_type/:auth_provider` decodes the segment it captures. So
 * `/auth/%63ustomer/emailpass` skipped every project middleware registered on
 * the literal path (sign-in throttle, password length, reset cleanup) and was
 * still served by core's handler (proved by `route-bypass.spec.ts`; router
 * order in `@medusajs/framework/dist/http/routes-sorter.js`, matching in
 * express 4.22 `Layer.match`).
 *
 * Percent-encoding an unreserved character (letters, digits, `-._~`) never
 * changes what a URL means (RFC 3986 section 2.3) and no client has a reason
 * to send it, so a path that does is refused before any route runs. Reserved
 * characters (`%20`, `%2F`, ...) stay allowed. Registered without a method it
 * is a global middleware, the first bucket in the sorted order, so it runs
 * ahead of every project and core route middleware under its prefix.
 *
 * `/auth` gets a strict allow-list instead: core's `:actor_type` accepts any
 * decoded string, so `/auth/customer;x=y/...`, `%00`, double encoding, accents
 * and lookalike letters were all served by core while skipping our literal
 * matchers. Every route under `/auth` in `@medusajs/medusa` (actor type,
 * provider, `register`, `callback`, `update`, `reset-password`, `session`,
 * `token/refresh`, `verification/*`, `mfa/*`, ids) uses only letters, digits,
 * `-`, `_` and `/` in its path, so anything else is refused.
 */
const PERCENT_ESCAPE = /%([0-9a-f]{2})/gi
const UNRESERVED = /^[A-Za-z0-9\-._~]$/

export const hasEncodedUnreserved = (url: string): boolean => {
  const path = url.split(/[?#]/, 1)[0]
  for (const match of path.matchAll(PERCENT_ESCAPE)) {
    if (UNRESERVED.test(String.fromCharCode(Number.parseInt(match[1], 16)))) {
      return true
    }
  }
  return false
}

export const rejectEncodedUnreserved = (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  if (hasEncodedUnreserved(req.originalUrl ?? req.url)) {
    return next(
      new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "The request path must not percent-encode unreserved characters",
      ),
    )
  }
  return next()
}

const AUTH_ALLOWED_PATH = /^[A-Za-z0-9/_-]*$/

export const hasUnsafeAuthPath = (url: string): boolean =>
  !AUTH_ALLOWED_PATH.test(url.split(/[?#]/, 1)[0])

export const rejectUnsafeAuthPath = (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  if (hasUnsafeAuthPath(req.originalUrl ?? req.url)) {
    return next(
      new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "The /auth path may only contain letters, digits, '-', '_' and '/'",
      ),
    )
  }
  return next()
}

export const routeGuardRoutes: MiddlewareRoute[] = [
  { matcher: "/auth", middlewares: [rejectUnsafeAuthPath] },
  { matcher: "/store", middlewares: [rejectEncodedUnreserved] },
]
