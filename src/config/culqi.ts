import { MedusaError } from "@medusajs/framework/utils"
import { assertCulqiOptions } from "../modules/culqi-payment/options"
import { STOREFRONT_SECRET_ENV } from "./storefront"

/**
 * Card payments with Culqi (ADR 0005 decision 3).
 *
 * - `CULQI_SECRET_KEY` registers the provider `pp_culqi_culqi`. Without it,
 *   development and test run with no Culqi provider; production refuses to boot.
 * - `CULQI_LIVE_ENABLED=true` (exactly) is needed for an `sk_live_` key.
 * - `CULQI_API_URL` points at a simulated Culqi on this machine.
 * - A test process (`NODE_ENV=test` or Jest) uses Culqi only through it, as if
 *   there were no key otherwise: `loadEnv` also reads `.env`, and no test may
 *   reach the real API with the owner's key.
 * - Yape has no variable: it stays off (ADR 0009, M23).
 */
export type CulqiEnv = {
  NODE_ENV?: string
  CULQI_SECRET_KEY?: string
  CULQI_LIVE_ENABLED?: string
  CULQI_API_URL?: string
  STOREFRONT_SERVER_SECRET?: string
  /** Set by Jest in every worker. */
  JEST_WORKER_ID?: string
}

export type CulqiModuleConfig = {
  resolve: string
  options: {
    providers: {
      resolve: string
      id: string
      options: Record<string, unknown>
    }[]
  }
}

export const culqiSetup = (
  env: CulqiEnv,
  logError: (message: string) => void = console.error,
): { modules: CulqiModuleConfig[] } => {
  const secretKey = env.CULQI_SECRET_KEY?.trim()
  const baseUrl = env.CULQI_API_URL?.trim() || undefined
  const underTest = env.NODE_ENV === "test" || Boolean(env.JEST_WORKER_ID)
  if (!secretKey || (underTest && !baseUrl)) {
    if (env.NODE_ENV === "production") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "CULQI_SECRET_KEY is required in production (ADR 0005)",
      )
    }
    return { modules: [] }
  }

  const liveEnabled = env.CULQI_LIVE_ENABLED === "true"
  const options = {
    secretKey,
    liveEnabled,
    yapeEnabled: false,
    ...(baseUrl ? { baseUrl } : {}),
  }
  assertCulqiOptions(options, env.NODE_ENV)

  // The provider cannot see the middleware, so only the boot can warn.
  if (liveEnabled && !env.STOREFRONT_SERVER_SECRET?.trim()) {
    logError(
      `CULQI_LIVE_ENABLED is true without ${STOREFRONT_SECRET_ENV}: the per-IP payment cap cannot work`,
    )
  }

  return {
    modules: [
      {
        resolve: "@medusajs/medusa/payment",
        options: {
          providers: [
            { resolve: "./src/modules/culqi-payment", id: "culqi", options },
          ],
        },
      },
    ],
  }
}

/**
 * The validated key and address for code outside the provider (the daily
 * payment report). `undefined` when no Culqi provider is registered.
 */
export const culqiClientOptions = (
  env: CulqiEnv,
): { secretKey: string; baseUrl?: string } | undefined => {
  // The boot already logged the warnings.
  const provider = culqiSetup(env, () => {}).modules[0]?.options.providers[0]
  if (!provider) return undefined
  const { secretKey, baseUrl } = provider.options as {
    secretKey: string
    baseUrl?: string
  }
  return { secretKey, ...(baseUrl ? { baseUrl } : {}) }
}
