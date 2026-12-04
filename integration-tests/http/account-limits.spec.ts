import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  generateResetPasswordTokenWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"

jest.setTimeout(120 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here (same pattern as session-redis.spec.ts).
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const LONG_ENOUGH = "correct-horse-battery"

const address = (n: number) => ({
  first_name: "Ana",
  last_name: "Quispe",
  address_1: `Calle ${n}`,
  city: "Lima",
  country_code: "pe",
  postal_code: "150101",
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let publishableKey = ""
    let counter = 0

    const reject = async (promise: Promise<unknown>) =>
      promise.then(
        () => {
          throw new Error("Expected the request to be rejected")
        },
        (error) => error.response,
      )

    beforeAll(async () => {
      const {
        result: [apiKey],
      } = await createApiKeysWorkflow(getContainer()).run({
        input: {
          api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
        },
      })
      publishableKey = apiKey.token
    })

    const nextEmail = () => `limits-${++counter}@example.com`

    // Independent of email verification: when sign-in answers
    // `verification_required`, the identity is verified through the auth
    // module service and the customer signs in again.
    const signUp = async (email: string, password = LONG_ENOUGH) => {
      const registration = await api.post("/auth/customer/emailpass/register", {
        email,
        password,
      })
      await api.post(
        "/store/customers",
        { email },
        {
          headers: {
            authorization: `Bearer ${registration.data.token}`,
            "x-publishable-api-key": publishableKey,
          },
        },
      )
      return signIn(email, password)
    }

    const signIn = async (email: string, password: string) => {
      let login = await api.post("/auth/customer/emailpass", {
        email,
        password,
      })
      if (login.data.verification_required) {
        const auth = getContainer().resolve(Modules.AUTH)
        const [identity] = await auth.listProviderIdentities(
          { entity_id: email, provider: "emailpass" },
          { select: ["auth_identity_id"] },
        )
        const verification = await auth.requestAuthVerification({
          entity_id: email,
          auth_identity_id: identity.auth_identity_id as string,
          entity_type: "email",
          code_provider: "token",
        })
        await auth.confirmAuthVerification({
          auth_identity_id: identity.auth_identity_id as string,
          code: verification.code as string,
          code_provider: "token",
        })
        login = await api.post("/auth/customer/emailpass", { email, password })
      }
      return login.data.token as string
    }

    const headers = (token: string) => ({
      headers: {
        authorization: `Bearer ${token}`,
        "x-publishable-api-key": publishableKey,
      },
    })

    describe("password length on register (ADR 0004 point 9, M9)", () => {
      it.each([
        [7, 400],
        [129, 400],
      ])("rejects a %i-character password", async (length, status) => {
        const response = await reject(
          api.post("/auth/customer/emailpass/register", {
            email: nextEmail(),
            password: "a".repeat(length),
          }),
        )

        expect(response.status).toEqual(status)
        expect(response.data.type).toEqual("invalid_data")
        expect(response.data.message).toEqual(
          "Password must be between 8 and 128 characters",
        )
      })

      it.each([8, 128])("accepts a %i-character password", async (length) => {
        const response = await api.post("/auth/customer/emailpass/register", {
          email: nextEmail(),
          password: "a".repeat(length),
        })

        expect(response.status).toEqual(200)
        expect(typeof response.data.token).toEqual("string")
      })

      it("rejects a registration without a string password", async () => {
        const response = await reject(
          api.post("/auth/customer/emailpass/register", {
            email: nextEmail(),
            password: 12345678,
          }),
        )

        expect(response.status).toEqual(400)
        expect(response.data.type).toEqual("invalid_data")
      })
    })

    describe("password length on update (reset token stays usable)", () => {
      it("rejects a short password without burning the reset token", async () => {
        const email = nextEmail()
        await signUp(email)
        const { http } = getContainer().resolve(
          ContainerRegistrationKeys.CONFIG_MODULE,
        ).projectConfig
        const { result: token } = await generateResetPasswordTokenWorkflow(
          getContainer(),
        ).run({
          input: {
            entityId: email,
            actorType: "customer",
            provider: "emailpass",
            secret: http.jwtSecret as string,
            jwtOptions: http.jwtOptions,
          },
        })
        const auth = { headers: { authorization: `Bearer ${token}` } }

        const tooShort = await reject(
          api.post(
            "/auth/customer/emailpass/update",
            { email, password: "short" },
            auth,
          ),
        )
        const tooLong = await reject(
          api.post(
            "/auth/customer/emailpass/update",
            { email, password: "a".repeat(129) },
            auth,
          ),
        )
        // The same token still works: the length check ran before core's
        // `validateToken` consumed it.
        const valid = await api.post(
          "/auth/customer/emailpass/update",
          { email, password: "a-brand-new-password" },
          auth,
        )
        const reused = await reject(
          api.post(
            "/auth/customer/emailpass/update",
            { email, password: "another-new-password" },
            auth,
          ),
        )

        expect(tooShort.status).toEqual(400)
        expect(tooShort.data.type).toEqual("invalid_data")
        expect(tooLong.status).toEqual(400)
        expect(valid.status).toEqual(200)
        expect(valid.data).toEqual({ success: true })
        expect(reused.status).toEqual(401)
        expect(await signIn(email, "a-brand-new-password")).toEqual(
          expect.any(String),
        )
      })
    })

    describe("addresses per customer (ADR 0004 point 9, M9)", () => {
      it("answers 401 to an unauthenticated request (core authenticates first)", async () => {
        const response = await reject(
          api.post("/store/customers/me/addresses", address(1), {
            headers: { "x-publishable-api-key": publishableKey },
          }),
        )

        expect(response.status).toEqual(401)
      })

      it("accepts the 10th address and rejects the 11th", async () => {
        const token = await signUp(nextEmail())

        for (let n = 1; n <= 10; n++) {
          const response = await api.post(
            "/store/customers/me/addresses",
            address(n),
            headers(token),
          )
          expect(response.status).toEqual(200)
        }
        const eleventh = await reject(
          api.post(
            "/store/customers/me/addresses",
            address(11),
            headers(token),
          ),
        )
        const listed = await api.get(
          "/store/customers/me/addresses",
          headers(token),
        )

        expect(eleventh.status).toEqual(400)
        expect(eleventh.data.type).toEqual("invalid_data")
        expect(eleventh.data.message).toEqual(
          "A customer can have at most 10 addresses",
        )
        expect(listed.data.addresses).toHaveLength(10)
      })

      it("leaves a customer under the limit unaffected by another's full book", async () => {
        const token = await signUp(nextEmail())

        const response = await api.post(
          "/store/customers/me/addresses",
          address(1),
          headers(token),
        )

        expect(response.status).toEqual(200)
        expect(response.data.customer.addresses).toHaveLength(1)
      })
    })
  },
})
