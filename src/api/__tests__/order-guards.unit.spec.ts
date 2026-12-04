import { MedusaError } from "@medusajs/framework/utils"
import type Redis from "ioredis"
import { setRedisClient } from "../../lib/redis-client"
import { throttleKey } from "../../lib/throttle"
import {
  ensureOrderOwner,
  orderGuardRoutes,
  recordTrackingFailure,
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

  const fakeRedis = (
    mget: jest.Mock,
    evalMock = jest.fn().mockResolvedValue(1),
  ) => {
    const fake = { mget, eval: evalMock }
    setRedisClient(fake as unknown as Redis)
    return fake
  }

  const request = (body: unknown, remoteAddress = "203.0.113.9") => ({
    body,
    headers: {},
    socket: { remoteAddress },
    scope: { resolve: () => ({ warn }) },
  })

  const response = () => {
    const res = {
      locals: {} as Record<string, unknown>,
      status: jest.fn(),
      json: jest.fn(),
    }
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

  it("passes under the limit and keys per IP and per email through throttleKey", async () => {
    const redis = fakeRedis(jest.fn().mockResolvedValue(["9", null]))
    const { res, next } = await run({ number: "x", email: "Ana@Example.com " })
    expect(next).toHaveBeenCalledWith()
    expect(redis.mget).toHaveBeenCalledWith(ipKey, emailKey)
    expect(res.status).not.toHaveBeenCalled()
  })

  it.each([
    ["the IP", ["10", "0"]],
    ["the email", ["0", "10"]],
  ])("answers 429 when %s reached the limit", async (_name, counts) => {
    fakeRedis(jest.fn().mockResolvedValue(counts))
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
    const redis = fakeRedis(jest.fn().mockResolvedValue(["3"]))
    const res = response()
    const next = jest.fn()
    const req = {
      ...request({ number: "x", email: "ana@example.com" }),
      headers: { "x-storefront-secret": "storefront-secret" },
    }
    await throttleOrderTracking(req as never, res as never, next)
    expect(next).toHaveBeenCalledWith()
    expect(redis.mget).toHaveBeenCalledWith(
      throttleKey("order-tracking-email", "ana@example.com"),
    )
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("lets a body without an email through to validation, counting the IP only", async () => {
    const redis = fakeRedis(jest.fn().mockResolvedValue(["0"]))
    const { next } = await run({ number: 5 })
    expect(next).toHaveBeenCalledWith()
    expect(redis.mget).toHaveBeenCalledWith(ipKey)
  })

  describe("recordTrackingFailure", () => {
    it("records one hit on the IP and email counters with the 15-minute window", async () => {
      const evalMock = jest.fn().mockResolvedValue(1)
      fakeRedis(jest.fn().mockResolvedValue([null, null]), evalMock)
      const { res } = await run({ number: "x", email: "Ana@Example.com " })
      await expect(recordTrackingFailure(res as never)).resolves.toBe(true)
      const keys = evalMock.mock.calls.map((call) => [call[2], call[3]])
      expect(keys).toEqual(
        expect.arrayContaining([
          [ipKey, TRACKING_WINDOW_SECONDS],
          [emailKey, TRACKING_WINDOW_SECONDS],
        ]),
      )
    })

    it("answers false when Redis cannot record", async () => {
      fakeRedis(
        jest.fn().mockResolvedValue([null, null]),
        jest.fn().mockRejectedValue(new Error("down")),
      )
      const { res } = await run({ number: "x", email: "ana@example.com" })
      await expect(recordTrackingFailure(res as never)).resolves.toBe(false)
    })
  })
})
