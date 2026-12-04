import Redis from "ioredis"

/**
 * Clears the auth and tracking throttle counters before every HTTP test.
 *
 * Every spec talks to Medusa from 127.0.0.1, so per-IP limits (for example
 * 10 registrations per 15 minutes) would otherwise carry over from one spec
 * to the next and make the suite order-dependent. Only `throttle:*` keys are
 * deleted; sessions and anything else in Redis stay.
 */
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

beforeEach(async () => {
  const redis = new Redis(REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 1000,
    maxRetriesPerRequest: 1,
  })
  try {
    await redis.connect()
    let cursor = "0"
    do {
      const [next, keys] = await redis.scan(
        cursor,
        "MATCH",
        "throttle:*",
        "COUNT",
        500,
      )
      if (keys.length) {
        await redis.del(...keys)
      }
      cursor = next
    } while (cursor !== "0")
  } finally {
    redis.disconnect()
  }
})
