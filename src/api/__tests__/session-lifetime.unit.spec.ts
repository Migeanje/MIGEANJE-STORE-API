import { ADMIN_SESSION_TTL_MS, SESSION_TTL_MS } from "../../config/redis"
import { applySessionLifetime, sessionTtlMs } from "../session-lifetime"

const run = (authContext: unknown) => {
  const req = {
    auth_context: authContext,
    session: { cookie: { maxAge: SESSION_TTL_MS } },
  }
  const next = jest.fn()
  applySessionLifetime(req as never, {} as never, next)
  return { maxAge: req.session.cookie.maxAge, next }
}

describe("sessionTtlMs (ADR 0004 point 3, R1-001)", () => {
  it("gives admin sessions 10 hours and customer sessions 7 days", () => {
    expect(ADMIN_SESSION_TTL_MS).toEqual(10 * 60 * 60 * 1000)
    expect(sessionTtlMs("user")).toEqual(ADMIN_SESSION_TTL_MS)
    expect(sessionTtlMs("customer")).toEqual(SESSION_TTL_MS)
  })

  it("never lengthens a session for an unknown actor type", () => {
    expect(sessionTtlMs(undefined)).toEqual(ADMIN_SESSION_TTL_MS)
    expect(sessionTtlMs("something-else")).toEqual(ADMIN_SESSION_TTL_MS)
  })
})

describe("applySessionLifetime", () => {
  it("shortens the cookie of an admin session and continues", () => {
    const { maxAge, next } = run({ actor_type: "user" })

    expect(maxAge).toEqual(ADMIN_SESSION_TTL_MS)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("keeps 7 days for a customer", () => {
    expect(run({ actor_type: "customer" }).maxAge).toEqual(SESSION_TTL_MS)
  })

  it("falls back to the short lifetime without an auth context", () => {
    expect(run(undefined).maxAge).toEqual(ADMIN_SESSION_TTL_MS)
  })
})
