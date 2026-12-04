import Redis from "ioredis"
import { quitRedisClient, setRedisClient } from "../../src/lib/redis-client"
import {
  clear,
  count,
  isOverLimit,
  recordHit,
  ThrottleUnavailableError,
  throttleKey,
} from "../../src/lib/throttle"

// Runs against the real Redis (WSL2) from REDIS_URL, without booting Medusa.
jest.setTimeout(30 * 1000)

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
const RUN = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("throttle core against real Redis (ADR 0004 point 8)", () => {
  let redis: Redis
  const created: string[] = []

  const ruleFor = (name: string, limit: number, windowSeconds: number) => {
    const key = throttleKey(`test-${RUN}`, name)
    created.push(key)
    return { key, limit, windowSeconds }
  }

  beforeAll(() => {
    redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 })
    setRedisClient(redis)
  })

  afterAll(async () => {
    if (created.length) {
      await redis.del(...created)
    }
    setRedisClient(null)
    await redis.quit()
  })

  it("increments the counter on every hit and reads it back", async () => {
    const rule = ruleFor("increment", 3, 60)
    await expect(count([rule])).resolves.toEqual([0])
    await expect(recordHit([rule])).resolves.toEqual([1])
    await expect(recordHit([rule])).resolves.toEqual([2])
    await expect(count([rule])).resolves.toEqual([2])
    await expect(isOverLimit([rule])).resolves.toBe(false)
    await recordHit([rule])
    await expect(isOverLimit([rule])).resolves.toBe(true)
  })

  it("sets the expiry on the first hit only (fixed window)", async () => {
    const rule = ruleFor("fixed-window", 5, 100)
    await recordHit([rule])
    const first = await redis.ttl(rule.key)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThanOrEqual(100)
    await sleep(1100)
    await recordHit([rule])
    const second = await redis.ttl(rule.key)
    expect(second).toBeLessThan(first)
  })

  it("repairs a counter that lost its expiry", async () => {
    const rule = ruleFor("no-ttl", 5, 50)
    await redis.set(rule.key, "2")
    await recordHit([rule])
    await expect(count([rule])).resolves.toEqual([3])
    expect(await redis.ttl(rule.key)).toBeGreaterThan(0)
  })

  it("expires the window", async () => {
    const rule = ruleFor("expire", 1, 1)
    await recordHit([rule])
    await expect(isOverLimit([rule])).resolves.toBe(true)
    await sleep(2100)
    await expect(count([rule])).resolves.toEqual([0])
    await expect(isOverLimit([rule])).resolves.toBe(false)
  })

  it("counts several rules in one call", async () => {
    const a = ruleFor("multi-a", 2, 60)
    const b = ruleFor("multi-b", 5, 60)
    await recordHit([a, b])
    await recordHit([a])
    await expect(count([a, b])).resolves.toEqual([2, 1])
    await expect(isOverLimit([a, b])).resolves.toBe(true)
  })

  it("clear removes the counters", async () => {
    const a = ruleFor("clear-a", 2, 60)
    const b = ruleFor("clear-b", 2, 60)
    await recordHit([a, b])
    await clear([a.key, b.key])
    await expect(count([a, b])).resolves.toEqual([0, 0])
  })

  it("fails closed and quickly when Redis is unreachable", async () => {
    const broken = new Redis("redis://127.0.0.1:1", {
      lazyConnect: true,
      connectTimeout: 500,
      commandTimeout: 1000,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 100, 500),
    })
    broken.on("error", () => undefined)
    setRedisClient(broken)
    try {
      const started = Date.now()
      await expect(
        isOverLimit([{ key: "throttle:x", limit: 1, windowSeconds: 60 }]),
      ).rejects.toBeInstanceOf(ThrottleUnavailableError)
      await expect(
        recordHit([{ key: "throttle:x", limit: 1, windowSeconds: 60 }]),
      ).rejects.toBeInstanceOf(ThrottleUnavailableError)
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      broken.disconnect()
      setRedisClient(redis)
    }
  })
  it("the lazily created client fails closed without hanging", async () => {
    const previous = process.env.REDIS_URL
    process.env.REDIS_URL = "redis://127.0.0.1:1"
    setRedisClient(null)
    try {
      const started = Date.now()
      await expect(
        count([{ key: "throttle:y", limit: 1, windowSeconds: 60 }]),
      ).rejects.toBeInstanceOf(ThrottleUnavailableError)
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      await quitRedisClient()
      process.env.REDIS_URL = previous
      if (previous === undefined) {
        delete process.env.REDIS_URL
      }
      setRedisClient(redis)
    }
  })
})
