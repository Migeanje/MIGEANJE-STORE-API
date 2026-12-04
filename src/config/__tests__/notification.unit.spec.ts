import { notificationSetup, storefrontBaseUrl } from "../notification"

const KEY = "re_test_key"
const FROM = "Migeanje <no-reply@example.com>"

const providersOf = (setup: ReturnType<typeof notificationSetup>) =>
  (setup.modules[0].options as { providers: Record<string, unknown>[] })
    .providers

describe("notificationSetup", () => {
  it("registers the Resend provider for email, next to the local feed provider, when both variables are set", () => {
    const setup = notificationSetup({
      NODE_ENV: "production",
      RESEND_API_KEY: KEY,
      RESEND_FROM: FROM,
      STOREFRONT_URL: "https://migeanje.pe",
    })

    expect(setup.modules).toHaveLength(1)
    expect(setup.modules[0].resolve).toEqual("@medusajs/medusa/notification")
    expect(providersOf(setup)).toEqual([
      {
        resolve: "@medusajs/medusa/notification-local",
        id: "local",
        options: { name: "Local Notification Provider", channels: ["feed"] },
      },
      {
        resolve: "./src/modules/resend-notification",
        id: "resend",
        options: { channels: ["email"], api_key: KEY, from: FROM },
      },
    ])
  })

  it("sends email through the local provider in development and test without Resend variables", () => {
    for (const NODE_ENV of ["development", "test", undefined]) {
      const setup = notificationSetup({ NODE_ENV })

      expect(providersOf(setup)).toEqual([
        {
          resolve: "@medusajs/medusa/notification-local",
          id: "local",
          options: {
            name: "Local Notification Provider",
            channels: ["feed", "email"],
          },
        },
      ])
    }
  })

  it("treats blank variables as unset", () => {
    const setup = notificationSetup({
      NODE_ENV: "development",
      RESEND_API_KEY: "  ",
      RESEND_FROM: "",
    })

    expect(providersOf(setup)).toHaveLength(1)
  })

  it("refuses to boot in production without the Resend variables", () => {
    expect(() =>
      notificationSetup({
        NODE_ENV: "production",
        STOREFRONT_URL: "https://migeanje.pe",
      }),
    ).toThrow(/RESEND_API_KEY and RESEND_FROM are required in production/)
  })

  it("refuses a half configuration in any environment", () => {
    expect(() =>
      notificationSetup({ NODE_ENV: "development", RESEND_API_KEY: KEY }),
    ).toThrow(/must be set together/)
    expect(() =>
      notificationSetup({ NODE_ENV: "test", RESEND_FROM: FROM }),
    ).toThrow(/must be set together/)
  })

  it("never puts the API key in an error message", () => {
    try {
      notificationSetup({ NODE_ENV: "development", RESEND_API_KEY: KEY })
    } catch (error) {
      expect((error as Error).message).not.toContain(KEY)
    }
    expect.assertions(1)
  })

  it("requires STOREFRONT_URL in production, over https", () => {
    const base = {
      NODE_ENV: "production",
      RESEND_API_KEY: KEY,
      RESEND_FROM: FROM,
    }

    expect(() => notificationSetup(base)).toThrow(/STOREFRONT_URL is required/)
    expect(() =>
      notificationSetup({ ...base, STOREFRONT_URL: "http://migeanje.pe" }),
    ).toThrow(/must use https/)
  })
})

describe("storefrontBaseUrl", () => {
  it("defaults to the local storefront outside production", () => {
    expect(storefrontBaseUrl({ NODE_ENV: "development" })).toEqual(
      "http://localhost:3000",
    )
  })

  it("strips trailing slashes", () => {
    expect(
      storefrontBaseUrl({ STOREFRONT_URL: "https://migeanje.pe///" }),
    ).toEqual("https://migeanje.pe")
  })

  it("rejects a value that is not an http(s) URL", () => {
    expect(() => storefrontBaseUrl({ STOREFRONT_URL: "migeanje.pe" })).toThrow(
      /STOREFRONT_URL must be an http\(s\) URL/,
    )
    expect(() =>
      storefrontBaseUrl({ STOREFRONT_URL: "javascript:alert(1)" }),
    ).toThrow(/STOREFRONT_URL must be an http\(s\) URL/)
  })
})
