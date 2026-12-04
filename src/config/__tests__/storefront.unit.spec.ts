import { MedusaError } from "@medusajs/framework/utils"
import {
  MIN_STOREFRONT_SECRET_LENGTH,
  STOREFRONT_SECRET_ENV,
  storefrontSetup,
} from "../storefront"

const SECRET = "s".repeat(MIN_STOREFRONT_SECRET_LENGTH)

describe("storefrontSetup (ADR 0004 point 8, contract map C5)", () => {
  it("names the variable `src/lib/client-ip.ts` reads and pins the minimum length", () => {
    expect(STOREFRONT_SECRET_ENV).toEqual("STOREFRONT_SERVER_SECRET")
    expect(MIN_STOREFRONT_SECRET_LENGTH).toEqual(32)
  })

  it("accepts a secret of at least 32 characters in production", () => {
    expect(
      storefrontSetup({
        NODE_ENV: "production",
        STOREFRONT_SERVER_SECRET: SECRET,
      }),
    ).toEqual({ secretConfigured: true })
  })

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["blank", "   "],
    ["31 characters", "s".repeat(31)],
    ["32 spaces", " ".repeat(32)],
  ])("refuses to boot in production when the secret is %s", (_name, secret) => {
    const boot = () =>
      storefrontSetup({
        NODE_ENV: "production",
        STOREFRONT_SERVER_SECRET: secret,
      })
    expect(boot).toThrow(MedusaError)
    expect(boot).toThrow(/STOREFRONT_SERVER_SECRET/)
  })

  it.each(["development", "test", "staging", undefined])(
    "never refuses to boot outside production (%s), a missing secret only means no request is trusted",
    (nodeEnv) => {
      expect(storefrontSetup({ NODE_ENV: nodeEnv })).toEqual({
        secretConfigured: false,
      })
      expect(
        storefrontSetup({
          NODE_ENV: nodeEnv,
          STOREFRONT_SERVER_SECRET: "short",
        }),
      ).toEqual({ secretConfigured: true })
    },
  )
})
