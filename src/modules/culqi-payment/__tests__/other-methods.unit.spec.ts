import CulqiPaymentProviderService from "../service"
import { type Harness, harness } from "./support"

let h: Harness
beforeEach(async () => {
  h = await harness()
})
afterEach(() => h.culqi.close())

const captured = async () => {
  const session = await h.open()
  await session.pay()
  return (await session.authorize()).data
}

describe("capture, delete, retrieve, status", () => {
  it("captures nothing at Culqi for a captured charge", async () => {
    const data = await captured()
    const calls = h.culqi.requests.length
    expect(await h.provider.capturePayment({ data })).toEqual({ data })
    expect(h.culqi.requests).toHaveLength(calls)
    await expect(h.provider.capturePayment({ data: {} })).rejects.toThrow()
  })

  it("deletes without calling Culqi", async () => {
    const data = await captured()
    const calls = h.culqi.requests.length
    await h.provider.deletePayment({ data })
    expect(h.culqi.requests).toHaveLength(calls)
  })

  it("retrieves the provider fields of the charge", async () => {
    const data = await captured()
    const result = await h.provider.retrievePayment({
      data: { ...data, client: { token_id: "tkn_1" } },
    })
    expect(result.data).toMatchObject({ charge_id: data.charge_id })
    expect(result.data).not.toHaveProperty("client")
    expect(h.culqi.requests.at(-1)?.path).toBe(`/v2/charges/${data.charge_id}`)
  })

  it("reports the status from the charge or the session", async () => {
    const data = await captured()
    const status = async (value: Record<string, unknown>) =>
      (await h.provider.getPaymentStatus({ data: value })).status
    expect(await status(data)).toBe("captured")
    expect(await status({})).toBe("pending")
    expect(await status({ charge_status: "requires_3ds" })).toBe(
      "requires_more",
    )
    expect(await status({ charge_status: "declined" })).toBe("error")
    // An approved charge for other money is not a payment of this session.
    expect(await status({ ...data, charge_status: "unknown" })).toBe("error")
  })
})

describe("webhook (log only)", () => {
  const post = (data: unknown) =>
    h.provider.getWebhookActionAndData({
      data: data as Record<string, unknown>,
      rawData: "",
      headers: {},
    })

  it("logs an evt_ id and a cut, escaped type, and calls nothing", async () => {
    const type = `charge\n\u001b[31m${"a".repeat(200)}`
    expect(await post({ id: "evt_test_1", type })).toEqual({
      action: "not_supported",
    })
    const [line] = h.logs
    expect(line).toContain("evt_test_1")
    expect(line).toContain("charge\\u000a\\u001b[31m")
    expect(line).not.toMatch(/\p{Cc}/u)
    expect(line).not.toContain("a".repeat(60))
    expect(h.culqi.requests).toHaveLength(0)
  })

  it.each([
    { id: "chr_test_1", type: "forged" },
    { id: "evt_bad\nline", type: "forged" },
    undefined,
  ])("ignores %p", async (body) => {
    expect(await post(body)).toEqual({ action: "not_supported" })
    expect(h.logs.join()).not.toContain("forged")
    expect(h.culqi.requests).toHaveLength(0)
  })
})

describe("validateOptions", () => {
  const check = (options: Record<string, unknown>) => () =>
    CulqiPaymentProviderService.validateOptions(options)

  it.each([
    {},
    { secretKey: "pk_test_abc" },
    { secretKey: "sk_live_abc" },
    { secretKey: "sk_live_abc", liveEnabled: "true" },
    { secretKey: "sk_test_abc", baseUrl: "https://evil.example.com" },
    { secretKey: "sk_test_abc", baseUrl: "http://localhost.evil.com" },
    {
      secretKey: "sk_live_abc",
      liveEnabled: true,
      baseUrl: "http://localhost:1",
    },
  ])("refuses %p without echoing the key", (options) => {
    expect(check(options)).toThrow()
    expect(check(options)).not.toThrow(/sk_(test|live)_abc/)
  })

  it("refuses a simulated server in production", () => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      expect(
        check({ secretKey: "sk_test_abc", baseUrl: "http://127.0.0.1:1" }),
      ).toThrow(/production/)
    } finally {
      process.env.NODE_ENV = previous
    }
  })

  it.each([
    { secretKey: "sk_test_abc" },
    { secretKey: "sk_test_abc", baseUrl: "http://127.0.0.1:4010" },
    { secretKey: "sk_live_abc", liveEnabled: true },
  ])("accepts %p", (options) => {
    expect(check(options)).not.toThrow()
  })
})
