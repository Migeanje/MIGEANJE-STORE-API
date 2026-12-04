import { Modules } from "@medusajs/framework/utils"
import { createApiKeysWorkflow } from "@medusajs/medusa/core-flows"
import {
  medusaIntegrationTestRunner,
  TestEventUtils,
} from "@medusajs/test-utils"
import Redis from "ioredis"
import { setRedisClient } from "../../src/lib/redis-client"
import { throttleKey } from "../../src/lib/throttle"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here. Jest gives each test file its own copy of process.env.
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
process.env.REDIS_URL = REDIS_URL
process.env.STOREFRONT_SERVER_SECRET = "auth-throttle-test-secret"
process.env.RESEND_API_KEY = "re_test_key_not_real"
process.env.RESEND_FROM = "Migeanje <no-reply@example.com>"
process.env.STOREFRONT_URL = "https://tienda.example.com"

// The real Resend provider runs; only its HTTP call is answered here.
const sent: Array<{ to: string[]; text: string }> = []
const realFetch = global.fetch
global.fetch = (async (input: unknown, init?: RequestInit) => {
  if (String(input) !== "https://api.resend.com/emails") {
    return realFetch(input as never, init)
  }
  sent.push(JSON.parse(String(init?.body)))
  return new Response(JSON.stringify({ id: `re_${sent.length}` }), {
    status: 200,
  })
}) as typeof fetch

const SECRET_HEADER = { "x-storefront-secret": "auth-throttle-test-secret" }
const PASSWORD = "auth-throttle-password"
const NEW_PASSWORD = "auth-throttle-new-password"
const WRONG = "definitely-wrong-password"
const STATUS_ANY = { validateStatus: () => true }

// The addresses the tests may have counted: forwarded ones and the socket's.
const SOCKET_IPS = ["127.0.0.1", "::1"]
// Forwarded addresses are unique per run, so a second run of this spec (the
// whole HTTP suite includes it) cannot share or flush these counters.
const RUN_A = 1 + Math.floor(Math.random() * 250)
const RUN_B = 1 + Math.floor(Math.random() * 250)
const ipN = (n: number) => `10.${RUN_A}.${RUN_B}.${n}`

const bearer = (token: string, extra: Record<string, string> = {}) => ({
  headers: { authorization: `Bearer ${token}`, ...extra },
  validateStatus: () => true,
})

const cookieOf = (response: { headers: Record<string, unknown> }): string =>
  ((response.headers["set-cookie"] as string[]) ?? [])
    .map((value) => value.split(";")[0])
    .join("; ")

const queryParam = (text: string, name: string): string => {
  const match = new RegExp(`[?&]${name}=([^&\\s]+)`).exec(text)
  if (!match) {
    throw new Error(`No ${name} in the email text`)
  }
  return decodeURIComponent(match[1])
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("auth throttles (ADR 0004 point 8, ADR 0009 M3–M8)", () => {
      let redis: Redis
      let publishableKey: string
      let counter = 0
      let registrations = 0
      let emails: string[] = []

      const eventBus = () => getContainer().resolve(Modules.EVENT_BUS)
      const authService = () => getContainer().resolve(Modules.AUTH)

      // Emails are unique per test; the counters of this test are deleted
      // afterwards, never the whole `throttle:*` space.
      const freshEmail = (label: string) => {
        counter += 1
        const email = `${label}-${Date.now()}-${counter}@example.com`
        emails.push(email)
        return email
      }

      const forwarded = (ip: string) => ({
        ...SECRET_HEADER,
        "x-forwarded-for": ip,
      })

      const login = (
        email: string,
        password: string,
        headers: Record<string, string> = {},
      ) =>
        api.post(
          "/auth/customer/emailpass",
          { email, password },
          { headers, validateStatus: () => true },
        )

      const me = (cookie: string) =>
        api.get("/store/customers/me", {
          headers: { cookie, "x-publishable-api-key": publishableKey },
          validateStatus: () => true,
        })

      const failTimes = async (
        times: number,
        email: string,
        headers: Record<string, string> = {},
      ) => {
        for (let i = 0; i < times; i++) {
          const response = await login(email, WRONG, headers)
          expect(response.status).toEqual(401)
        }
      }

      // Registers and creates the customer with the registration token (D6).
      // Sign-in then answers `verification_required` until the email is verified.
      const createPendingCustomer = async (email: string) => {
        // A fresh forwarded address each time keeps these registrations out of
        // the socket address's registration counter.
        registrations += 1
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email, password: PASSWORD },
          { headers: forwarded(ipN(100 + (registrations % 100))) },
        )
        const created = await api.post(
          "/store/customers",
          { email },
          bearer(registration.data.token, {
            "x-publishable-api-key": publishableKey,
          }),
        )
        expect(created.status).toEqual(200)
      }

      // The same, then verifies the email through the auth module, so sign-in
      // answers a token with an actor.
      const createVerifiedCustomer = async (email: string) => {
        await createPendingCustomer(email)
        const [provider] = await authService().listProviderIdentities({
          entity_id: email,
          provider: "emailpass",
        })
        const verification = await authService().requestAuthVerification({
          auth_identity_id: provider.auth_identity_id as string,
          entity_id: email,
          entity_type: "email",
          code_provider: "token",
        })
        await authService().confirmAuthVerification({
          auth_identity_id: provider.auth_identity_id as string,
          code: verification.code as string,
        })
      }

      const openSession = async (email: string, headers = {}) => {
        const signIn = await login(email, PASSWORD, headers)
        expect(signIn.status).toEqual(200)
        expect(signIn.data.verification_required).toBeUndefined()
        const session = await api.post(
          "/auth/session",
          {},
          bearer(signIn.data.token),
        )
        expect(session.status).toEqual(200)
        return cookieOf(session)
      }

      const requestReset = async (
        identifier: string,
        headers: Record<string, string> = {},
        waitForEmail = true,
      ) => {
        const delivered = waitForEmail
          ? TestEventUtils.waitSubscribersExecution(
              "auth.password_reset",
              eventBus(),
            )
          : undefined
        const response = await api.post(
          "/auth/customer/emailpass/reset-password",
          { identifier },
          { headers, validateStatus: () => true },
        )
        await delivered
        return response
      }

      beforeAll(() => {
        redis = new Redis(REDIS_URL)
      })

      afterAll(async () => {
        await redis.quit()
      })

      beforeEach(async () => {
        emails = []
        sent.length = 0
        await flushOwnCounters()
        const {
          result: [apiKey],
        } = await createApiKeysWorkflow(getContainer()).run({
          input: {
            api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
          },
        })
        publishableKey = apiKey.token
      })

      // Other specs register from the same socket address, so these counters
      // can exist before a test starts as well as after it.
      const flushOwnCounters = async () => {
        const ips = [
          ...SOCKET_IPS,
          ...Array.from({ length: 256 }, (_, n) => ipN(n)),
        ]
        const keys: string[] = []
        for (const ip of ips) {
          for (const name of [
            "signin-ip",
            "register-ip",
            "reset-ip",
            "verification-ip",
          ]) {
            keys.push(throttleKey(name, ip))
          }
        }
        for (const email of emails) {
          keys.push(
            throttleKey("signin-email", email),
            throttleKey("signin-ip-index", email),
            throttleKey("reset-email", email),
          )
          for (const ip of ips) {
            keys.push(throttleKey("signin-ip-email", ip, email))
          }
        }
        await redis.del(...keys)
      }

      afterEach(async () => {
        setRedisClient(null)
        await flushOwnCounters()
      })

      it("refuses the right password after 10 failures from one IP and email, with core's wrong-password answer", async () => {
        const email = freshEmail("ipemail")
        await createVerifiedCustomer(email)
        const headers = forwarded(ipN(10))

        const wrong = await login(email, WRONG, headers)
        await failTimes(9, email, headers)
        const refused = await login(email, PASSWORD, headers)

        expect(refused.status).toEqual(wrong.status)
        expect(refused.data).toEqual(wrong.data)
        expect(refused.data.message).toEqual("Invalid email or password")

        const otherIp = await login(email, PASSWORD, forwarded(ipN(11)))
        expect(otherIp.status).toEqual(200)
      })

      it("answers an unknown email exactly as a known one once throttled", async () => {
        const known = freshEmail("known")
        await createVerifiedCustomer(known)
        const unknown = freshEmail("unknown")
        const headers = forwarded(ipN(12))

        await failTimes(10, known, headers)
        await failTimes(10, unknown, headers)
        const a = await login(known, PASSWORD, headers)
        const b = await login(unknown, PASSWORD, headers)

        expect(b.status).toEqual(a.status)
        expect(b.data).toEqual(a.data)
      })

      it("does not count a verification_required 200 as a failure", async () => {
        const email = freshEmail("pending")
        await createPendingCustomer(email)
        const headers = forwarded(ipN(13))

        for (let i = 0; i < 12; i++) {
          const response = await login(email, PASSWORD, headers)
          expect(response.status).toEqual(200)
          expect(response.data.verification_required).toEqual(true)
        }
        // Each attempt reserved a slot and gave it back: the counter reads 0.
        expect(
          (await redis.get(throttleKey("signin-ip-email", ipN(13), email))) ??
            "0",
        ).toEqual("0")
      })

      it("limits one email at 20 failures across forwarded IPs", async () => {
        const email = freshEmail("peremail")
        await createVerifiedCustomer(email)

        for (const ip of [20, 21, 22, 23]) {
          await failTimes(5, email, forwarded(ipN(ip)))
        }
        const refused = await login(email, PASSWORD, forwarded(ipN(24)))

        expect(refused.status).toEqual(401)
        expect(refused.data.message).toEqual("Invalid email or password")
      })

      it("limits one IP at 50 failures across emails", async () => {
        const target = freshEmail("perip")
        await createVerifiedCustomer(target)
        const headers = forwarded(ipN(30))

        for (let i = 0; i < 50; i++) {
          const response = await login(freshEmail("noone"), WRONG, headers)
          expect(response.status).toEqual(401)
        }
        const refused = await login(target, PASSWORD, headers)
        expect(refused.status).toEqual(401)

        const otherIp = await login(target, PASSWORD, forwarded(ipN(31)))
        expect(otherIp.status).toEqual(200)
      })

      it("lets at most 10 of 40 concurrent wrong passwords reach core, then refuses the right one (no check-then-count race)", async () => {
        const email = freshEmail("burst")
        await createVerifiedCustomer(email)
        const headers = forwarded(ipN(35))
        const authenticate = jest.spyOn(authService(), "authenticate")

        try {
          const answers = await Promise.all(
            Array.from({ length: 40 }, () => login(email, WRONG, headers)),
          )
          for (const answer of answers) {
            expect(answer.status).toEqual(401)
            expect(answer.data.message).toEqual("Invalid email or password")
          }
          expect(authenticate.mock.calls.length).toBeLessThanOrEqual(10)
          expect(
            await redis.get(throttleKey("signin-ip-email", ipN(35), email)),
          ).toEqual("10")

          const refused = await login(email, PASSWORD, headers)
          expect(refused.status).toEqual(401)
          expect(authenticate.mock.calls.length).toBeLessThanOrEqual(10)
        } finally {
          authenticate.mockRestore()
        }
      })

      it("ignores a spoofed X-Forwarded-For without the secret and counts the socket address", async () => {
        const email = freshEmail("spoof")
        await createVerifiedCustomer(email)

        for (let i = 0; i < 10; i++) {
          const response = await login(email, WRONG, {
            "x-forwarded-for": ipN(40 + i),
          })
          expect(response.status).toEqual(401)
        }
        const refused = await login(email, PASSWORD, {
          "x-forwarded-for": ipN(60),
        })
        expect(refused.status).toEqual(401)
        expect(refused.data.message).toEqual("Invalid email or password")
      })

      it("skips per-IP counting when the storefront sends its secret without a forwarded IP", async () => {
        const email = freshEmail("defect")
        await createVerifiedCustomer(email)

        await failTimes(12, email, SECRET_HEADER)
        // Per IP+email would refuse here; only the per-email counter (20) applies.
        const stillAllowed = await login(email, PASSWORD, SECRET_HEADER)
        expect(stillAllowed.status).toEqual(200)
        for (const ip of SOCKET_IPS) {
          expect(await redis.exists(throttleKey("signin-ip", ip))).toEqual(0)
          expect(
            await redis.exists(throttleKey("signin-ip-email", ip, email)),
          ).toEqual(0)
        }

        await failTimes(8, email, SECRET_HEADER)
        const refused = await login(email, PASSWORD, SECRET_HEADER)
        expect(refused.status).toEqual(401)
      })

      it("answers the same 201 to the 4th reset request and sends no email for it", async () => {
        const email = freshEmail("reset")
        await createVerifiedCustomer(email)
        const headers = forwarded(ipN(50))

        const first = await requestReset(email, headers)
        await requestReset(email, headers)
        await requestReset(email, headers)
        expect(sent).toHaveLength(3)

        const fourth = await requestReset(email, headers, false)
        await new Promise((resolve) => setTimeout(resolve, 1000))

        expect(first.status).toEqual(201)
        expect(fourth.status).toEqual(first.status)
        expect(fourth.data).toEqual(first.data)
        expect(fourth.headers["content-type"]).toEqual(
          first.headers["content-type"],
        )
        expect(sent).toHaveLength(3)
      })

      it("answers 429 to the 11th registration from one IP", async () => {
        const headers = forwarded(ipN(51))
        for (let i = 0; i < 10; i++) {
          const response = await api.post(
            "/auth/customer/emailpass/register",
            { email: freshEmail("reg"), password: PASSWORD },
            { headers, validateStatus: () => true },
          )
          expect(response.status).toEqual(200)
        }
        const eleventh = await api.post(
          "/auth/customer/emailpass/register",
          { email: freshEmail("reg"), password: PASSWORD },
          { headers, validateStatus: () => true },
        )
        expect(eleventh.status).toEqual(429)
        expect(eleventh.data).toEqual({
          type: "too_many_requests",
          message: "Too many requests. Try again later.",
        })

        const otherIp = await api.post(
          "/auth/customer/emailpass/register",
          { email: freshEmail("reg"), password: PASSWORD },
          { headers: forwarded(ipN(52)), validateStatus: () => true },
        )
        expect(otherIp.status).toEqual(200)
      })

      it("refuses a verification request for someone else's email and allows the caller's own", async () => {
        const victim = freshEmail("victim")
        await createVerifiedCustomer(victim)
        const attacker = freshEmail("attacker")
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email: attacker, password: PASSWORD },
        )
        const token = registration.data.token as string

        const foreign = await api.post(
          "/auth/verification/request",
          { entity_id: victim, entity_type: "email" },
          bearer(token),
        )
        expect(foreign.status).toEqual(403)

        const wrongType = await api.post(
          "/auth/verification/request",
          { entity_id: attacker, entity_type: "phone" },
          bearer(token),
        )
        expect(wrongType.status).toEqual(403)

        const own = await api.post(
          "/auth/verification/request",
          { entity_id: attacker.toUpperCase(), entity_type: "email" },
          bearer(token),
        )
        expect(own.status).toEqual(201)
      })

      it("answers 429 to the 11th verification request from one IP", async () => {
        const email = freshEmail("flood")
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email, password: PASSWORD },
        )
        const headers = {
          authorization: `Bearer ${registration.data.token}`,
          ...forwarded(ipN(53)),
        }
        const request = () =>
          api.post(
            "/auth/verification/request",
            { entity_id: email, entity_type: "email" },
            { headers, validateStatus: () => true },
          )
        for (let i = 0; i < 10; i++) {
          expect((await request()).status).toEqual(201)
        }
        expect((await request()).status).toEqual(429)
      })

      it("clears the counters and revokes every session when a reset completes", async () => {
        const email = freshEmail("completed")
        await createVerifiedCustomer(email)
        const headers = forwarded(ipN(54))
        const first = await openSession(email, headers)
        const second = await openSession(email, headers)
        expect((await me(first)).status).toEqual(200)
        expect((await me(second)).status).toEqual(200)

        await failTimes(10, email, headers)
        expect((await login(email, PASSWORD, headers)).status).toEqual(401)

        await requestReset(email, headers)
        const token = queryParam(sent[0].text, "token")
        const updated = await api.post(
          "/auth/customer/emailpass/update",
          { email, password: NEW_PASSWORD },
          bearer(token),
        )
        expect(updated.status).toEqual(200)

        // Revoked before the success answer left: no waiting needed.
        expect((await me(first)).status).toEqual(401)
        expect((await me(second)).status).toEqual(401)
        const fresh = await login(email, NEW_PASSWORD, headers)
        expect(fresh.status).toEqual(200)
        expect(fresh.data.verification_required).toBeUndefined()
        // The fresh sign-in reserved a slot and gave it back after its 200.
        expect(
          (await redis.get(throttleKey("signin-email", email))) ?? "0",
        ).toEqual("0")
      })

      it("keeps the counters and the sessions when the reset update fails", async () => {
        const email = freshEmail("failedreset")
        await createVerifiedCustomer(email)
        const headers = forwarded(ipN(55))
        const cookie = await openSession(email, headers)
        await failTimes(3, email, headers)

        const bad = await api.post(
          "/auth/customer/emailpass/update",
          { email, password: NEW_PASSWORD },
          bearer("not-a-token"),
        )
        expect(bad.status).toEqual(401)

        expect((await me(cookie)).status).toEqual(200)
        expect(
          Number(await redis.get(throttleKey("signin-email", email))),
        ).toEqual(3)
      })

      it("fails closed when Redis is down", async () => {
        const email = freshEmail("down")
        await createVerifiedCustomer(email)
        const wrong = await login(email, WRONG)

        const broken = new Proxy(
          {},
          {
            get: () => async () => {
              throw new Error("connection refused")
            },
          },
        )
        setRedisClient(broken as unknown as Redis)

        const signIn = await login(email, PASSWORD)
        expect(signIn.status).toEqual(401)
        expect(signIn.data).toEqual(wrong.data)

        sent.length = 0
        const reset = await requestReset(email, {}, false)
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect(reset.status).toEqual(201)
        expect(sent).toHaveLength(0)

        const registered = await api.post(
          "/auth/customer/emailpass/register",
          { email: freshEmail("downreg"), password: PASSWORD },
          STATUS_ANY,
        )
        expect(registered.status).toEqual(429)
      })
    })
  },
})
