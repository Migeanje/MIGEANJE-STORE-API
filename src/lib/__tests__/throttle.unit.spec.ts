import type Redis from "ioredis"
import { setRedisClient } from "../redis-client"
import {
  check,
  clear,
  count,
  isOverLimit,
  oncePerHour,
  recordHit,
  release,
  reserve,
  ThrottleUnavailableError,
  throttleKey,
  warnOncePerHour,
} from "../throttle"

type FakeRedis = {
  mget: jest.Mock
  eval: jest.Mock
  del: jest.Mock
}

const install = (overrides: Partial<FakeRedis> = {}): FakeRedis => {
  const fake: FakeRedis = {
    mget: jest.fn().mockResolvedValue([]),
    eval: jest.fn().mockResolvedValue(1),
    del: jest.fn().mockResolvedValue(0),
    ...overrides,
  }
  setRedisClient(fake as unknown as Redis)
  return fake
}

const rule = (key: string, limit = 3, windowSeconds = 60) => ({
  key,
  limit,
  windowSeconds,
})

describe("throttle", () => {
  const previousUrl = process.env.REDIS_URL

  afterEach(() => {
    setRedisClient(null)
    if (previousUrl === undefined) {
      delete process.env.REDIS_URL
    } else {
      process.env.REDIS_URL = previousUrl
    }
  })

  describe("throttleKey", () => {
    it("namespaces the key and never carries the raw subject", () => {
      const key = throttleKey("signin", "Ana@Example.com ", "1.2.3.4")
      expect(key).toMatch(/^throttle:signin:[0-9a-f]{64}$/)
      expect(key).not.toContain("example")
    })

    it("lowercases and trims subjects, so the same email maps to one key", () => {
      expect(throttleKey("signin", "  Ana@Example.COM ")).toBe(
        throttleKey("signin", "ana@example.com"),
      )
    })

    it("separates names and parts", () => {
      expect(throttleKey("a", "x")).not.toBe(throttleKey("b", "x"))
      expect(throttleKey("a", "x", "y")).not.toBe(throttleKey("a", "xy"))
    })
  })

  describe("count / isOverLimit", () => {
    it("returns 0 for keys Redis does not hold", async () => {
      const fake = install({ mget: jest.fn().mockResolvedValue([null, "2"]) })
      await expect(count([rule("k1"), rule("k2")])).resolves.toEqual([0, 2])
      expect(fake.mget).toHaveBeenCalledWith("k1", "k2")
    })

    it("is over the limit when any rule reaches its limit", async () => {
      install({ mget: jest.fn().mockResolvedValue(["1", "3"]) })
      await expect(isOverLimit([rule("k1"), rule("k2", 3)])).resolves.toBe(true)
    })

    it("is not over the limit below every limit", async () => {
      install({ mget: jest.fn().mockResolvedValue(["1", "2"]) })
      await expect(isOverLimit([rule("k1"), rule("k2", 3)])).resolves.toBe(
        false,
      )
    })

    it("makes no Redis call for an empty rule list", async () => {
      const fake = install()
      await expect(count([])).resolves.toEqual([])
      await expect(isOverLimit([])).resolves.toBe(false)
      expect(fake.mget).not.toHaveBeenCalled()
    })

    it("check reports counts and the over-limit flag together", async () => {
      install({ mget: jest.fn().mockResolvedValue(["5"]) })
      await expect(check([rule("k1", 5)])).resolves.toEqual({
        counts: [5],
        overLimit: true,
      })
    })
  })

  describe("recordHit", () => {
    it("runs one atomic script per rule with its window", async () => {
      const fake = install({
        eval: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(4),
      })
      await expect(
        recordHit([rule("k1", 3, 900), rule("k2", 3, 3600)]),
      ).resolves.toEqual([1, 4])
      expect(fake.eval).toHaveBeenCalledTimes(2)
      expect(fake.eval).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining("INCR"),
        1,
        "k1",
        900,
      )
      expect(fake.eval).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining("EXPIRE"),
        1,
        "k2",
        3600,
      )
    })
  })

  describe("reserve / release", () => {
    it("runs one atomic script with every key, limit and window, and reads the reply", async () => {
      const fake = install({ eval: jest.fn().mockResolvedValue([1, 2, 7]) })
      await expect(
        reserve([rule("k1", 10, 900), rule("k2", 20, 3600)]),
      ).resolves.toEqual({ reserved: true, counts: [2, 7] })
      expect(fake.eval).toHaveBeenCalledTimes(1)
      expect(fake.eval).toHaveBeenCalledWith(
        expect.stringContaining("INCR"),
        2,
        "k1",
        "k2",
        10,
        20,
        900,
        3600,
      )
    })

    it("reports a refused reservation with the current counts", async () => {
      install({ eval: jest.fn().mockResolvedValue([0, 10, 3]) })
      await expect(reserve([rule("k1", 10), rule("k2", 20)])).resolves.toEqual({
        reserved: false,
        counts: [10, 3],
      })
    })

    it("release runs one script over every key", async () => {
      const fake = install()
      await release([rule("k1"), rule("k2")])
      expect(fake.eval).toHaveBeenCalledWith(
        expect.stringContaining("DECR"),
        2,
        "k1",
        "k2",
      )
    })

    it("makes no Redis call for an empty rule list", async () => {
      const fake = install()
      await expect(reserve([])).resolves.toEqual({ reserved: true, counts: [] })
      await release([])
      expect(fake.eval).not.toHaveBeenCalled()
    })

    it("fails closed on a Redis error or a malformed reply", async () => {
      install({ eval: jest.fn().mockRejectedValue(new Error("down")) })
      await expect(reserve([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
      await expect(release([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
      install({ eval: jest.fn().mockResolvedValue([1, "nope"]) })
      await expect(reserve([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
    })
  })

  describe("clear", () => {
    it("deletes the keys", async () => {
      const fake = install()
      await clear(["k1", "k2"])
      expect(fake.del).toHaveBeenCalledWith("k1", "k2")
    })

    it("makes no Redis call for an empty list", async () => {
      const fake = install()
      await clear([])
      expect(fake.del).not.toHaveBeenCalled()
    })
  })

  describe("fail closed", () => {
    it("maps any Redis error to ThrottleUnavailableError on every operation", async () => {
      const boom = new Error("connection refused")
      install({
        mget: jest.fn().mockRejectedValue(boom),
        eval: jest.fn().mockRejectedValue(boom),
        del: jest.fn().mockRejectedValue(boom),
      })
      await expect(count([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
      await expect(isOverLimit([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
      await expect(recordHit([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
      await expect(clear(["k"])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
    })

    it("keeps the Redis error as the cause", async () => {
      const boom = new Error("connection refused")
      install({ mget: jest.fn().mockRejectedValue(boom) })
      await expect(count([rule("k")])).rejects.toMatchObject({ cause: boom })
    })

    it("fails when REDIS_URL is not set and no client was injected", async () => {
      delete process.env.REDIS_URL
      await expect(count([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
    })

    it("fails on a malformed reply", async () => {
      install({ eval: jest.fn().mockResolvedValue("nope") })
      await expect(recordHit([rule("k")])).rejects.toBeInstanceOf(
        ThrottleUnavailableError,
      )
    })
  })

  describe("oncePerHour", () => {
    it("admits a key once per hour, each key on its own", () => {
      const t0 = 10_000
      expect(oncePerHour("once-a", t0)).toBe(true)
      expect(oncePerHour("once-a", t0 + 59 * 60_000)).toBe(false)
      expect(oncePerHour("once-b", t0)).toBe(true)
      expect(oncePerHour("once-a", t0 + 60 * 60_000)).toBe(true)
    })
  })

  describe("warnOncePerHour", () => {
    it("logs the first call and mutes the same key for an hour", () => {
      const logger = { warn: jest.fn() }
      const t0 = 1_000_000
      expect(warnOncePerHour("defect-a", "first", logger, t0)).toBe(true)
      expect(
        warnOncePerHour("defect-a", "second", logger, t0 + 59 * 60_000),
      ).toBe(false)
      expect(
        warnOncePerHour("defect-a", "third", logger, t0 + 60 * 60_000),
      ).toBe(true)
      expect(logger.warn.mock.calls.map(([m]) => m)).toEqual(["first", "third"])
    })

    it("tracks keys independently", () => {
      const logger = { warn: jest.fn() }
      expect(warnOncePerHour("defect-b", "m", logger, 5)).toBe(true)
      expect(warnOncePerHour("defect-c", "m", logger, 5)).toBe(true)
    })
  })
})
