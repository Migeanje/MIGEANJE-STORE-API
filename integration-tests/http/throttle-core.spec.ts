import Redis from "ioredis"
import { quitRedisClient, setRedisClient } from "../../src/lib/redis-client"
import {
  clear,
  count,
  isOverLimit,
  recordHit,
  release,
  reserve,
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

  describe("reserve and release", () => {
    it("reserves one slot per call until a rule holds its limit, then changes nothing", async () => {
      const rule = ruleFor("reserve-basic", 2, 60)
      await expect(reserve([rule])).resolves.toEqual({
        reserved: true,
        counts: [1],
      })
      await expect(reserve([rule])).resolves.toEqual({
        reserved: true,
        counts: [2],
      })
      await expect(reserve([rule])).resolves.toEqual({
        reserved: false,
        counts: [2],
      })
      await expect(count([rule])).resolves.toEqual([2])
    })

    it("reserves all rules or none: a full rule leaves the others untouched", async () => {
      const full = ruleFor("reserve-full", 1, 60)
      const roomy = ruleFor("reserve-roomy", 5, 60)
      await reserve([full])
      await expect(reserve([roomy, full])).resolves.toEqual({
        reserved: false,
        counts: [0, 1],
      })
      await expect(count([roomy, full])).resolves.toEqual([0, 1])
    })

    it("sets the expiry of each rule's own window on the first slot", async () => {
      const short = ruleFor("reserve-ttl-short", 5, 30)
      const long = ruleFor("reserve-ttl-long", 5, 600)
      await reserve([short, long])
      expect(await redis.ttl(short.key)).toBeLessThanOrEqual(30)
      expect(await redis.ttl(short.key)).toBeGreaterThan(0)
      expect(await redis.ttl(long.key)).toBeGreaterThan(30)
    })

    it("admits exactly `limit` of a concurrent burst", async () => {
      const ip = ruleFor("reserve-burst-ip", 10, 60)
      const email = ruleFor("reserve-burst-email", 20, 60)
      const results = await Promise.all(
        Array.from({ length: 100 }, () => reserve([ip, email])),
      )
      expect(results.filter((result) => result.reserved)).toHaveLength(10)
      await expect(count([ip, email])).resolves.toEqual([10, 10])
    })

    it("release gives the slot back, keeps the expiry and never goes below 0", async () => {
      const rule = ruleFor("release", 3, 100)
      await reserve([rule])
      await reserve([rule])
      await release([rule])
      await expect(count([rule])).resolves.toEqual([1])
      expect(await redis.ttl(rule.key)).toBeGreaterThan(0)
      await release([rule])
      await release([rule])
      await expect(count([rule])).resolves.toEqual([0])
      expect(await redis.ttl(rule.key)).toBeGreaterThan(0)
      await expect(reserve([rule])).resolves.toEqual({
        reserved: true,
        counts: [1],
      })
    })

    it("release leaves a missing counter missing", async () => {
      const rule = ruleFor("release-missing", 3, 60)
      await release([rule])
      expect(await redis.exists(rule.key)).toEqual(0)
    })

    it("a burst of reserves with refunds never lets more than `limit` be held at once", async () => {
      const rule = ruleFor("reserve-refund", 5, 60)
      const results = await Promise.all(
        Array.from({ length: 50 }, async () => {
          const result = await reserve([rule])
          if (result.reserved) {
            await release([rule])
          }
          return result
        }),
      )
      expect(results.every((result) => result.counts[0] <= 5)).toBe(true)
      await expect(count([rule])).resolves.toEqual([0])
    })

    it("fails closed when Redis is unreachable", async () => {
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
        const rule = { key: "throttle:z", limit: 1, windowSeconds: 60 }
        await expect(reserve([rule])).rejects.toBeInstanceOf(
          ThrottleUnavailableError,
        )
        await expect(release([rule])).rejects.toBeInstanceOf(
          ThrottleUnavailableError,
        )
      } finally {
        broken.disconnect()
        setRedisClient(redis)
      }
    })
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
