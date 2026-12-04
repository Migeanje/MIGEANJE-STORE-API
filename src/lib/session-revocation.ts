import { getRedisClient } from "./redis-client"

const SCAN_COUNT = 200

// Escapes the characters Redis treats as glob syntax in a MATCH pattern.
const escapeGlob = (value: string) => value.replace(/[\\*?[\]]/g, "\\$&")

const actorOf = (raw: string | null): string | undefined => {
  if (!raw) {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw) as {
      auth_context?: { actor_id?: unknown }
    }
    const actorId = parsed?.auth_context?.actor_id
    return typeof actorId === "string" ? actorId : undefined
  } catch {
    return undefined
  }
}

/**
 * Deletes every stored session whose `auth_context.actor_id` is `customerId`
 * (ADR 0004 point 8: a completed reset ends the customer's other sessions).
 * Medusa stores sessions under `<redisPrefix>sess:<id>` as JSON
 * (`framework/dist/http/express-loader.js`, `auth/session/route.js`), so the
 * match needs `projectConfig.redisPrefix` when one is set. It iterates with
 * `SCAN`, never `KEYS`, and returns how many sessions it deleted. Redis
 * errors propagate: the caller decides what a failed revocation means.
 */
export const revokeCustomerSessions = async (
  customerId: string,
  redisPrefix = "",
): Promise<number> => {
  if (!customerId) {
    return 0
  }
  const redis = getRedisClient()
  const pattern = `${escapeGlob(redisPrefix)}sess:*`
  let cursor = "0"
  let deleted = 0
  do {
    const [next, keys] = await redis.scan(
      cursor,
      "MATCH",
      pattern,
      "COUNT",
      SCAN_COUNT,
    )
    cursor = next
    if (keys.length > 0) {
      const sessions = await redis.mget(...keys)
      const matches = keys.filter(
        (_key, index) => actorOf(sessions[index]) === customerId,
      )
      if (matches.length > 0) {
        deleted += await redis.del(...matches)
      }
    }
  } while (cursor !== "0")
  return deleted
}
