import { culqiClientOptions, culqiSetup } from "../culqi"

const SECRET = "x".repeat(32)

const options = (env: Record<string, string>) =>
  culqiSetup(env, () => {}).modules[0]?.options.providers[0]

describe("culqiSetup", () => {
  it("registers nothing without a key outside production", () => {
    expect(culqiSetup({}).modules).toEqual([])
    expect(
      culqiSetup({ NODE_ENV: "test", CULQI_SECRET_KEY: " " }).modules,
    ).toEqual([])
  })

  it("refuses to boot production without a key", () => {
    expect(() => culqiSetup({ NODE_ENV: "production" })).toThrow(
      /CULQI_SECRET_KEY/,
    )
  })

  it("registers the provider culqi with Yape off", () => {
    const { modules } = culqiSetup({ CULQI_SECRET_KEY: "sk_test_abc" })
    expect(modules).toEqual([
      {
        resolve: "@medusajs/medusa/payment",
        options: {
          providers: [
            {
              resolve: "./src/modules/culqi-payment",
              id: "culqi",
              options: {
                secretKey: "sk_test_abc",
                liveEnabled: false,
                yapeEnabled: false,
              },
            },
          ],
        },
      },
    ])
  })

  it("has no variable that turns Yape on", () => {
    expect(
      options({ CULQI_SECRET_KEY: "sk_test_abc", CULQI_YAPE_ENABLED: "true" })
        .options.yapeEnabled,
    ).toBe(false)
  })

  it.each(["TRUE", "1", "yes", ""])(
    "does not enable live keys for CULQI_LIVE_ENABLED=%p",
    (value) => {
      expect(() =>
        culqiSetup({
          CULQI_SECRET_KEY: "sk_live_abc",
          CULQI_LIVE_ENABLED: value,
        }),
      ).toThrow(/live/i)
    },
  )

  it("passes the simulated server address", () => {
    expect(
      options({
        CULQI_SECRET_KEY: "sk_test_abc",
        CULQI_API_URL: "http://localhost:4010",
      }).options.baseUrl,
    ).toBe("http://localhost:4010")
  })

  it.each([
    { CULQI_SECRET_KEY: "pk_test_abc" },
    { CULQI_SECRET_KEY: "sk_test_abc", CULQI_API_URL: "https://example.com" },
    {
      NODE_ENV: "production",
      CULQI_SECRET_KEY: "sk_test_abc",
      CULQI_API_URL: "http://localhost:4010",
    },
  ])("refuses %p", (env) => {
    expect(() => culqiSetup(env)).toThrow(/CULQI/)
  })

  it.each([
    ["missing", {}, 1],
    ["set", { STOREFRONT_SERVER_SECRET: SECRET }, 0],
  ])(
    "logs when live is enabled and the storefront secret is %s",
    (_name, extra, count) => {
      const errors: string[] = []
      culqiSetup(
        {
          CULQI_SECRET_KEY: "sk_live_abc",
          CULQI_LIVE_ENABLED: "true",
          ...extra,
        },
        (message) => errors.push(message),
      )
      expect(errors).toHaveLength(count)
      expect(errors.join()).not.toContain("sk_live_abc")
    },
  )
})

describe.each([
  ["NODE_ENV is test", { NODE_ENV: "test" }],
  ["Jest runs", { NODE_ENV: "development", JEST_WORKER_ID: "1" }],
])("in a test process, when %s", (_name, underTest) => {
  const env = { ...underTest, CULQI_SECRET_KEY: "sk_test_abc" }

  it.each([undefined, "", "  "])(
    "registers nothing for a key without a simulated server (%p)",
    (url) => {
      expect(culqiSetup({ ...env, CULQI_API_URL: url }).modules).toEqual([])
      expect(culqiClientOptions({ ...env, CULQI_API_URL: url })).toBeUndefined()
    },
  )

  it("registers nothing for a live key without one", () => {
    const live = {
      ...env,
      CULQI_SECRET_KEY: "sk_live_abc",
      CULQI_LIVE_ENABLED: "true",
    }
    expect(culqiSetup(live, () => {}).modules).toEqual([])
  })

  it("registers the provider against a loopback server", () => {
    const url = "http://127.0.0.1:4010"
    expect(culqiClientOptions({ ...env, CULQI_API_URL: url })).toEqual({
      secretKey: "sk_test_abc",
      baseUrl: url,
    })
  })

  it("refuses any other address", () => {
    expect(() =>
      culqiSetup({ ...env, CULQI_API_URL: "https://api.culqi.com" }),
    ).toThrow(/CULQI_API_URL/)
  })
})

describe("culqiClientOptions", () => {
  it("is what the provider is registered with", () => {
    expect(
      culqiClientOptions({
        CULQI_SECRET_KEY: " sk_test_abc ",
        CULQI_API_URL: "http://127.0.0.1:4000",
      }),
    ).toEqual({ secretKey: "sk_test_abc", baseUrl: "http://127.0.0.1:4000" })
    expect(culqiClientOptions({ CULQI_SECRET_KEY: "sk_test_abc" })).toEqual({
      secretKey: "sk_test_abc",
    })
  })

  it("is nothing when no provider is registered", () => {
    expect(culqiClientOptions({})).toBeUndefined()
  })

  it("refuses what the boot would refuse", () => {
    expect(() =>
      culqiClientOptions({ CULQI_SECRET_KEY: "sk_live_abc" }),
    ).toThrow(/CULQI_LIVE_ENABLED/)
  })
})
