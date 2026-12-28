import type Redis from "ioredis"
import { setRedisClient } from "../../../lib/redis-client"
import { signInThrottle } from "../auth-throttle"
import { capCartCompletion } from "../checkout-guards"
import { throttleOrderTracking } from "../order-guards"

const DEFECT_TEXT =
  "🟡 Migeanje Store: la tienda envió solicitudes sin una IP de cliente válida, así que no se pueden limitar por IP. Revisa que el servidor de la tienda envíe X-Forwarded-For."
const OUTAGE_TEXT =
  "🔴 Migeanje Store: Redis no responde o no puede guardar datos desde hace más de 5 minutos y los intentos de pago pasan sin límite. Revisa que Redis esté funcionando y tenga memoria libre."

const logger = { warn: jest.fn(), error: jest.fn() }
const createNotifications = jest.fn()
const scope = {
  resolve: (name: string) =>
    name === "notification" ? { createNotifications } : logger,
}

const up = {
  eval: async () => [1, 1, 1],
  ping: async () => "PONG",
} as unknown as Redis
const down = {
  eval: async () => {
    throw new Error("down")
  },
  ping: async () => {
    throw new Error("down")
  },
} as unknown as Redis

const settle = () => new Promise((done) => setImmediate(done))
const sent = () =>
  createNotifications.mock.calls.map(([n]) => n.content.text as string)

const request = (headers: Record<string, string> = {}) => ({
  params: { id: "cart_a" },
  body: {},
  headers,
  socket: { remoteAddress: "203.0.113.7" },
  scope,
})
const response = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn(),
  once: jest.fn(),
})

let clock = 10_000_000
const at = (minutes: number) =>
  jest.spyOn(Date, "now").mockReturnValue(clock + minutes * 60_000)

const secret = process.env.STOREFRONT_SERVER_SECRET

beforeEach(() => {
  process.env.STOREFRONT_SERVER_SECRET = "alert-secret"
  createNotifications.mockReset().mockResolvedValue({})
  logger.warn.mockClear()
  logger.error.mockClear()
  // Far from the previous test, so its hourly alerts do not count.
  clock += 24 * 60 * 60_000
  at(0)
})

afterEach(() => jest.restoreAllMocks())

afterAll(() => {
  process.env.STOREFRONT_SERVER_SECRET = secret
  setRedisClient(null)
})

describe("storefront credential without a client IP (P13)", () => {
  const defect = { "x-storefront-secret": "alert-secret" }
  const callers = [
    ["cart completion", capCartCompletion],
    ["order tracking", throttleOrderTracking],
    ["sign-in", signInThrottle],
  ] as const

  it.each(callers)("alerts the owner from %s", async (_name, middleware) => {
    setRedisClient(up)
    const next = jest.fn()

    await middleware(request(defect) as never, response() as never, next)
    await settle()

    expect(sent()).toEqual([DEFECT_TEXT])
    expect(next).toHaveBeenCalledWith()
  })

  it("alerts once per hour however many callers see it", async () => {
    setRedisClient(up)
    for (const [, middleware] of callers) {
      await middleware(request(defect) as never, response() as never, jest.fn())
    }
    await settle()

    expect(sent()).toEqual([DEFECT_TEXT])
  })

  it("lets the request through without waiting when delivery fails or hangs", async () => {
    setRedisClient(up)
    createNotifications.mockReturnValue(new Promise(() => {}))
    const next = jest.fn()

    await capCartCompletion(request(defect) as never, response() as never, next)

    expect(createNotifications).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith()
  })
})

describe("Redis down for cart completions (P37)", () => {
  const complete = async () => {
    const next = jest.fn()
    await capCartCompletion(request() as never, response() as never, next)
    await settle()
    expect(next).toHaveBeenCalledWith()
  }

  const minutes = (count: number) =>
    jest.advanceTimersByTimeAsync(count * 60_000)

  beforeEach(() => {
    jest.restoreAllMocks()
    jest.useFakeTimers({
      now: clock,
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    })
  })

  afterEach(async () => {
    // Redis answers: the watch ends.
    setRedisClient(up)
    await minutes(2)
    jest.useRealTimers()
  })

  it("alerts once per hour after 5 minutes, even with a single attempt", async () => {
    setRedisClient(down)
    await complete()
    await minutes(5)
    expect(sent()).toEqual([])
    await minutes(1)
    expect(sent()).toEqual([OUTAGE_TEXT])
    await complete()
    await minutes(50)
    expect(sent()).toEqual([OUTAGE_TEXT])
    await minutes(15)
    expect(sent()).toEqual([OUTAGE_TEXT, OUTAGE_TEXT])
  })

  it("alerts when Redis answers PING but refuses to write", async () => {
    setRedisClient({ ...down, ping: up.ping } as unknown as Redis)
    await complete()
    await minutes(6)
    expect(sent()).toEqual([OUTAGE_TEXT])
  })

  // A cart at its limit is refused without a write, so it proves nothing.
  it("keeps watching after a refused attempt that wrote nothing", async () => {
    setRedisClient(down)
    await complete()
    await minutes(4)
    setRedisClient({
      eval: async (script: string) => {
        if (script.startsWith("-- reserve")) return [0, 10, 10]
        throw new Error("OOM")
      },
    } as unknown as Redis)
    await capCartCompletion(request() as never, response() as never, jest.fn())
    await minutes(2)
    expect(sent()).toEqual([OUTAGE_TEXT])
  })

  it("says nothing about two short failures hours apart", async () => {
    setRedisClient(down)
    await complete()
    setRedisClient(up)
    await minutes(180)
    setRedisClient(down)
    await complete()
    await minutes(3)
    setRedisClient(up)
    await minutes(10)
    expect(sent()).toEqual([])
  })

  it("starts counting again after a completion that was counted", async () => {
    setRedisClient(down)
    await complete()
    await minutes(4)
    setRedisClient(up)
    await complete()
    setRedisClient(down)
    await complete()
    await minutes(5)
    expect(sent()).toEqual([])
    await minutes(1)
    expect(sent()).toEqual([OUTAGE_TEXT])
  })
})
