import type Redis from "ioredis"
import { setRedisClient } from "../../../lib/redis-client"
import { complaintGuardRoutes, throttleFiling } from "../complaint-guards"

const MESSAGE =
  "Recibimos varias Hojas de Reclamación desde tu conexión en poco tiempo. Espera unos minutos y vuelve a intentarlo."

const fakeRedis = () => {
  const counts = new Map<string, number>()
  setRedisClient({
    eval: async (_script: string, keys: number, ...args: unknown[]) => {
      const names = args.slice(0, keys) as string[]
      const limits = args.slice(keys, keys * 2) as number[]
      const full = names.some((n, i) => (counts.get(n) ?? 0) >= limits[i])
      if (!full) {
        for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1)
      }
      return [full ? 0 : 1, ...names.map((n) => counts.get(n) ?? 0)]
    },
  } as unknown as Redis)
}

const logger = { warn: jest.fn(), error: jest.fn() }
const createNotifications = jest.fn(async (_input: unknown) => undefined)

const attempt = async (
  remoteAddress: string | undefined = "203.0.113.7",
  headers: Record<string, string> = {},
) => {
  const req = {
    headers,
    socket: { remoteAddress },
    scope: {
      resolve: (name: string) =>
        name === "logger" ? logger : { createNotifications },
    },
  }
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  await throttleFiling(req as never, res as never, next)
  return { res, next }
}

const passed = (result: Awaited<ReturnType<typeof attempt>>) =>
  result.next.mock.calls.length === 1 && result.next.mock.calls[0].length === 0

describe("complaint filing throttle", () => {
  const secret = process.env.STOREFRONT_SERVER_SECRET

  beforeEach(() => {
    process.env.STOREFRONT_SERVER_SECRET = "complaint-secret"
    createNotifications.mockClear()
    logger.error.mockClear()
  })

  afterAll(() => {
    process.env.STOREFRONT_SERVER_SECRET = secret
    setRedisClient(null)
  })

  it("answers the 31st filing of an hour from one address with 429", async () => {
    fakeRedis()
    for (let i = 0; i < 30; i++) {
      expect(passed(await attempt())).toBe(true)
    }
    const { res, next } = await attempt()
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith({
      code: "throttled",
      type: "too_many_requests",
      message: MESSAGE,
    })
    expect(passed(await attempt("203.0.113.8"))).toBe(true)
  })

  it("lets the filing pass with Redis down and alerts the owner once", async () => {
    setRedisClient({
      eval: async () => {
        throw new Error("ECONNREFUSED")
      },
    } as unknown as Redis)

    expect(passed(await attempt())).toBe(true)
    expect(passed(await attempt())).toBe(true)

    expect(logger.error).toHaveBeenCalledTimes(2)
    expect(createNotifications).toHaveBeenCalledTimes(1)
    expect(createNotifications.mock.calls[0][0]).toMatchObject({
      channel: "admin-alert",
    })
  })

  it("skips a storefront request without a client IP and alerts (P13)", async () => {
    fakeRedis()
    const headers = { "x-storefront-secret": "complaint-secret" }
    for (let i = 0; i < 31; i++) {
      expect(passed(await attempt("203.0.113.9", headers))).toBe(true)
    }
    expect(createNotifications).toHaveBeenCalledTimes(1)
  })

  it("guards the filing and keeps both routes out of caches", () => {
    const [filing, constancia] = complaintGuardRoutes
    expect(filing).toMatchObject({
      method: ["POST"],
      matcher: "/store/complaints",
    })
    expect(constancia).toMatchObject({
      method: ["GET"],
      matcher: "/store/complaints/:number",
    })
    for (const route of complaintGuardRoutes) {
      const res = { setHeader: jest.fn() }
      const [noStore] = route.middlewares ?? []
      noStore({} as never, res as never, jest.fn())
      expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store")
    }
  })
})
