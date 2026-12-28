import { notificationSetup, storefrontBaseUrl } from "../notification"

const KEY = "re_test_key"
const FROM = "Migeanje <no-reply@example.com>"

const TOKEN = "123456:TEST-secret-token"
const CHAT = "-1000000000001"
const TELEGRAM = {
  TELEGRAM_BOT_TOKEN: TOKEN,
  TELEGRAM_PAYMENTS_CHAT_ID: CHAT,
}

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
      ...TELEGRAM,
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
      {
        resolve: "./src/modules/telegram-notification",
        id: "telegram",
        options: { channels: ["admin-alert"], bot_token: TOKEN, chat_id: CHAT },
      },
    ])
  })

  it("logs email links in development without Resend variables", () => {
    expect(providersOf(notificationSetup({ NODE_ENV: "development" }))).toEqual(
      [
        {
          resolve: "@medusajs/medusa/notification-local",
          id: "local",
          options: {
            name: "Local Notification Provider",
            channels: ["feed", "admin-alert"],
          },
        },
        {
          resolve: "./src/modules/dev-email-notification",
          id: "dev-email",
          options: { channels: ["email"] },
        },
      ],
    )
  })

  it("sends email through the local provider in test, a test process and any other environment without Resend variables", () => {
    for (const env of [
      { NODE_ENV: "test" },
      { NODE_ENV: undefined },
      { NODE_ENV: "staging" },
      { NODE_ENV: "development", JEST_WORKER_ID: "1" },
    ]) {
      const setup = notificationSetup(env)

      expect(providersOf(setup)).toEqual([
        {
          resolve: "@medusajs/medusa/notification-local",
          id: "local",
          options: {
            name: "Local Notification Provider",
            channels: ["feed", "email", "admin-alert"],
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

    expect(providersOf(setup).map(({ id }) => id)).toEqual([
      "local",
      "dev-email",
    ])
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

describe("notificationSetup: admin alerts (M33, L51)", () => {
  const production = {
    NODE_ENV: "production",
    RESEND_API_KEY: KEY,
    RESEND_FROM: FROM,
    STOREFRONT_URL: "https://migeanje.pe",
  }
  const idsOf = (env: Parameters<typeof notificationSetup>[0]) =>
    providersOf(notificationSetup(env)).map((provider) => provider.id)
  const channelsOfLocal = (env: Parameters<typeof notificationSetup>[0]) =>
    (providersOf(notificationSetup(env))[0].options as { channels: string[] })
      .channels

  it("registers Telegram for admin-alert in development when both variables are set", () => {
    const env = { NODE_ENV: "development", ...TELEGRAM }

    expect(idsOf(env)).toEqual(["local", "dev-email", "telegram"])
    expect(channelsOfLocal(env)).toEqual(["feed"])
  })

  it("logs admin-alert locally next to Resend when Telegram is unset", () => {
    const env = {
      NODE_ENV: "development",
      RESEND_API_KEY: KEY,
      RESEND_FROM: FROM,
    }

    expect(idsOf(env)).toEqual(["local", "resend"])
    expect(channelsOfLocal(env)).toEqual(["feed", "admin-alert"])
  })

  it("never uses a real Resend key in a test process", () => {
    const from = { RESEND_FROM: "Migeanje <hola@example.com>" }
    for (const env of [
      { NODE_ENV: "test", RESEND_API_KEY: KEY, ...from },
      {
        NODE_ENV: "development",
        JEST_WORKER_ID: "1",
        RESEND_API_KEY: KEY,
        ...from,
      },
    ]) {
      expect(idsOf(env)).toEqual(["local"])
      expect(channelsOfLocal(env)).toContain("email")
    }
    // The invented key of the specs that replace `fetch`.
    const invented = "re_test_key_not_real"
    expect(
      idsOf({ NODE_ENV: "test", RESEND_API_KEY: invented, ...from }),
    ).toEqual(["local", "resend"])
  })

  it("never uses the real Telegram API in a test process", () => {
    for (const env of [
      { NODE_ENV: "test", ...TELEGRAM },
      { NODE_ENV: "development", JEST_WORKER_ID: "1", ...TELEGRAM },
    ]) {
      expect(idsOf(env)).toEqual(["local"])
      expect(channelsOfLocal(env)).toContain("admin-alert")
      expect(JSON.stringify(notificationSetup(env))).not.toContain(TOKEN)
    }
  })

  it("uses a simulated Telegram on loopback, also in a test process", () => {
    const setup = notificationSetup({
      NODE_ENV: "test",
      TELEGRAM_API_URL: "http://127.0.0.1:4010",
      ...TELEGRAM,
    })

    expect(providersOf(setup)[1].options).toEqual({
      channels: ["admin-alert"],
      bot_token: TOKEN,
      chat_id: CHAT,
      api_url: "http://127.0.0.1:4010",
    })
  })

  it("refuses a base URL that is not on this machine, or any in production", () => {
    for (const TELEGRAM_API_URL of [
      "https://api.telegram.org",
      "http://127.0.0.1.evil.example",
      "nonsense",
    ]) {
      expect(() =>
        notificationSetup({ NODE_ENV: "test", TELEGRAM_API_URL, ...TELEGRAM }),
      ).toThrow(/TELEGRAM_API_URL must be a localhost address/)
    }
    expect(() =>
      notificationSetup({
        ...production,
        ...TELEGRAM,
        TELEGRAM_API_URL: "http://localhost:4010",
      }),
    ).toThrow(/TELEGRAM_API_URL is refused in production/)
  })

  it("refuses to boot in production without the Telegram variables", () => {
    expect(() => notificationSetup(production)).toThrow(
      /TELEGRAM_BOT_TOKEN and TELEGRAM_PAYMENTS_CHAT_ID are required in production/,
    )
  })

  it("refuses a half configuration in any environment, without echoing it", () => {
    for (const env of [
      { NODE_ENV: "test", TELEGRAM_BOT_TOKEN: TOKEN },
      { NODE_ENV: "development", TELEGRAM_PAYMENTS_CHAT_ID: CHAT },
      { ...production, TELEGRAM_BOT_TOKEN: TOKEN },
    ]) {
      expect(() => notificationSetup(env)).toThrow(
        /^TELEGRAM_BOT_TOKEN and TELEGRAM_PAYMENTS_CHAT_ID must be set together$/,
      )
    }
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
