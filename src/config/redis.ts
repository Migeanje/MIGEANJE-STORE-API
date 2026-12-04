import { MedusaError } from "@medusajs/framework/utils"

/**
 * Redis for sessions and the event bus (ADR 0004 points 3–4,
 * ADR 0009 M1).
 *
 * - Customer sessions live 7 days from sign-in and admin (`user`) sessions 10
 *   hours (`src/api/session-lifetime.ts`); neither rolls (`rolling: false`).
 *   Medusa already sets the cookie `Secure` and `SameSite=Lax` in production.
 * - `REDIS_URL` is required in production. Development may run without it:
 *   sessions stay in memory and events use the local event bus.
 * - Tests keep the local event bus even with `REDIS_URL` set, because
 *   `TestEventUtils.waitSubscribersExecution` only works with it.
 */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const ADMIN_SESSION_TTL_MS = 10 * 60 * 60 * 1000

export type RedisEnv = {
  NODE_ENV?: string
  REDIS_URL?: string
}

export type RedisModuleConfig = {
  resolve: string
  options: Record<string, unknown>
}

export type RedisSetup = {
  redisUrl: string | undefined
  sessionOptions: { ttl: number; rolling: boolean }
  modules: RedisModuleConfig[]
}

export const redisSetup = (env: RedisEnv): RedisSetup => {
  const redisUrl = env.REDIS_URL?.trim() || undefined

  if (!redisUrl && env.NODE_ENV === "production") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "REDIS_URL is required in production (ADR 0004, point 4)",
    )
  }

  const modules: RedisModuleConfig[] =
    redisUrl && env.NODE_ENV !== "test"
      ? [
          {
            resolve: "@medusajs/medusa/event-bus-redis",
            options: {
              redisUrl,
              // A failed subscriber (for example a verification email) is
              // retried; subscribers that already succeeded are not re-run.
              // Retries back off exponentially (5 s, then 10 s) so a provider
              // outage is not hammered by immediate retries.
              jobOptions: {
                attempts: 3,
                backoff: { type: "exponential", delay: 5000 },
                removeOnComplete: { age: 3600 },
              },
            },
          },
        ]
      : []

  return {
    redisUrl,
    sessionOptions: { ttl: SESSION_TTL_MS, rolling: false },
    modules,
  }
}
