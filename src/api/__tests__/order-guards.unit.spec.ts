import { EventEmitter } from "node:events"
import { MedusaError } from "@medusajs/framework/utils"
import type Redis from "ioredis"
import { setRedisClient } from "../../lib/redis-client"
import { throttleKey } from "../../lib/throttle"
import {
  ensureOrderOwner,
  orderGuardRoutes,
  TRACKING_LIMIT,
  TRACKING_WINDOW_SECONDS,
  throttleOrderTracking,
} from "../middleware-routes/order-guards"

const errorOf = (next: jest.Mock): MedusaError => next.mock.calls[0][0]

describe("ensureOrderOwner (contract map, Restrict order retrieval)", () => {
  const run = async (order: unknown, actorId: string | undefined) => {
    const graph = jest.fn().mockResolvedValue({ data: order ? [order] : [] })
    const req = {
      params: { id: "order_1" },
      auth_context: { actor_id: actorId },
      scope: { resolve: () => ({ graph }) },
    }
    const next = jest.fn()
    await ensureOrderOwner(req as never, {} as never, next)
    return { next, graph }
  }

  it("lets the signed-in owner through", async () => {
    const { next, graph } = await run(
      { id: "order_1", customer_id: "cus_1" },
      "cus_1",
    )
    expect(next).toHaveBeenCalledWith()
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "order",
        filters: { id: "order_1" },
      }),
    )
  })

  it.each([
    [
      "another customer's order",
      { id: "order_1", customer_id: "cus_2" },
      "cus_1",
    ],
    [
      "a guest order without customer",
      { id: "order_1", customer_id: null },
      "cus_1",
    ],
    ["an unknown order", undefined, "cus_1"],
    ["a missing actor", { id: "order_1", customer_id: null }, undefined],
  ])("answers the same NOT_FOUND for %s", async (_name, order, actor) => {
    const { next } = await run(order, actor)
    const error = errorOf(next)
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toEqual(MedusaError.Types.NOT_FOUND)
    expect(error.message).toEqual("Order was not found")
  })

  it("passes a lookup failure on instead of opening the route", async () => {
    const next = jest.fn()
    const req = {
      params: { id: "order_1" },
      auth_context: { actor_id: "cus_1" },
      scope: {
        resolve: () => ({
          graph: jest.fn().mockRejectedValue(new Error("db")),
        }),
      },
    }
    await ensureOrderOwner(req as never, {} as never, next)
    expect(errorOf(next).message).toEqual("db")
  })
})

describe("orderGuardRoutes", () => {
  it("guards GET /store/orders/:id with authentication and the owner check", () => {
    const route = orderGuardRoutes.find(
      (r) => r.matcher === "/store/orders/:id",
    )
    expect(route?.method).toEqual(["GET"])
    expect(route?.middlewares).toHaveLength(2)
    expect(route?.middlewares?.[1]).toBe(ensureOrderOwner)
  })

  it("throttles then validates POST /store/order-tracking", () => {
    const route = orderGuardRoutes.find(
      (r) => r.matcher === "/store/order-tracking",
    )
    expect(route?.method).toEqual(["POST"])
    expect(route?.middlewares).toHaveLength(2)
    expect(route?.middlewares?.[0]).toBe(throttleOrderTracking)
  })
})

describe("throttleOrderTracking (ADR 0002, decision 5)", () => {
  const previousSecret = process.env.STOREFRONT_SERVER_SECRET
  const warn = jest.fn()

  const fakeRedis = (evalMock = jest.fn().mockResolvedValue([1, 1, 1])) => {
    const fake = { eval: evalMock }
    setRedisClient(fake as unknown as Redis)
    return fake
  }

  const request = (body: unknown, remoteAddress = "203.0.113.9") => ({
    body,
    headers: {},
    socket: { remoteAddress },
    scope: { resolve: () => ({ warn, error: jest.fn() }) },
  })

  const response = () => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      locals: {} as Record<string, unknown>,
      status: jest.fn(),
      json: jest.fn(),
    })
    res.status.mockReturnValue(res)
    return res
  }

  const run = async (body: unknown, remoteAddress?: string) => {
    const res = response()
    const next = jest.fn()
    await throttleOrderTracking(
      request(body, remoteAddress) as never,
      res as never,
      next,
    )
    return { res, next }
  }

  const finish = async (
    res: EventEmitter & { statusCode: number },
    status: number,
  ) => {
    res.statusCode = status
    res.emit("finish")
    await new Promise((resolve) => setImmediate(resolve))
  }

  beforeEach(() => {
    delete process.env.STOREFRONT_SERVER_SECRET
    warn.mockClear()
  })

  afterEach(() => {
    setRedisClient(null)
    if (previousSecret === undefined) {
      delete process.env.STOREFRONT_SERVER_SECRET
    } else {
      process.env.STOREFRONT_SERVER_SECRET = previousSecret
    }
  })

  const ipKey = throttleKey("order-tracking-ip", "203.0.113.9")
  const emailKey = throttleKey("order-tracking-email", "Ana@Example.com ")

  it("pins 10 failures per 15 minutes", () => {
    expect([TRACKING_LIMIT, TRACKING_WINDOW_SECONDS]).toEqual([10, 900])
  })

  it("reserves one slot per IP and per email, through throttleKey, in one atomic call", async () => {
    const redis = fakeRedis()
    const { res, next } = await run({ number: "x", email: "Ana@Example.com " })
    expect(next).toHaveBeenCalledWith()
    expect(redis.eval).toHaveBeenCalledTimes(1)
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      2,
      ipKey,
      emailKey,
      TRACKING_LIMIT,
      TRACKING_LIMIT,
      TRACKING_WINDOW_SECONDS,
      TRACKING_WINDOW_SECONDS,
    )
    expect(res.status).not.toHaveBeenCalled()
  })

  it("answers 429 and runs nothing when a counter is full", async () => {
    fakeRedis(jest.fn().mockResolvedValue([0, 10, 0]))
    const { res, next } = await run({ number: "x", email: "ana@example.com" })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith({
      code: "throttled",
      type: "too_many_requests",
      message: "Too many attempts. Try again later.",
    })
  })

  it("fails closed with 429 when Redis is down", async () => {
    fakeRedis(jest.fn().mockRejectedValue(new Error("ECONNREFUSED")))
    const { res, next } = await run({ number: "x", email: "ana@example.com" })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
  })

  it("fails closed when REDIS_URL is not set", async () => {
    const previous = process.env.REDIS_URL
    delete process.env.REDIS_URL
    try {
      const { res, next } = await run({ number: "x", email: "ana@example.com" })
      expect(next).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(429)
    } finally {
      if (previous !== undefined) {
        process.env.REDIS_URL = previous
      }
    }
  })

  it("keeps the per-email count when the storefront credential carries no IP", async () => {
    process.env.STOREFRONT_SERVER_SECRET = "storefront-secret"
    const redis = fakeRedis(jest.fn().mockResolvedValue([1, 3]))
    const res = response()
    const next = jest.fn()
    const req = {
      ...request({ number: "x", email: "ana@example.com" }),
      headers: { "x-storefront-secret": "storefront-secret" },
    }
    await throttleOrderTracking(req as never, res as never, next)
    expect(next).toHaveBeenCalledWith()
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      1,
      throttleKey("order-tracking-email", "ana@example.com"),
      TRACKING_LIMIT,
      TRACKING_WINDOW_SECONDS,
    )
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("lets a body without an email through to validation, reserving the IP only", async () => {
    const redis = fakeRedis(jest.fn().mockResolvedValue([1, 1]))
    const { next } = await run({ number: 5 })
    expect(next).toHaveBeenCalledWith()
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      1,
      ipKey,
      TRACKING_LIMIT,
      TRACKING_WINDOW_SECONDS,
    )
  })

  describe("giving the slot back", () => {
    const releases = (redis: { eval: jest.Mock }) =>
      redis.eval.mock.calls.filter(([script]) => script.includes("DECR"))

    it.each([200, 400, 500])(
      "releases both counters when the answer is %s",
      async (status) => {
        const redis = fakeRedis()
        const { res } = await run({ number: "x", email: "Ana@Example.com " })
        expect(releases(redis)).toHaveLength(0)
        await finish(res, status)
        expect(releases(redis)).toEqual([
          [expect.any(String), 2, ipKey, emailKey],
        ])
      },
    )

    it("keeps the slot of the 404 of a failed lookup", async () => {
      const redis = fakeRedis()
      const { res } = await run({ number: "x", email: "ana@example.com" })
      await finish(res, 404)
      expect(releases(redis)).toHaveLength(0)
    })

    it("takes no slot, and so gives none back, when the request was refused", async () => {
      const redis = fakeRedis(jest.fn().mockResolvedValue([0, 10, 10]))
      const { res } = await run({ number: "x", email: "ana@example.com" })
      await finish(res, 429)
      expect(releases(redis)).toHaveLength(0)
    })

    it("does not break when giving the slot back fails", async () => {
      const redis = fakeRedis()
      const { res } = await run({ number: "x", email: "ana@example.com" })
      redis.eval.mockRejectedValue(new Error("down"))
      await expect(finish(res, 200)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalled()
    })
  })
})
