import http from "node:http"
import { createApiKeysWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { verifyCustomerEmail } from "../support/verify-customer"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here (same pattern as account-limits.spec.ts).
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const PASSWORD = "route-bypass-password"
const ENCODED_MESSAGE =
  "The request path must not percent-encode unreserved characters"
const AUTH_MESSAGE =
  "The /auth path may only contain letters, digits, '-', '_' and '/'"
const PASSWORD_MESSAGE = "Password must be between 8 and 128 characters"

/**
 * Review finding (lens risk, CRITICAL): the project middlewares match literal
 * paths, which Express compares with the raw, undecoded pathname, while core
 * serves the same routes through `:actor_type` / `:auth_provider` params that
 * Express decodes. `/auth/%63ustomer/emailpass/register` therefore reached
 * core without `validatePasswordLength`, the throttles or the ownership guard.
 *
 * `src/api/middleware-routes/route-guards.ts` refuses, before any route, a
 * `/auth` or `/store` path that spells an unreserved character in
 * percent-encoding, so no request core would serve skips our checks.
 */
medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("route spelling cannot skip the project middlewares", () => {
      let publishableKey = ""
      let counter = 0

      const nextEmail = () => `bypass-${Date.now()}-${++counter}@example.com`

      const call = (
        method: "get" | "post",
        path: string,
        body?: unknown,
        headers: Record<string, string> = {},
      ) =>
        method === "get"
          ? api.get(path, { headers, validateStatus: () => true })
          : api.post(path, body, { headers, validateStatus: () => true })

      const store = (token?: string) => ({
        "x-publishable-api-key": publishableKey,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      })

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

      const signUp = async (email: string) => {
        const registration = await api.post(
          "/auth/customer/emailpass/register",
          {
            email,
            password: PASSWORD,
          },
        )
        await api.post(
          "/store/customers",
          { email },
          { headers: store(registration.data.token) },
        )
        await verifyCustomerEmail(getContainer(), email)
        const login = await api.post("/auth/customer/emailpass", {
          email,
          password: PASSWORD,
        })
        return login.data.token as string
      }

      const expectEncodedRefusal = (response: {
        status: number
        data: { type?: string; message?: string }
      }) => {
        expect(response.status).toEqual(400)
        expect(response.data.type).toEqual("invalid_data")
        expect([ENCODED_MESSAGE, AUTH_MESSAGE]).toContain(response.data.message)
      }

      describe("registration and password update (password length)", () => {
        it.each([
          ["actor type", "/auth/%63ustomer/emailpass/register"],
          ["provider", "/auth/customer/%65mailpass/register"],
          ["both, upper case", "/auth/%43ustomer/%45mailpass/register"],
          ["the last segment", "/auth/customer/emailpass/%72egister"],
        ])(
          "refuses a 5-character password when %s is percent-encoded",
          async (_label, path) => {
            const email = nextEmail()
            const response = await call("post", path, {
              email,
              password: "abcde",
            })

            expectEncodedRefusal(response)
            // Nothing was registered through the encoded spelling.
            const retry = await call(
              "post",
              "/auth/customer/emailpass/register",
              {
                email,
                password: PASSWORD,
              },
            )
            expect(retry.status).toEqual(200)
          },
        )

        it("refuses a 129-character password through an encoded update path", async () => {
          const response = await call(
            "post",
            "/auth/%63ustomer/emailpass/update",
            { email: nextEmail(), password: "a".repeat(129) },
            { authorization: "Bearer not-a-real-token" },
          )

          expectEncodedRefusal(response)
        })

        it.each([
          ["the canonical path", "/auth/customer/emailpass/register"],
          ["a trailing slash", "/auth/customer/emailpass/register/"],
          ["upper case", "/AUTH/CUSTOMER/EMAILPASS/REGISTER"],
        ])("keeps checking the length through %s", async (_label, path) => {
          const response = await call("post", path, {
            email: nextEmail(),
            password: "abcde",
          })

          expect(response.status).toEqual(400)
          expect(response.data.message).toEqual(PASSWORD_MESSAGE)
        })
      })

      describe("sign-in, reset request and verification request", () => {
        it("does not authenticate through an encoded sign-in path", async () => {
          const email = nextEmail()
          await signUp(email)

          for (const path of [
            "/auth/%63ustomer/emailpass",
            "/auth/customer/%65mailpass",
            "/auth/customer/emailpass%2E",
          ]) {
            const response = await call("post", path, {
              email,
              password: PASSWORD,
            })
            expect(response.status).toEqual(400)
            expect(response.data.token).toBeUndefined()
          }
          const canonical = await call("post", "/auth/customer/emailpass", {
            email,
            password: PASSWORD,
          })
          expect(canonical.status).toEqual(200)
        })

        it.each([
          "/auth/%63ustomer/emailpass/reset-password",
          "/auth/customer/emailpass/reset%2Dpassword",
        ])("refuses the reset request at %s", async (path) => {
          const response = await call("post", path, {
            identifier: nextEmail(),
          })

          expectEncodedRefusal(response)
        })

        it.each([
          "/auth/%76erification/request",
          "/auth/verification/%72equest",
        ])("refuses the verification request at %s", async (path) => {
          const email = nextEmail()
          const token = await signUp(email)
          const response = await call(
            "post",
            path,
            { entity_type: "email", entity_id: "someone-else@example.com" },
            { authorization: `Bearer ${token}` },
          )

          expectEncodedRefusal(response)
        })

        it("refuses an encoded session path", async () => {
          const email = nextEmail()
          const token = await signUp(email)
          const response = await call("post", "/auth/%73ession", undefined, {
            authorization: `Bearer ${token}`,
          })

          expectEncodedRefusal(response)
        })
      })

      describe("store routes", () => {
        it.each([
          "/store/customers/%6De/addresses",
          "/store/customers/me/%61ddresses",
          "/store/%63ustomers/me/addresses",
        ])("refuses the address creation at %s", async (path) => {
          const token = await signUp(nextEmail())
          const response = await call(
            "post",
            path,
            {
              first_name: "Ana",
              last_name: "Quispe",
              address_1: "Calle 1",
              city: "Lima",
              country_code: "pe",
              postal_code: "150101",
            },
            store(token),
          )

          expectEncodedRefusal(response)
        })

        it.each(["/store/%6Frders/order_01", "/store/orders/order%5F01"])(
          "refuses the order retrieval at %s",
          async (path) => {
            const response = await call("get", path, undefined, store())

            expectEncodedRefusal(response)
          },
        )

        it("refuses an encoded order-tracking path", async () => {
          const response = await call(
            "post",
            "/store/order-%74racking",
            { email: "a@example.com", display_id: 1 },
            store(),
          )

          expectEncodedRefusal(response)
        })
      })

      // axios and URL normalise paths, so the raw probes go through node http.
      const raw = (
        method: "GET" | "POST",
        path: string,
        body?: unknown,
        headers: Record<string, string> = {},
      ) =>
        new Promise<{ status: number; data: Record<string, unknown> }>(
          (resolve, reject) => {
            const base = new URL(api.defaults.baseURL as string)
            const payload = body === undefined ? "" : JSON.stringify(body)
            const request = http.request(
              {
                host: base.hostname,
                port: base.port,
                method,
                path,
                headers: {
                  "content-type": "application/json",
                  "content-length": Buffer.byteLength(payload),
                  ...headers,
                },
              },
              (response) => {
                let text = ""
                response.on("data", (chunk) => {
                  text += chunk
                })
                response.on("end", () => {
                  let data: Record<string, unknown> = {}
                  try {
                    data = JSON.parse(text)
                  } catch {
                    data = { raw: text }
                  }
                  resolve({ status: response.statusCode ?? 0, data })
                })
              },
            )
            request.on("error", reject)
            request.end(payload)
          },
        )

      describe("every other spelling of an /auth path (allow-list)", () => {
        const spellings = [
          ["double encoding", "/auth/%2563ustomer/emailpass/register"],
          ["a path parameter", "/auth/customer;x=y/emailpass/register"],
          ["an encoded NUL", "/auth/customer%00/emailpass/register"],
          ["an encoded accent", "/auth/custom%C3%A9r/emailpass/register"],
          ["a Cyrillic lookalike", "/auth/%D1%81ustomer/emailpass/register"],
          ["a dot", "/auth/customer/emailpass./register"],
        ]

        it.each(spellings)(
          "refuses a 5-character password through %s",
          async (_label, rawPath) => {
            const email = nextEmail()
            const response = await raw("POST", rawPath, {
              email,
              password: "abcde",
            })

            expect(response.status).toEqual(400)
            expect(response.data.token).toBeUndefined()
            // No account exists, so the canonical sign-in finds nothing.
            const signIn = await raw("POST", "/auth/customer/emailpass", {
              email,
              password: "abcde",
            })
            expect(signIn.status).toEqual(401)
          },
        )

        it("answers the allow-list message", async () => {
          const response = await raw(
            "POST",
            "/auth/customer;x=y/emailpass/register",
            { email: nextEmail(), password: "abcde" },
          )

          expect(response.status).toEqual(400)
          expect(response.data.type).toEqual("invalid_data")
          expect(response.data.message).toEqual(AUTH_MESSAGE)
        })

        it("does not let a path parameter reach the update token check", async () => {
          const response = await raw(
            "POST",
            "/auth/customer;x=y/emailpass/update",
            { email: nextEmail(), password: "abcde" },
            { authorization: "Bearer not-a-real-token" },
          )

          expect(response.status).toEqual(400)
          expect(response.data.message).toEqual(AUTH_MESSAGE)
        })

        it.each([
          "/auth/%C1%A3ustomer/emailpass",
          "/auth/%C0%AF/emailpass",
          "/auth/%u006fustomer/emailpass",
        ])(
          "answers 400, not 500, for the overlong sequence %s",
          async (path) => {
            const response = await raw("POST", path, {
              email: nextEmail(),
              password: PASSWORD,
            })

            expect(response.status).toEqual(400)
          },
        )
      })

      describe("/store spellings do not skip the project middlewares", () => {
        it.each([
          ["a path parameter", "/store/customers/me/addresses;x=y"],
          ["an encoded NUL", "/store/customers/me%00/addresses"],
          ["double encoding", "/store/customers/%256de/addresses"],
          ["an encoded accent", "/store/customers/m%C3%A9/addresses"],
        ])("never creates an address through %s", async (_label, path) => {
          const token = await signUp(nextEmail())
          const response = await raw(
            "POST",
            path,
            {
              first_name: "Ana",
              last_name: "Quispe",
              address_1: "Calle 1",
              city: "Lima",
              country_code: "pe",
              postal_code: "150101",
            },
            store(token),
          )

          expect(response.status).not.toEqual(200)
          expect(response.data.customer).toBeUndefined()
        })

        it.each([
          "/store/orders/order_01;x=y",
          "/store/orders/order%2501",
          "/store/orders/order_01%00",
        ])("does not serve the order lookup at %s", async (path) => {
          const response = await raw("GET", path, undefined, store())

          expect(response.status).not.toEqual(200)
          expect(response.data.order).toBeUndefined()
        })

        it.each([
          "/store/order-tracking;x=y",
          "/store/order-tracking%00",
          "/store/order-%2574racking",
        ])("does not serve order tracking at %s", async (path) => {
          const response = await raw(
            "POST",
            path,
            { email: "a@example.com", display_id: 1 },
            store(),
          )

          expect(response.status).not.toEqual(200)
          expect(response.data.order).toBeUndefined()
        })
      })

      describe("what stays allowed", () => {
        it("lets reserved characters stay percent-encoded", async () => {
          const response = await call(
            "get",
            "/store/regions?name=a%20b",
            undefined,
            store(),
          )

          expect(response.status).toEqual(200)
        })

        it("does not look at the query string or unrelated prefixes", async () => {
          const response = await call("get", "/health?x=%61", undefined, {})

          expect(response.status).toEqual(200)
        })
      })
    })
  },
})
