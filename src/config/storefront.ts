import { MedusaError } from "@medusajs/framework/utils"

/**
 * The storefront server's credential (ADR 0004 point 8, contract map C5/D9).
 * Requests that carry it may name the customer's IP in `X-Forwarded-For`;
 * `src/lib/client-ip.ts` reads this same variable. Without it every customer
 * behind the storefront server shares one IP key, and the per-IP throttles
 * would lock everyone out together.
 */
export const STOREFRONT_SECRET_ENV = "STOREFRONT_SERVER_SECRET"
export const MIN_STOREFRONT_SECRET_LENGTH = 32

export type StorefrontEnv = {
  NODE_ENV?: string
  STOREFRONT_SERVER_SECRET?: string
}

export type StorefrontSetup = {
  secretConfigured: boolean
}

/**
 * Production refuses to boot unless the secret is set and at least 32
 * characters (whitespace does not count). Elsewhere a missing secret only
 * means no request is trusted to name a client IP, so each is keyed by its
 * socket address.
 */
export const storefrontSetup = (env: StorefrontEnv): StorefrontSetup => {
  const secret = env.STOREFRONT_SERVER_SECRET?.trim() ?? ""

  if (
    env.NODE_ENV === "production" &&
    secret.length < MIN_STOREFRONT_SECRET_LENGTH
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${STOREFRONT_SECRET_ENV} must be set to at least ${MIN_STOREFRONT_SECRET_LENGTH} characters in production (ADR 0004, point 8)`,
    )
  }
  return { secretConfigured: secret !== "" }
}
