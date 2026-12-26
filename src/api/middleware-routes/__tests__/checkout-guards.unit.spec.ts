import type Redis from "ioredis"
import { setRedisClient } from "../../../lib/redis-client"
import { throttleKey } from "../../../lib/throttle"
import {
  bindCulqiPaymentSession,
  capCartCompletion,
  checkoutGuardRoutes,
} from "../checkout-guards"

const CAP_MESSAGE =
  "Hiciste muchos intentos de pago. Vuelve a intentarlo en una hora."

/** Answers the reserve script like Redis: all or nothing. */
const fakeRedis = () => {
  const counts = new Map<string, number>()
  const windows = new Map<string, number>()
  const client = {
    eval: async (_script: string, keys: number, ...args: unknown[]) => {
      const names = args.slice(0, keys) as string[]
      const limits = args.slice(keys, keys * 2) as number[]
      const full = names.some((n, i) => (counts.get(n) ?? 0) >= limits[i])
      if (!full) {
        names.forEach((n, i) => {
          counts.set(n, (counts.get(n) ?? 0) + 1)
          windows.set(n, args[keys * 2 + i] as number)
        })
      }
      return [full ? 0 : 1, ...names.map((n) => counts.get(n) ?? 0)]
    },
  }
  setRedisClient(client as unknown as Redis)
  return { counts, windows }
}

const logger = { warn: jest.fn(), error: jest.fn() }

const attempt = async (
  cartId: string,
  headers: Record<string, string> = {},
  remoteAddress = "203.0.113.7",
) => {
  const req = {
    params: { id: cartId },
    headers,
    socket: { remoteAddress },
    scope: { resolve: () => logger },
  }
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  await capCartCompletion(req as never, res as never, next)
  return { res, next }
}

const passed = (result: Awaited<ReturnType<typeof attempt>>) =>
  result.next.mock.calls.length === 1 && result.next.mock.calls[0].length === 0

describe("cart completion cap (M13)", () => {
  const secret = process.env.STOREFRONT_SERVER_SECRET

  beforeEach(() => {
    process.env.STOREFRONT_SERVER_SECRET = "cap-secret"
    logger.warn.mockClear()
    logger.error.mockClear()
  })

  afterAll(() => {
    process.env.STOREFRONT_SERVER_SECRET = secret
    setRedisClient(null)
  })

  it("answers the 11th attempt on one cart with 429 before the workflow", async () => {
    fakeRedis()
    for (let i = 0; i < 10; i++) {
      expect(passed(await attempt("cart_a"))).toBe(true)
    }
    const { res, next } = await attempt("cart_a")
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith({
      code: "throttled",
      type: "too_many_requests",
      message: CAP_MESSAGE,
    })
  })

  it("counts 30 attempts per client IP across carts, for one hour", async () => {
    const { windows } = fakeRedis()
    for (let i = 0; i < 30; i++) {
      expect(passed(await attempt(`cart_${i}`))).toBe(true)
    }
    expect(passed(await attempt("cart_31"))).toBe(false)
    expect(windows.get(throttleKey("checkout-ip", "203.0.113.7"))).toBe(3600)
    expect(windows.get(throttleKey("checkout-cart", "cart_0"))).toBe(3600)
  })

  it("trusts the forwarded IP only with the storefront secret", async () => {
    const { counts } = fakeRedis()
    await attempt("cart_a", { "x-forwarded-for": "198.51.100.9" })
    expect(counts.has(throttleKey("checkout-ip", "198.51.100.9"))).toBe(false)
    expect(counts.get(throttleKey("checkout-ip", "203.0.113.7"))).toBe(1)
    await attempt("cart_a", {
      "x-storefront-secret": "cap-secret",
      "x-forwarded-for": "198.51.100.9",
    })
    expect(counts.get(throttleKey("checkout-ip", "198.51.100.9"))).toBe(1)
  })

  it("keeps the cart rule and warns once when the storefront sends no client IP", async () => {
    const { counts } = fakeRedis()
    const headers = { "x-storefront-secret": "cap-secret" }
    await attempt("cart_a", headers)
    await attempt("cart_a", headers)
    expect([...counts.keys()]).toEqual([throttleKey("checkout-cart", "cart_a")])
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it("fails open and logs an error when Redis is unavailable", async () => {
    setRedisClient({
      eval: async () => {
        throw new Error("down")
      },
    } as unknown as Redis)
    const result = await attempt("cart_a")
    expect(passed(result)).toBe(true)
    expect(result.res.status).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})

describe("payment-session binding (D-a)", () => {
  const bind = (body: Record<string, unknown>) => {
    const req = {
      params: { id: "pay_col_path" },
      body,
      validatedBody: { ...body },
    }
    const next = jest.fn()
    bindCulqiPaymentSession(req as never, {} as never, next)
    expect(next).toHaveBeenCalledWith()
    return req
  }

  it("replaces the caller's data with the collection id from the path", () => {
    const req = bind({
      provider_id: "pp_culqi_culqi",
      data: { payment_collection_id: "pay_col_other", amount_cents: 1 },
    })
    const expected = {
      provider_id: "pp_culqi_culqi",
      data: { payment_collection_id: "pay_col_path" },
    }
    expect(req.body).toEqual(expected)
    expect(req.validatedBody).toEqual(expected)
  })

  it("adds the data when the caller sent none", () => {
    expect(bind({ provider_id: "pp_culqi_culqi" }).body.data).toEqual({
      payment_collection_id: "pay_col_path",
    })
  })

  it("leaves other providers untouched", () => {
    const body = { provider_id: "pp_system_default", data: { any: "thing" } }
    const req = bind({ ...body })
    expect(req.body).toEqual(body)
    expect(req.validatedBody).toEqual(body)
  })
})

describe("checkoutGuardRoutes", () => {
  it("guards completion and session creation, POST only", () => {
    expect(checkoutGuardRoutes).toEqual([
      {
        method: ["POST"],
        matcher: "/store/carts/:id/complete",
        middlewares: [capCartCompletion],
      },
      {
        method: ["POST"],
        matcher: "/store/payment-collections/:id/payment-sessions",
        middlewares: [bindCulqiPaymentSession],
      },
    ])
  })
})
