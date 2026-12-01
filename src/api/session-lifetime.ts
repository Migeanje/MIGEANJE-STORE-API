import type {
  AuthenticatedMedusaRequest,
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ADMIN_SESSION_TTL_MS, SESSION_TTL_MS } from "../config/redis"

/**
 * Session lifetime per actor type (ADR 0004 point 3, review finding R1-001).
 *
 * Medusa builds one express-session with a single `ttl`, so every session
 * would last the customer lifetime. Only an authenticated `customer` keeps
 * it; any other or unknown actor (admin `user`, a missing auth context) gets
 * the shorter admin lifetime, so a failure never lengthens a session.
 */
export const sessionTtlMs = (actorType: string | undefined): number =>
  actorType === "customer" ? SESSION_TTL_MS : ADMIN_SESSION_TTL_MS

/**
 * Runs after core's `authenticate` on `POST /auth/session` (project
 * middlewares share the core matcher's bucket and are appended after it).
 * express-session writes the cookie when headers are sent and saves the
 * session at `res.end`, both after this handler, so changing
 * `cookie.maxAge` here moves the cookie and the Redis key TTL together.
 */
export const applySessionLifetime = (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  req.session.cookie.maxAge = sessionTtlMs(
    (req as Partial<AuthenticatedMedusaRequest>).auth_context?.actor_type,
  )
  next()
}
