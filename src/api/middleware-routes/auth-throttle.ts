import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { resolveClientKey } from "../../lib/client-ip"
import { getRedisClient } from "../../lib/redis-client"
import { revokeCustomerSessions } from "../../lib/session-revocation"
import {
  clear,
  recordHit,
  release,
  reserve,
  type ThrottleRule,
  ThrottleUnavailableError,
  throttleKey,
  warnOncePerHour,
} from "../../lib/throttle"
import { alertStorefrontDefect } from "./owner-alerts"

/**
 * Sign-in, registration, reset and verification-request throttles
 * (ADR 0004 point 8, ADR 0009 M3, M4, M5, M7, M8). M6, the admin unlock, is
 * deferred.
 *
 * Ordering, verified in the installed 2.22.7 router (`routes-sorter.js`,
 * order global, wildcard, regex, static, params at every path level):
 * - The `/auth/customer/emailpass*` matchers are literal, so they sort as
 *   `static` and run before core's `/auth/:actor_type/:auth_provider*`
 *   params routes: every throttle sees the request before core's handler,
 *   and the reset-completion hook is installed before core's `validateToken`.
 * - `/auth/verification/request` is static in core too. One bucket keeps
 *   insertion order, so the project middlewares run after core's
 *   `authenticate` and body validation, and `auth_context` is set.
 */

const SIGN_IN_WINDOW_SECONDS = 15 * 60
const SIGN_IN_IP_EMAIL_LIMIT = 10
const SIGN_IN_EMAIL_LIMIT = 20
const SIGN_IN_IP_LIMIT = 50

const RESET_WINDOW_SECONDS = 60 * 60
const RESET_EMAIL_LIMIT = 3
const RESET_IP_LIMIT = 30

const REGISTRATION_WINDOW_SECONDS = 15 * 60
const REGISTRATION_IP_LIMIT = 10

const VERIFICATION_WINDOW_SECONDS = 15 * 60
const VERIFICATION_IP_LIMIT = 10

type Logger = { warn(message: string): void; error(message: string): void }

const loggerOf = (req: MedusaRequest): Logger =>
  req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger

const normalizeEmail = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null
  }
  const email = value.trim().toLowerCase()
  return email === "" ? null : email
}

/**
 * The key per-IP throttles use. A credentialed request without a forwarded IP
 * has none: its per-IP counters are skipped and the owner is alerted once an
 * hour (contract map C5).
 */
const clientIpOf = (req: MedusaRequest): string | null => {
  const client = resolveClientKey({
    headers: req.headers,
    remoteAddress: req.socket?.remoteAddress,
  })
  if (client.storefrontDefect) {
    warnOncePerHour(
      "storefront-defect",
      "The storefront server sent its credential without a valid X-Forwarded-For; per-IP throttles are skipped for these requests",
      loggerOf(req),
    )
    alertStorefrontDefect(req.scope)
  }
  return client.ip
}

const tooManyRequests = (res: MedusaResponse) =>
  res.status(429).json({
    type: "too_many_requests",
    message: "Too many requests. Try again later.",
  })

const warnUnavailable = (req: MedusaRequest, what: string) =>
  loggerOf(req).warn(`Throttle store unavailable; ${what}`)

/** Counts every attempt per IP and answers 429 over the limit or without Redis. */
const ipLimiter =
  (name: string, limit: number, windowSeconds: number, what: string) =>
  async (req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) => {
    try {
      const ip = clientIpOf(req)
      if (!ip) {
        return next()
      }
      const [hits] = await recordHit([
        { key: throttleKey(name, ip), limit, windowSeconds },
      ])
      return hits > limit ? tooManyRequests(res) : next()
    } catch (error) {
      if (error instanceof ThrottleUnavailableError) {
        warnUnavailable(req, `${what} refused (fail closed)`)
        return tooManyRequests(res)
      }
      return next(error)
    }
  }

// ---------------------------------------------------------------- sign-in

const signInRules = (email: string | null, ip: string | null) => {
  const rules: ThrottleRule[] = []
  if (email && ip) {
    rules.push({
      key: throttleKey("signin-ip-email", ip, email),
      limit: SIGN_IN_IP_EMAIL_LIMIT,
      windowSeconds: SIGN_IN_WINDOW_SECONDS,
    })
  }
  if (email) {
    rules.push({
      key: throttleKey("signin-email", email),
      limit: SIGN_IN_EMAIL_LIMIT,
      windowSeconds: SIGN_IN_WINDOW_SECONDS,
    })
  }
  if (ip) {
    rules.push({
      key: throttleKey("signin-ip", ip),
      limit: SIGN_IN_IP_LIMIT,
      windowSeconds: SIGN_IN_WINDOW_SECONDS,
    })
  }
  return rules
}

// Lists the IP+email counters of one email. Their keys hash the IP, so a
// completed reset could not find them without this index.
const signInIndexKey = (email: string) => throttleKey("signin-ip-index", email)

/** Lists the IP+email counter of one attempt in the email's index. */
export const indexSignInCounter = async (
  email: string | null,
  ip: string | null,
): Promise<void> => {
  if (!email || !ip) {
    return
  }
  const index = signInIndexKey(email)
  try {
    const redis = getRedisClient()
    await redis.sadd(index, throttleKey("signin-ip-email", ip, email))
    await redis.expire(index, SIGN_IN_WINDOW_SECONDS)
  } catch (error) {
    throw new ThrottleUnavailableError(error)
  }
}

/** Deletes every sign-in counter that includes `email`, whatever the IP. */
export const clearSignInCounters = async (email: string): Promise<void> => {
  const index = signInIndexKey(email)
  let members: string[]
  try {
    members = await getRedisClient().smembers(index)
  } catch (error) {
    throw new ThrottleUnavailableError(error)
  }
  await clear([throttleKey("signin-email", email), index, ...members])
}

/**
 * The answer core gives a wrong password: `MedusaError` UNAUTHORIZED with the
 * emailpass provider's message, or core's generic one when actor association
 * is required (`auth/[actor_type]/[auth_provider]/route.js`). Status 401 and
 * body `{ type: "unauthorized", message }` come from the same error handler.
 */
const wrongPasswordError = (req: MedusaRequest) => {
  const config = req.scope.resolve(ContainerRegistrationKeys.CONFIG_MODULE) as {
    projectConfig?: { http?: { requireActorAssociation?: unknown } }
  }
  const required = !!(
    config.projectConfig?.http?.requireActorAssociation as
      | Record<string, unknown>
      | undefined
  )?.emailpass
  return new MedusaError(
    MedusaError.Types.UNAUTHORIZED,
    required ? "Authentication failed" : "Invalid email or password",
  )
}

/**
 * M4. Reserves one slot on every counter before core runs, atomically, so a
 * burst of parallel guesses cannot all read the same count: at most the limit
 * of attempts per window reach core. A request that finds a counter full gets
 * the wrong-password answer without calling core (never revealing whether the
 * email exists) and takes no slot. Once core answers anything but 401 (for
 * example the 200 of `verification_required`) the slot is given back, so only
 * failures count. Redis down refuses the same way.
 */
export const signInThrottle = async (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  let rules: ThrottleRule[] = []
  let reserved = false
  try {
    const email = normalizeEmail((req.body as { email?: unknown })?.email)
    const ip = clientIpOf(req)
    rules = signInRules(email, ip)
    if (rules.length === 0) {
      return next()
    }
    reserved = (await reserve(rules)).reserved
    if (!reserved) {
      return next(wrongPasswordError(req))
    }
    await indexSignInCounter(email, ip)
    res.once("finish", () => {
      if (res.statusCode === 401) {
        return
      }
      release(rules).catch(() =>
        warnUnavailable(req, "a sign-in slot was not released"),
      )
    })
    return next()
  } catch (error) {
    if (reserved) {
      await release(rules).catch(() => undefined)
    }
    if (error instanceof ThrottleUnavailableError) {
      warnUnavailable(req, "sign-in refused (fail closed)")
      return next(wrongPasswordError(req))
    }
    return next(error)
  }
}

// ------------------------------------------------------------ reset request

/**
 * M5. Counts every request: 3 per hour per email and 30 per hour per IP.
 * Over the limit it answers what core answers (`res.sendStatus(201)`) without
 * calling core, so no email is sent. With Redis down it answers the same 201
 * without sending: ADR 0004 says a throttled answer looks like success, and a
 * different answer during an outage would only tell an attacker about it. The
 * cost is a delayed email for a real customer, who can ask again.
 */
export const resetRequestThrottle = async (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  try {
    const email = normalizeEmail(
      (req.body as { identifier?: unknown })?.identifier,
    )
    const ip = clientIpOf(req)
    const rules: ThrottleRule[] = []
    if (email) {
      rules.push({
        key: throttleKey("reset-email", email),
        limit: RESET_EMAIL_LIMIT,
        windowSeconds: RESET_WINDOW_SECONDS,
      })
    }
    if (ip) {
      rules.push({
        key: throttleKey("reset-ip", ip),
        limit: RESET_IP_LIMIT,
        windowSeconds: RESET_WINDOW_SECONDS,
      })
    }
    const hits = await recordHit(rules)
    const over = rules.some((rule, index) => hits[index] > rule.limit)
    return over ? res.sendStatus(201) : next()
  } catch (error) {
    if (error instanceof ThrottleUnavailableError) {
      warnUnavailable(
        req,
        "reset request answered without sending (fail closed)",
      )
      return res.sendStatus(201)
    }
    return next(error)
  }
}

// ----------------------------------------------- registration, verification

/** M7. 10 registrations per 15 minutes per IP, 429 over the limit. */
export const registrationThrottle = ipLimiter(
  "register-ip",
  REGISTRATION_IP_LIMIT,
  REGISTRATION_WINDOW_SECONDS,
  "registration",
)

/** The verification email is a mailbox-flooding vector: 10 per 15 minutes per IP. */
export const verificationRequestThrottle = ipLimiter(
  "verification-ip",
  VERIFICATION_IP_LIMIT,
  VERIFICATION_WINDOW_SECONDS,
  "verification request",
)

/**
 * Core's `POST /auth/verification/request` does not check that `entity_id`
 * belongs to the caller. Allows only `entity_type: "email"` for the email of
 * the caller's own emailpass identity (L7).
 */
export const verificationOwnerGuard = async (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  const refuse = () =>
    next(
      new MedusaError(
        MedusaError.Types.FORBIDDEN,
        "Verification can only be requested for your own email",
      ),
    )
  try {
    const body = (req.validatedBody ?? req.body) as {
      entity_type?: unknown
      entity_id?: unknown
    }
    const authIdentityId = (
      req as { auth_context?: { auth_identity_id?: string } }
    ).auth_context?.auth_identity_id
    const requested = normalizeEmail(body?.entity_id)
    if (body?.entity_type !== "email" || !authIdentityId || !requested) {
      return refuse()
    }
    const auth = req.scope.resolve(Modules.AUTH)
    const identities = await auth.listProviderIdentities(
      { auth_identity_id: authIdentityId, provider: "emailpass" },
      { select: ["entity_id"] },
    )
    const owns = identities.some(
      (identity) => normalizeEmail(identity.entity_id) === requested,
    )
    return owns ? next() : refuse()
  } catch (error) {
    return next(error)
  }
}

// ---------------------------------------------------------- reset completion

/**
 * M3, ADR 0004 point 8. After core's `update` succeeds, clears the email's
 * sign-in counters and revokes the customer's sessions, before the response
 * leaves, so a client that sees success can rely on both. Core's
 * `validateToken` sets `auth_context` after this middleware ran
 * (`actor_id` is the emailpass entity id, the email; `auth_identity_id` leads
 * to `app_metadata.customer_id`), so it is read when the response is sent.
 *
 * A failed cleanup is logged and the success still goes out: the password has
 * changed and the token is spent.
 */
export const completeResetCleanup = (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  const sendJson = res.json.bind(res)
  res.json = ((body?: unknown) => {
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return sendJson(body)
    }
    cleanUpAfterReset(req).then(() => sendJson(body))
    return res
  }) as typeof res.json
  next()
}

const cleanUpAfterReset = async (req: MedusaRequest): Promise<void> => {
  const logger = loggerOf(req)
  const authContext = (
    req as {
      auth_context?: { actor_id?: string; auth_identity_id?: string }
    }
  ).auth_context
  try {
    const email = normalizeEmail(authContext?.actor_id)
    if (email) {
      await clearSignInCounters(email)
    }
  } catch (error) {
    logger.error(`Reset: sign-in counters were not cleared: ${String(error)}`)
  }
  try {
    const auth = req.scope.resolve(Modules.AUTH)
    const identityId = authContext?.auth_identity_id
    const identity = identityId
      ? await auth.retrieveAuthIdentity(identityId)
      : undefined
    const customerId = identity?.app_metadata?.customer_id
    if (typeof customerId === "string") {
      const config = req.scope.resolve(
        ContainerRegistrationKeys.CONFIG_MODULE,
      ) as { projectConfig?: { redisPrefix?: string } }
      await revokeCustomerSessions(
        customerId,
        config.projectConfig?.redisPrefix ?? "",
      )
    }
  } catch (error) {
    logger.error(`Reset: sessions were not revoked: ${String(error)}`)
  }
}

export const authThrottleRoutes: MiddlewareRoute[] = [
  {
    method: ["POST"],
    matcher: "/auth/customer/emailpass",
    middlewares: [signInThrottle],
  },
  {
    method: ["POST"],
    matcher: "/auth/customer/emailpass/reset-password",
    middlewares: [resetRequestThrottle],
  },
  {
    method: ["POST"],
    matcher: "/auth/customer/emailpass/register",
    middlewares: [registrationThrottle],
  },
  {
    method: ["POST"],
    matcher: "/auth/customer/emailpass/update",
    middlewares: [completeResetCleanup],
  },
  {
    method: ["POST"],
    matcher: "/auth/verification/request",
    middlewares: [verificationRequestThrottle, verificationOwnerGuard],
  },
]
