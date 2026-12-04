import { Modules } from "@medusajs/framework/utils"
import { createApiKeysWorkflow } from "@medusajs/medusa/core-flows"
import {
  medusaIntegrationTestRunner,
  TestEventUtils,
} from "@medusajs/test-utils"
import Redis from "ioredis"

jest.setTimeout(120 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here. Jest gives each test file its own copy of process.env.
// Database 7 keeps this file's sessions and throttle counters apart from the
// other HTTP specs that share the local Redis; it is flushed around the suite.
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379/7"
process.env.REDIS_URL = REDIS_URL
process.env.RESEND_API_KEY = "re_test_key_not_real"
process.env.RESEND_FROM = "Migeanje <no-reply@example.com>"
process.env.STOREFRONT_URL = "https://tienda.example.com"

type SentEmail = {
  to: string[]
  subject: string
  html: string
  text: string
  idempotencyKey: string
}

// The real Resend provider runs; only its HTTP call is answered here.
const sent: SentEmail[] = []
const realFetch = global.fetch
global.fetch = (async (input: unknown, init?: RequestInit) => {
  if (String(input) !== "https://api.resend.com/emails") {
    return realFetch(input as never, init)
  }
  const body = JSON.parse(String(init?.body))
  const headers = init?.headers as Record<string, string>
  sent.push({ ...body, idempotencyKey: headers["Idempotency-Key"] })
  return new Response(JSON.stringify({ id: `re_${sent.length}` }), {
    status: 200,
  })
}) as typeof fetch

const EMAIL = "verify-probe@example.com"
const PASSWORD = "verify-probe-password"
const NEW_PASSWORD = "verify-probe-new-password"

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
    describe("customer email verification and reset (ADR 0004 points 5–7)", () => {
      let publishableKey: string
      let registrationToken: string

      const eventBus = () => getContainer().resolve(Modules.EVENT_BUS)
      const authService = () => getContainer().resolve(Modules.AUTH)
      const login = (password = PASSWORD) =>
        api.post(
          "/auth/customer/emailpass",
          { email: EMAIL, password },
          { validateStatus: () => true },
        )
      const me = (cookie: string) =>
        api.get("/store/customers/me", {
          headers: { cookie, "x-publishable-api-key": publishableKey },
          validateStatus: () => true,
        })

      // The runner empties the database after each test, so every test
      // registers its own account (and creates the customer, D6).
      const redis = new Redis(REDIS_URL)
      beforeAll(async () => {
        await redis.flushdb()
      })
      afterAll(async () => {
        await redis.flushdb()
        await redis.quit()
      })

      beforeEach(async () => {
        sent.length = 0
        await redis.flushdb()
        const {
          result: [apiKey],
        } = await createApiKeysWorkflow(getContainer()).run({
          input: {
            api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
          },
        })
        publishableKey = apiKey.token

        const registration = await api.post(
          "/auth/customer/emailpass/register",
          { email: EMAIL, password: PASSWORD },
        )
        registrationToken = registration.data.token
      })

      const createCustomer = () =>
        api.post(
          "/store/customers",
          { email: EMAIL, first_name: "Ana", last_name: "Prueba" },
          bearer(registrationToken, {
            "x-publishable-api-key": publishableKey,
          }),
        )

      // Requests the code with the actorless sign-in token and returns the
      // code read from the email the subscriber sent.
      const requestCode = async (): Promise<string> => {
        const signIn = await login()
        sent.length = 0
        const delivered = TestEventUtils.waitSubscribersExecution(
          "auth.verification_requested",
          eventBus(),
        )
        const requested = await api.post(
          "/auth/verification/request",
          { entity_id: EMAIL, entity_type: "email" },
          bearer(signIn.data.token),
        )
        await delivered
        expect(requested.status).toEqual(201)
        return queryParam(sent[0].text, "code")
      }

      const confirm = (code: string) =>
        api.post(
          "/auth/verification/confirm",
          { code },
          { validateStatus: () => true },
        )

      it("D6: creates the customer with the registration token while verification is pending, and grants no access", async () => {
        const created = await createCustomer()
        expect(created.status).toEqual(200)
        expect(created.data.customer).toMatchObject({
          email: EMAIL,
          first_name: "Ana",
        })

        const signIn = await login()
        expect(signIn.status).toEqual(200)
        expect(signIn.data.verification_required).toEqual(true)
        expect(signIn.data.token).toEqual(expect.any(String))

        // The registration token opens an actorless session (`actor_id` is
        // empty) that gives no access to customer routes.
        const session = await api.post(
          "/auth/session",
          {},
          bearer(registrationToken),
        )
        expect(session.status).toEqual(200)
        expect(session.data.user.actor_id).toEqual("")
        expect((await me(cookieOf(session))).status).toEqual(401)
      })

      it("verifies the account: sign-in, request, email with the code, confirm, then sign-in opens a session", async () => {
        await createCustomer()
        expect((await login()).data.verification_required).toEqual(true)

        const code = await requestCode()

        expect(sent).toHaveLength(1)
        expect(sent[0].to).toEqual([EMAIL])
        expect(sent[0].subject).toEqual("Confirma tu cuenta en Migeanje")
        expect(sent[0].idempotencyKey).toMatch(/^notification\/noti_/)
        expect(sent[0].text).toContain(
          `https://tienda.example.com/cuenta/verificar?code=${encodeURIComponent(code)}`,
        )

        const [pending] = await authService().listAuthVerifications({
          entity_id: EMAIL,
        })
        expect(pending.verified_at).toBeNull()
        expect((await login()).data.verification_required).toEqual(true)

        const confirmed = await confirm(code)
        expect(confirmed.status).toEqual(200)
        expect(confirmed.data).toMatchObject({
          entity_id: EMAIL,
          entity_type: "email",
        })
        expect(confirmed.data.verified_at).toEqual(expect.any(String))

        const [verified] = await authService().listAuthVerifications({
          entity_id: EMAIL,
        })
        expect(verified.verified_at).toBeInstanceOf(Date)

        const signedIn = await login()
        expect(signedIn.data.verification_required).toBeUndefined()
        const session = await api.post(
          "/auth/session",
          {},
          bearer(signedIn.data.token),
        )
        const profile = await me(cookieOf(session))
        expect(profile.status).toEqual(200)
        expect(profile.data.customer.email).toEqual(EMAIL)

        // A used code cannot be used again.
        expect((await confirm(code)).status).toBeGreaterThanOrEqual(400)
      })

      it("lets a code live 900 seconds: valid just before, expired just after", async () => {
        await createCustomer()
        const ttlMs = 900 * 1000
        const realNow = Date.now.bind(Date)
        const at = (offsetMs: number) =>
          jest.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs)

        const expiredCode = await requestCode()
        const spy = at(ttlMs + 1000)
        const expired = await confirm(expiredCode)
        spy.mockRestore()
        expect(expired.status).toEqual(400)
        expect(expired.data.message).toEqual("Verification code has expired")
        const [stillPending] = await authService().listAuthVerifications({
          entity_id: EMAIL,
        })
        expect(stillPending.verified_at).toBeNull()

        const freshCode = await requestCode()
        const spyBefore = at(ttlMs - 5000)
        const accepted = await confirm(freshCode)
        spyBefore.mockRestore()
        expect(accepted.status).toEqual(200)
      })

      it("emails the reset link and lets the token set a new password", async () => {
        await createCustomer()
        const code = await requestCode()
        await confirm(code)
        sent.length = 0
        const delivered = TestEventUtils.waitSubscribersExecution(
          "auth.password_reset",
          eventBus(),
        )
        const reset = await api.post(
          "/auth/customer/emailpass/reset-password",
          { identifier: EMAIL },
          { validateStatus: () => true },
        )
        await delivered

        expect(reset.status).toEqual(201)
        expect(sent).toHaveLength(1)
        expect(sent[0].to).toEqual([EMAIL])
        expect(sent[0].subject).toEqual("Restablece tu contraseña de Migeanje")
        expect(sent[0].text).toContain(
          "https://tienda.example.com/cuenta/restablecer?token=",
        )
        expect(sent[0].text).toContain("15 minutos")
        const token = queryParam(sent[0].text, "token")

        const updated = await api.post(
          "/auth/customer/emailpass/update",
          { email: EMAIL, password: NEW_PASSWORD },
          bearer(token),
        )
        expect(updated.status).toEqual(200)

        expect((await login()).status).toEqual(401)
        const newLogin = await login(NEW_PASSWORD)
        expect(newLogin.status).toEqual(200)
        expect(newLogin.data.token).toEqual(expect.any(String))

        // The token works once.
        const again = await api.post(
          "/auth/customer/emailpass/update",
          { email: EMAIL, password: PASSWORD },
          bearer(token),
        )
        expect(again.status).toBeGreaterThanOrEqual(400)
      })

      // Proves only that Medusa itself does not revoke sessions: the test
      // calls the service the update route calls (`updateProvider`) and
      // bypasses the route, so our T2b middleware on
      // `POST /auth/customer/emailpass/update` is not exercised. That
      // middleware does revoke them; `auth-throttle.spec.ts` covers it.
      it("SPIKE: Medusa's own password update (the service call, without our route middleware) does not revoke an existing session", async () => {
        await createCustomer()
        await confirm(await requestCode())
        const signedIn = await login()
        const session = await api.post(
          "/auth/session",
          {},
          bearer(signedIn.data.token),
        )
        const cookie = cookieOf(session)
        expect((await me(cookie)).status).toEqual(200)

        const result = await authService().updateProvider("emailpass", {
          entity_id: EMAIL,
          password: NEW_PASSWORD,
        })

        expect(result.success).toEqual(true)
        expect((await login(NEW_PASSWORD)).status).toEqual(200)
        expect((await me(cookie)).status).toEqual(200)
      })

      it("sends no reset email for an unknown address, and still answers 201", async () => {
        const reset = await api.post(
          "/auth/customer/emailpass/reset-password",
          { identifier: "nobody@example.com" },
          { validateStatus: () => true },
        )

        expect(reset.status).toEqual(201)
        expect(sent).toHaveLength(0)
      })
    })
  },
})
