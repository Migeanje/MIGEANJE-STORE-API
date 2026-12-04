import { redisSetup, SESSION_TTL_MS } from "../redis"

const REDIS_URL = "redis://localhost:6379"

describe("redisSetup", () => {
  it("keeps sessions for 7 days without rolling them (ADR 0004 point 3)", () => {
    const { sessionOptions } = redisSetup({ NODE_ENV: "development" })

    expect(SESSION_TTL_MS).toEqual(7 * 24 * 60 * 60 * 1000)
    expect(sessionOptions).toEqual({ ttl: SESSION_TTL_MS, rolling: false })
  })

  it("stores sessions in Redis and uses the Redis event bus when REDIS_URL is set", () => {
    const setup = redisSetup({ NODE_ENV: "development", REDIS_URL })

    expect(setup.redisUrl).toEqual(REDIS_URL)
    expect(setup.modules).toEqual([
      {
        resolve: "@medusajs/medusa/event-bus-redis",
        options: {
          redisUrl: REDIS_URL,
          jobOptions: {
            attempts: 3,
            // BullMQ exponential backoff: 5 s before attempt 2, 10 s before 3.
            backoff: { type: "exponential", delay: 5000 },
            removeOnComplete: { age: 3600 },
          },
        },
      },
    ])
  })

  it("keeps in-memory sessions and the local event bus in development without REDIS_URL", () => {
    const setup = redisSetup({ NODE_ENV: "development" })

    expect(setup.redisUrl).toBeUndefined()
    expect(setup.modules).toEqual([])
  })

  it("treats a blank REDIS_URL as unset", () => {
    const setup = redisSetup({ NODE_ENV: "development", REDIS_URL: "  " })

    expect(setup.redisUrl).toBeUndefined()
    expect(setup.modules).toEqual([])
  })

  it("keeps the local event bus under tests, where subscriber helpers need it", () => {
    const setup = redisSetup({ NODE_ENV: "test", REDIS_URL })

    expect(setup.redisUrl).toEqual(REDIS_URL)
    expect(setup.modules).toEqual([])
  })

  it("refuses to boot in production without REDIS_URL (ADR 0004 point 4)", () => {
    expect(() => redisSetup({ NODE_ENV: "production" })).toThrow(
      "REDIS_URL is required in production",
    )
    expect(() => redisSetup({ NODE_ENV: "production", REDIS_URL: "" })).toThrow(
      "REDIS_URL is required in production",
    )
  })

  it("treats a whitespace-only REDIS_URL as unset in production", () => {
    expect(() =>
      redisSetup({ NODE_ENV: "production", REDIS_URL: "   " }),
    ).toThrow("REDIS_URL is required in production")
  })

  it("does not require REDIS_URL in staging (guard is production-only; requiring it there is an open owner decision)", () => {
    const setup = redisSetup({ NODE_ENV: "staging" })

    expect(setup.redisUrl).toBeUndefined()
    expect(setup.modules).toEqual([])
  })

  it("uses Redis for sessions and events in production", () => {
    const setup = redisSetup({ NODE_ENV: "production", REDIS_URL })

    expect(setup.redisUrl).toEqual(REDIS_URL)
    expect(setup.modules).toHaveLength(1)
  })
})
