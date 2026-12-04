import { EventEmitter } from "node:events"
import { MedusaError } from "@medusajs/framework/utils"
import type Redis from "ioredis"
import { STOREFRONT_SECRET_HEADER } from "../../lib/client-ip"
import { setRedisClient } from "../../lib/redis-client"
import { revokeCustomerSessions } from "../../lib/session-revocation"
import { throttleKey } from "../../lib/throttle"
import {
  authThrottleRoutes,
  clearSignInCounters,
  completeResetCleanup,
  indexSignInCounter,
  registrationThrottle,
  resetRequestThrottle,
  signInThrottle,
  verificationOwnerGuard,
  verificationRequestThrottle,
} from "../middleware-routes/auth-throttle"

jest.mock("../../lib/session-revocation", () => ({
  revokeCustomerSessions: jest.fn(async () => 1),
}))

const SECRET = "storefront-secret-value"

// A fake that implements what the throttle core and these middlewares use.
const fakeRedis = () => {
  const counters = new Map<string, number>()
  const sets = new Map<string, Set<string>>()
  return {
    counters,
    sets,
    client: {
      mget: jest.fn(async (...keys: string[]) =>
        keys.map((key) =>
          counters.has(key) ? String(counters.get(key)) : null,
        ),
      ),
      // Mirrors the three Lua scripts of `src/lib/throttle.ts`, told apart by
      // their first-line marker; the hit script has none.
      eval: jest.fn(async (script: string, n: number, ...args: unknown[]) => {
        if (script.startsWith("-- reserve")) {
          const keys = args.slice(0, n) as string[]
          const limits = args.slice(n, 2 * n) as number[]
          const current = keys.map((key) => counters.get(key) ?? 0)
          if (current.some((value, i) => value >= limits[i])) {
            return [0, ...current]
          }
          keys.forEach((key, i) => {
            counters.set(key, current[i] + 1)
          })
          return [1, ...current.map((value) => value + 1)]
        }
        if (script.startsWith("-- release")) {
          for (const key of args.slice(0, n) as string[]) {
            if ((counters.get(key) ?? 0) > 0) {
              counters.set(key, (counters.get(key) as number) - 1)
            }
          }
          return 1
        }
        const key = args[0] as string
        const next = (counters.get(key) ?? 0) + 1
        counters.set(key, next)
        return next
      }),
      del: jest.fn(async (...keys: string[]) => {
        for (const key of keys) {
          counters.delete(key)
          sets.delete(key)
        }
        return keys.length
      }),
      sadd: jest.fn(async (key: string, member: string) => {
        const set = sets.get(key) ?? new Set<string>()
        set.add(member)
        sets.set(key, set)
        return 1
      }),
      expire: jest.fn(async () => 1),
      smembers: jest.fn(async (key: string) => [...(sets.get(key) ?? [])]),
    },
  }
}

const brokenRedis = () => {
  const fail = jest.fn(async () => {
    throw new Error("connection refused")
  })
  return {
    mget: fail,
    eval: fail,
    del: fail,
    sadd: fail,
    expire: fail,
    smembers: fail,
  }
}

const logger = { warn: jest.fn(), error: jest.fn() }

const makeReq = (
  input: {
    body?: unknown
    headers?: Record<string, string>
    ip?: string
    auth_context?: Record<string, unknown>
    config?: Record<string, unknown>
    auth?: Record<string, unknown>
  } = {},
) => {
  const services: Record<string, unknown> = {
    logger,
    configModule: { projectConfig: input.config ?? {} },
    auth: input.auth ?? {},
  }
  return {
    body: input.body,
    validatedBody: input.body,
    headers: input.headers ?? {},
    socket: { remoteAddress: input.ip ?? "203.0.113.9" },
    auth_context: input.auth_context,
    scope: { resolve: (name: string) => services[name] },
  } as never
}

const makeRes = () => {
  const res = new EventEmitter() as EventEmitter & {
    statusCode: number
    sendStatus: jest.Mock
    status: jest.Mock
    json: jest.Mock
  }
  res.statusCode = 200
  res.sendStatus = jest.fn((code: number) => {
    res.statusCode = code
    return res
  })
  res.status = jest.fn((code: number) => {
    res.statusCode = code
    return res
  })
  res.json = jest.fn(() => res)
  return res
}

type Res = ReturnType<typeof makeRes>

// Runs a middleware; resolves once `next` is called, or once it answered.
const run = async (
  middleware: (
    req: never,
    res: never,
    next: (error?: unknown) => void,
  ) => unknown,
  req: never,
  res: Res = makeRes(),
) => {
  const next = jest.fn()
  await middleware(req, res as never, next)
  return { res, next }
}

const finish = async (res: Res, status: number) => {
  res.statusCode = status
  res.emit("finish")
  // The failure is recorded from an event handler; let it settle.
  await new Promise((resolve) => setImmediate(resolve))
}

const errorOf = (next: jest.Mock): MedusaError => next.mock.calls[0][0]

const signIn = (body: unknown, ip = "203.0.113.9", headers = {}) =>
  makeReq({ body, ip, headers })

let redis: ReturnType<typeof fakeRedis>

beforeEach(() => {
  redis = fakeRedis()
  setRedisClient(redis.client as unknown as Redis)
  jest.clearAllMocks()
})

afterEach(() => setRedisClient(null))

const failSignIns = async (times: number, body: unknown, ip?: string) => {
  for (let i = 0; i < times; i++) {
    const { res, next } = await run(signInThrottle, signIn(body, ip))
    expect(next).toHaveBeenCalledWith()
    await finish(res, 401)
  }
}

describe("signInThrottle (ADR 0004 point 8, M4)", () => {
  const body = { email: "Ana@Example.com", password: "wrong" }

  it("lets a request through under the limits", async () => {
    const { next } = await run(signInThrottle, signIn(body))
    expect(next).toHaveBeenCalledWith()
  })

  it("refuses with core's wrong-password answer after 10 failures from one IP and email", async () => {
    await failSignIns(10, body)

    const { next } = await run(signInThrottle, signIn(body))
    const error = errorOf(next)
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toEqual(MedusaError.Types.UNAUTHORIZED)
    expect(error.message).toEqual("Invalid email or password")
  })

  it("uses core's other message when actor association is required", async () => {
    await failSignIns(10, body)

    const { next } = await run(
      signInThrottle,
      makeReq({
        body,
        config: { http: { requireActorAssociation: { emailpass: true } } },
      }),
    )
    expect(errorOf(next).message).toEqual("Authentication failed")
  })

  it("normalizes the email so case and spaces share one counter", async () => {
    await failSignIns(5, body)
    await failSignIns(5, { email: " ana@example.com ", password: "x" })

    const { next } = await run(signInThrottle, signIn(body))
    expect(errorOf(next)).toBeInstanceOf(MedusaError)
  })

  it("counts only 401 answers, not a verification_required 200", async () => {
    for (let i = 0; i < 12; i++) {
      const { res, next } = await run(signInThrottle, signIn(body))
      expect(next).toHaveBeenCalledWith()
      await finish(res, 200)
    }
    expect([...redis.counters.values()].every((value) => value === 0)).toBe(
      true,
    )
  })

  it("limits one email across IPs at 20", async () => {
    for (let i = 0; i < 20; i++) {
      await failSignIns(1, body, `198.51.100.${i + 1}`)
    }
    const { next } = await run(signInThrottle, signIn(body, "198.51.100.200"))
    expect(errorOf(next)).toBeInstanceOf(MedusaError)
  })

  it("limits one IP across emails at 50", async () => {
    for (let i = 0; i < 50; i++) {
      await failSignIns(1, { email: `user${i}@example.com`, password: "x" })
    }
    const { next } = await run(
      signInThrottle,
      signIn({ email: "fresh@example.com", password: "x" }),
    )
    expect(errorOf(next)).toBeInstanceOf(MedusaError)
  })

  it("ignores X-Forwarded-For without the secret", async () => {
    process.env.STOREFRONT_SERVER_SECRET = SECRET
    try {
      for (let i = 0; i < 10; i++) {
        const { res } = await run(
          signInThrottle,
          signIn(body, "203.0.113.9", { "x-forwarded-for": `198.51.100.${i}` }),
        )
        await finish(res, 401)
      }
      const { next } = await run(
        signInThrottle,
        signIn(body, "203.0.113.9", { "x-forwarded-for": "198.51.100.99" }),
      )
      expect(errorOf(next)).toBeInstanceOf(MedusaError)
    } finally {
      delete process.env.STOREFRONT_SERVER_SECRET
    }
  })

  it("keeps the per-email counter and skips per-IP keys on a storefront defect", async () => {
    process.env.STOREFRONT_SERVER_SECRET = SECRET
    try {
      const headers = { [STOREFRONT_SECRET_HEADER]: SECRET }
      for (let i = 0; i < 20; i++) {
        const { res, next } = await run(
          signInThrottle,
          signIn(body, "10.0.0.5", headers),
        )
        expect(next).toHaveBeenCalledWith()
        await finish(res, 401)
      }
      expect(logger.warn).toHaveBeenCalledTimes(1)
      const keys = [...redis.counters.keys()]
      expect(keys).toEqual([throttleKey("signin-email", "ana@example.com")])

      const { next } = await run(
        signInThrottle,
        signIn(body, "10.0.0.5", headers),
      )
      expect(errorOf(next)).toBeInstanceOf(MedusaError)
    } finally {
      delete process.env.STOREFRONT_SERVER_SECRET
    }
  })

  it("fails closed with the generic answer when Redis is down", async () => {
    setRedisClient(brokenRedis() as unknown as Redis)

    const { next } = await run(signInThrottle, signIn(body))
    const error = errorOf(next)
    expect(error.type).toEqual(MedusaError.Types.UNAUTHORIZED)
    expect(error.message).toEqual("Invalid email or password")
  })

  it("keeps an index of the IP counters so a reset can clear them", async () => {
    await failSignIns(3, body, "198.51.100.1")
    await failSignIns(3, body, "198.51.100.2")
    expect(redis.counters.size).toEqual(5)

    await clearSignInCounters("ana@example.com")

    // Only the two per-IP counters remain: they hold no email.
    expect([...redis.counters.keys()].sort()).toEqual(
      [
        throttleKey("signin-ip", "198.51.100.1"),
        throttleKey("signin-ip", "198.51.100.2"),
      ].sort(),
    )
    expect(redis.sets.size).toEqual(0)
  })

  it("does not break when giving a slot back fails", async () => {
    const { res } = await run(signInThrottle, signIn(body))
    setRedisClient(brokenRedis() as unknown as Redis)
    await expect(finish(res, 200)).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalled()
  })

  it("keeps the slot of a 401 and gives back that of any other answer", async () => {
    const key = throttleKey("signin-ip-email", "203.0.113.9", "ana@example.com")
    const first = await run(signInThrottle, signIn(body))
    expect(redis.counters.get(key)).toEqual(1)
    await finish(first.res, 401)
    expect(redis.counters.get(key)).toEqual(1)

    const second = await run(signInThrottle, signIn(body))
    expect(redis.counters.get(key)).toEqual(2)
    await finish(second.res, 500)
    expect(redis.counters.get(key)).toEqual(1)
  })

  it("admits at most 10 of 40 simultaneous attempts, and the refused ones take no slot", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 40 }, () => run(signInThrottle, signIn(body))),
    )
    const admitted = attempts.filter(
      ({ next }) => next.mock.calls[0]?.[0] === undefined,
    )
    expect(admitted).toHaveLength(10)
    for (const { next } of attempts.filter((a) => !admitted.includes(a))) {
      expect(errorOf(next).message).toEqual("Invalid email or password")
    }
    expect(
      redis.counters.get(
        throttleKey("signin-ip-email", "203.0.113.9", "ana@example.com"),
      ),
    ).toEqual(10)
    expect(
      redis.counters.get(throttleKey("signin-email", "ana@example.com")),
    ).toEqual(10)
  })

  it("takes the slots back when indexing the counter fails", async () => {
    const client = redis.client
    client.sadd.mockRejectedValueOnce(new Error("down"))
    const { next } = await run(signInThrottle, signIn(body))
    expect(errorOf(next).message).toEqual("Invalid email or password")
    expect([...redis.counters.values()].every((value) => value === 0)).toBe(
      true,
    )
  })
})

describe("indexSignInCounter", () => {
  it("indexes only attempts that have both an IP and an email", async () => {
    await indexSignInCounter("a@example.com", null)
    await indexSignInCounter(null, "198.51.100.1")
    expect(redis.client.sadd).not.toHaveBeenCalled()

    await indexSignInCounter("a@example.com", "198.51.100.1")
    expect(redis.client.sadd).toHaveBeenCalledWith(
      throttleKey("signin-ip-index", "a@example.com"),
      throttleKey("signin-ip-email", "198.51.100.1", "a@example.com"),
    )
  })
})

describe("resetRequestThrottle (M5)", () => {
  const reset = (identifier: unknown, ip = "203.0.113.9") =>
    makeReq({ body: { identifier }, ip })

  it("lets 3 requests per email through and answers the 4th with core's 201 without calling core", async () => {
    for (let i = 0; i < 3; i++) {
      const { next, res } = await run(resetRequestThrottle, reset("a@x.com"))
      expect(next).toHaveBeenCalledWith()
      expect(res.sendStatus).not.toHaveBeenCalled()
    }
    const { next, res } = await run(resetRequestThrottle, reset(" A@X.com "))
    expect(next).not.toHaveBeenCalled()
    expect(res.sendStatus).toHaveBeenCalledWith(201)
  })

  it("limits one IP across emails at 30", async () => {
    for (let i = 0; i < 30; i++) {
      const { next } = await run(resetRequestThrottle, reset(`u${i}@x.com`))
      expect(next).toHaveBeenCalledWith()
    }
    const { next, res } = await run(resetRequestThrottle, reset("new@x.com"))
    expect(next).not.toHaveBeenCalled()
    expect(res.sendStatus).toHaveBeenCalledWith(201)
  })

  it("answers 201 without calling core when Redis is down", async () => {
    setRedisClient(brokenRedis() as unknown as Redis)
    const { next, res } = await run(resetRequestThrottle, reset("a@x.com"))
    expect(next).not.toHaveBeenCalled()
    expect(res.sendStatus).toHaveBeenCalledWith(201)
  })

  it("leaves a body without an identifier to core's validation", async () => {
    const { next } = await run(resetRequestThrottle, makeReq({ body: {} }))
    expect(next).toHaveBeenCalledWith()
  })
})

describe("registrationThrottle (M7)", () => {
  it("answers 429 from the 11th attempt on one IP, counting every attempt", async () => {
    for (let i = 0; i < 10; i++) {
      const { next } = await run(registrationThrottle, makeReq({}))
      expect(next).toHaveBeenCalledWith()
    }
    const { next, res } = await run(registrationThrottle, makeReq({}))
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith({
      type: "too_many_requests",
      message: "Too many requests. Try again later.",
    })
  })

  it("counts another IP separately", async () => {
    for (let i = 0; i < 10; i++) {
      await run(registrationThrottle, makeReq({}))
    }
    const { next } = await run(
      registrationThrottle,
      makeReq({ ip: "198.51.100.1" }),
    )
    expect(next).toHaveBeenCalledWith()
  })

  it("answers 429 when Redis is down", async () => {
    setRedisClient(brokenRedis() as unknown as Redis)
    const { next, res } = await run(registrationThrottle, makeReq({}))
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
  })
})

describe("verificationRequestThrottle", () => {
  it("answers 429 from the 11th request per IP and when Redis is down", async () => {
    for (let i = 0; i < 10; i++) {
      const { next } = await run(verificationRequestThrottle, makeReq({}))
      expect(next).toHaveBeenCalledWith()
    }
    const over = await run(verificationRequestThrottle, makeReq({}))
    expect(over.res.status).toHaveBeenCalledWith(429)

    setRedisClient(brokenRedis() as unknown as Redis)
    const down = await run(verificationRequestThrottle, makeReq({}))
    expect(down.res.status).toHaveBeenCalledWith(429)
  })
})

describe("verificationOwnerGuard (L7 defect)", () => {
  const guard = (
    body: Record<string, unknown>,
    identities: Array<{ entity_id: string }>,
    authIdentityId: string | undefined = "authid_1",
  ) => {
    const listProviderIdentities = jest.fn(async () => identities)
    const req = makeReq({
      body,
      auth_context: authIdentityId
        ? { auth_identity_id: authIdentityId }
        : undefined,
      auth: { listProviderIdentities },
    })
    return { req, listProviderIdentities }
  }

  it("allows the caller's own email, ignoring case and spaces", async () => {
    const { req, listProviderIdentities } = guard(
      { entity_type: "email", entity_id: " Ana@Example.com " },
      [{ entity_id: "ana@example.com" }],
    )
    const { next } = await run(verificationOwnerGuard, req)
    expect(next).toHaveBeenCalledWith()
    expect(listProviderIdentities).toHaveBeenCalledWith(
      { auth_identity_id: "authid_1", provider: "emailpass" },
      { select: ["entity_id"] },
    )
  })

  it("refuses someone else's email with FORBIDDEN", async () => {
    const { req } = guard(
      { entity_type: "email", entity_id: "victim@example.com" },
      [{ entity_id: "ana@example.com" }],
    )
    const { next } = await run(verificationOwnerGuard, req)
    expect(errorOf(next).type).toEqual(MedusaError.Types.FORBIDDEN)
  })

  it("refuses any entity type other than email", async () => {
    const { req } = guard(
      { entity_type: "phone", entity_id: "ana@example.com" },
      [{ entity_id: "ana@example.com" }],
    )
    const { next } = await run(verificationOwnerGuard, req)
    expect(errorOf(next).type).toEqual(MedusaError.Types.FORBIDDEN)
  })

  it("refuses a caller without an auth identity", async () => {
    const { req } = guard(
      { entity_type: "email", entity_id: "ana@example.com" },
      [],
      undefined,
    )
    const { next } = await run(verificationOwnerGuard, req)
    expect(errorOf(next).type).toEqual(MedusaError.Types.FORBIDDEN)
  })

  it("passes a lookup failure on as an error instead of allowing", async () => {
    const req = makeReq({
      body: { entity_type: "email", entity_id: "ana@example.com" },
      auth_context: { auth_identity_id: "authid_1" },
      auth: {
        listProviderIdentities: jest.fn(async () => {
          throw new Error("db down")
        }),
      },
    })
    const { next } = await run(verificationOwnerGuard, req)
    expect(errorOf(next).message).toEqual("db down")
  })
})

describe("completeResetCleanup (M3, ADR 0004 point 8)", () => {
  const resetReq = (customerId: string | undefined = "cus_1") =>
    makeReq({
      config: { redisPrefix: "pfx:" },
      auth: {
        retrieveAuthIdentity: jest.fn(async () => ({
          app_metadata: customerId ? { customer_id: customerId } : {},
        })),
      },
    })

  // Core sets `auth_context` after our middleware ran (validateToken).
  const withAuthContext = (req: never) => {
    ;(req as { auth_context?: unknown }).auth_context = {
      actor_id: "ana@example.com",
      auth_identity_id: "authid_1",
    }
    return req
  }

  it("clears the email's counters and revokes the customer's sessions before the response is sent", async () => {
    await failSignIns(
      1,
      { email: "ana@example.com", password: "x" },
      "198.51.100.1",
    )
    const req = resetReq()
    const res = makeRes()
    const originalJson = res.json
    const { next } = await run(completeResetCleanup, req, res)
    expect(next).toHaveBeenCalledWith()
    withAuthContext(req)

    res.status(200).json({ success: true })
    expect(originalJson).not.toHaveBeenCalled()
    await new Promise((resolve) => setImmediate(resolve))

    expect([...redis.counters.keys()]).toEqual([
      throttleKey("signin-ip", "198.51.100.1"),
    ])
    expect(revokeCustomerSessions).toHaveBeenCalledWith("cus_1", "pfx:")
    expect(originalJson).toHaveBeenCalledWith({ success: true })
  })

  it("does nothing on a failed update", async () => {
    await failSignIns(
      1,
      { email: "ana@example.com", password: "x" },
      "198.51.100.1",
    )
    const req = resetReq()
    const res = makeRes()
    const originalJson = res.json
    await run(completeResetCleanup, req, res)
    withAuthContext(req)

    res.status(401).json({ message: "Invalid token" })
    await new Promise((resolve) => setImmediate(resolve))

    expect(redis.counters.size).toEqual(3)
    expect(revokeCustomerSessions).not.toHaveBeenCalled()
    expect(originalJson).toHaveBeenCalledWith({ message: "Invalid token" })
  })

  it("still answers, and logs, when the cleanup fails", async () => {
    ;(revokeCustomerSessions as jest.Mock).mockRejectedValueOnce(
      new Error("redis down"),
    )
    const req = resetReq()
    const res = makeRes()
    const originalJson = res.json
    await run(completeResetCleanup, req, res)
    withAuthContext(req)

    res.status(200).json({ success: true })
    await new Promise((resolve) => setImmediate(resolve))

    expect(logger.error).toHaveBeenCalled()
    expect(originalJson).toHaveBeenCalledWith({ success: true })
  })
})

describe("authThrottleRoutes", () => {
  it("registers literal matchers for the five routes", () => {
    expect(
      authThrottleRoutes.map((route) => [route.method, route.matcher]),
    ).toEqual([
      [["POST"], "/auth/customer/emailpass"],
      [["POST"], "/auth/customer/emailpass/reset-password"],
      [["POST"], "/auth/customer/emailpass/register"],
      [["POST"], "/auth/customer/emailpass/update"],
      [["POST"], "/auth/verification/request"],
    ])
    for (const route of authThrottleRoutes) {
      expect(String(route.matcher)).not.toMatch(/[:*()]/)
    }
  })

  it("runs the owner guard after the throttle on the verification route", () => {
    const route = authThrottleRoutes.find(
      (candidate) => candidate.matcher === "/auth/verification/request",
    )
    expect(route?.middlewares).toEqual([
      verificationRequestThrottle,
      verificationOwnerGuard,
    ])
  })
})
