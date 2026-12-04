import { Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createUsersWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ADMIN_SESSION_TTL_MS, SESSION_TTL_MS } from "../../src/config/redis"
import { redisInteger } from "../support/redis-command"
import { verifyCustomerEmail } from "../support/verify-customer"

jest.setTimeout(120 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here. Jest gives each test file its own copy of process.env.
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
process.env.REDIS_URL = REDIS_URL

const EMAIL = "session-probe@example.com"
const PASSWORD = "session-probe-password"
const SESSION_TTL_SECONDS = SESSION_TTL_MS / 1000
const ADMIN_EMAIL = "admin-session-probe@example.com"
const ADMIN_PASSWORD = "admin-session-probe-password"
const ADMIN_TTL_SECONDS = ADMIN_SESSION_TTL_MS / 1000

// express-session signs the id: "s%3A<id>.<signature>".
const sessionIdFrom = (setCookie: string[]): string => {
  const cookie = setCookie.find((value) => value.startsWith("connect.sid="))
  if (!cookie) {
    throw new Error("No connect.sid cookie in the response")
  }
  const value = decodeURIComponent(cookie.split(";")[0].split("=")[1])
  return value.slice(2, value.lastIndexOf("."))
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("customer session store (ADR 0004 points 2–4)", () => {
      it("keeps the session in Redis for 7 days and destroys it on logout", async () => {
        const {
          result: [apiKey],
        } = await createApiKeysWorkflow(getContainer()).run({
          input: {
            api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
          },
        })

        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email: EMAIL, password: PASSWORD },
        )
        await api.post(
          "/store/customers",
          { email: EMAIL },
          {
            headers: {
              authorization: `Bearer ${registration.data.token}`,
              "x-publishable-api-key": apiKey.token,
            },
          },
        )
        await verifyCustomerEmail(getContainer(), EMAIL)
        const login = await api.post("/auth/customer/emailpass", {
          email: EMAIL,
          password: PASSWORD,
        })

        const session = await api.post(
          "/auth/session",
          {},
          { headers: { authorization: `Bearer ${login.data.token}` } },
        )
        const key = `sess:${sessionIdFrom(session.headers["set-cookie"])}`

        expect(session.status).toEqual(200)
        expect(await redisInteger(REDIS_URL, "EXISTS", key)).toEqual(1)
        const ttl = await redisInteger(REDIS_URL, "TTL", key)
        expect(ttl).toBeGreaterThan(SESSION_TTL_SECONDS - 60)
        expect(ttl).toBeLessThanOrEqual(SESSION_TTL_SECONDS)

        const cookie = session.headers["set-cookie"]
          .map((value: string) => value.split(";")[0])
          .join("; ")
        const logout = await api.delete("/auth/session", {
          headers: { cookie },
        })

        expect(logout.status).toEqual(200)
        expect(await redisInteger(REDIS_URL, "EXISTS", key)).toEqual(0)
      })

      it("keeps an admin session in Redis for 10 hours (R1-001, owner decision 2026-11-30)", async () => {
        const container = getContainer()
        await createUsersWorkflow(container).run({
          input: { users: [{ email: ADMIN_EMAIL }] },
        })
        const [user] = await container
          .resolve(Modules.USER)
          .listUsers({ email: ADMIN_EMAIL })
        const authModule = container.resolve(Modules.AUTH)
        const { authIdentity, error } = await authModule.register("emailpass", {
          body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
        } as never)
        if (error || !authIdentity) {
          throw new Error(`Could not register the admin identity: ${error}`)
        }
        await authModule.updateAuthIdentities({
          id: authIdentity.id,
          app_metadata: { user_id: user.id },
        })

        const login = await api.post("/auth/user/emailpass", {
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
        })
        const session = await api.post(
          "/auth/session",
          {},
          { headers: { authorization: `Bearer ${login.data.token}` } },
        )
        const setCookie: string[] = session.headers["set-cookie"]
        const key = `sess:${sessionIdFrom(setCookie)}`

        expect(session.status).toEqual(200)
        const ttl = await redisInteger(REDIS_URL, "TTL", key)
        expect(ttl).toBeGreaterThan(ADMIN_TTL_SECONDS - 60)
        expect(ttl).toBeLessThanOrEqual(ADMIN_TTL_SECONDS)

        const cookie = setCookie.find((value) =>
          value.startsWith("connect.sid="),
        )
        const expires = /Expires=([^;]+)/i.exec(cookie ?? "")?.[1]
        const cookieSeconds = (Date.parse(expires ?? "") - Date.now()) / 1000
        expect(cookieSeconds).toBeGreaterThan(ADMIN_TTL_SECONDS - 60)
        expect(cookieSeconds).toBeLessThanOrEqual(ADMIN_TTL_SECONDS + 1)
      })
    })
  },
})
