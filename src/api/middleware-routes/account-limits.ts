import type {
  AuthenticatedMedusaRequest,
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"

/**
 * Account limits (ADR 0004 point 9, ADR 0009 M9). The 100-favorites limit
 * belongs to the favorites route (T3), not here.
 *
 * Ordering, verified in the installed 2.22.7 router (`routes-sorter.js`,
 * order global, wildcard, regex, static, params at every path level):
 * - `/auth/customer/emailpass/{register,update}` are static and run before
 *   core's `/auth/:actor_type/:auth_provider/...` params routes, so the
 *   password check runs before core's `validateToken` burns the single-use
 *   reset token.
 * - These literal matchers see the raw pathname, while core captures
 *   `:actor_type` / `:auth_provider` decoded. `route-guards.ts` (global, first
 *   bucket) refuses a percent-encoded unreserved character, so no spelling
 *   reaches core without passing the matchers here.
 * - Core's `authenticate` for `/store/customers/me*` is a regex segment under
 *   `/store/customers`, which sorts before our static `me/addresses`, so
 *   `auth_context` is already authenticated when `limitAddresses` runs.
 */

export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 128
export const MAX_ADDRESSES = 10

/**
 * Length 8 to 128 counted in characters (code points), as the storefront's
 * password policy does (`[...password].length`), not UTF-16 units: an emoji
 * is one character for the customer and two units for `String.length`, so
 * counting units would accept or reject differently from the form.
 */
export const validatePasswordLength = (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  const password = (req.body as { password?: unknown } | undefined)?.password
  if (typeof password !== "string") {
    return next(
      new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Password must be a string",
      ),
    )
  }
  const length = [...password].length
  if (length < MIN_PASSWORD_LENGTH || length > MAX_PASSWORD_LENGTH) {
    return next(
      new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
      ),
    )
  }
  return next()
}

/**
 * At most 10 addresses per customer. Counted with Query on the authenticated
 * customer; an unauthenticated request never reaches here because core's
 * `authenticate` runs first and answers 401.
 */
export const limitAddresses = async (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  const customerId = (req as AuthenticatedMedusaRequest).auth_context?.actor_id
  if (!customerId) {
    return next()
  }
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "customer",
      fields: ["addresses.id"],
      filters: { id: customerId },
    })
    if ((data[0]?.addresses?.length ?? 0) >= MAX_ADDRESSES) {
      return next(
        new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `A customer can have at most ${MAX_ADDRESSES} addresses`,
        ),
      )
    }
    return next()
  } catch (error) {
    return next(error)
  }
}

export const accountLimitRoutes: MiddlewareRoute[] = [
  {
    method: ["POST"],
    matcher: "/auth/customer/emailpass/register",
    middlewares: [validatePasswordLength],
  },
  {
    method: ["POST"],
    matcher: "/auth/customer/emailpass/update",
    middlewares: [validatePasswordLength],
  },
  {
    method: ["POST"],
    matcher: "/store/customers/me/addresses",
    middlewares: [limitAddresses],
  },
]
