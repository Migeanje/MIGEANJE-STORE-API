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
 * - Yape has no variable: it stays off (ADR 0009, M23).
 */
export type CulqiEnv = {
  NODE_ENV?: string
  CULQI_SECRET_KEY?: string
  CULQI_LIVE_ENABLED?: string
  CULQI_API_URL?: string
  STOREFRONT_SERVER_SECRET?: string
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
  if (!secretKey) {
    if (env.NODE_ENV === "production") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "CULQI_SECRET_KEY is required in production (ADR 0005)",
      )
    }
    return { modules: [] }
  }

  const liveEnabled = env.CULQI_LIVE_ENABLED === "true"
  const baseUrl = env.CULQI_API_URL?.trim() || undefined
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
