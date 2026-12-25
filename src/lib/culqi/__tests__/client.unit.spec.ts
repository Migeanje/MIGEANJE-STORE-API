import { inspect } from "node:util"
import {
  type CulqiSimulator,
  startCulqiServer,
} from "../../../../integration-tests/support/culqi-server"
import { classifyChargeAnswer } from "../answers"
import { type ChargeRequest, createCulqiClient } from "../client"

let culqi: CulqiSimulator

beforeEach(async () => {
  culqi = await startCulqiServer()
})
afterEach(() => culqi.close())

const client = (options: { secretKey?: string; timeoutMs?: number } = {}) =>
  createCulqiClient({
    baseUrl: culqi.baseUrl,
    secretKey: culqi.secretKey,
    ...options,
  })

const request = (over: Partial<ChargeRequest> = {}): ChargeRequest => ({
  amountCents: 24890,
  currency: "pen",
  email: "ana@example.com",
  sourceId: culqi.newToken(),
  sessionId: "payses_1",
  paymentCollectionId: "pay_col_1",
  deviceFingerPrintId: "device_1",
  ...over,
})

const outcome = async (input: ChargeRequest, timeoutMs?: number) =>
  classifyChargeAnswer(await client({ timeoutMs }).createCharge(input))

describe("createCharge", () => {
  it("sends the captured charge with both metadata ids", async () => {
    expect((await outcome(request())).kind).toBe("approved")
    const [post] = culqi.requests
    expect(post).toMatchObject({ method: "POST", path: "/v2/charges" })
    expect(post.body).toMatchObject({
      amount: 24890,
      currency_code: "PEN",
      email: "ana@example.com",
      capture: true,
      description: "Compra en Migeanje Store",
      metadata: {
        medusa_session_id: "payses_1",
        medusa_payment_collection_id: "pay_col_1",
      },
      antifraud_details: { device_finger_print_id: "device_1" },
    })
    expect(post.body).not.toHaveProperty("authentication_3DS")
  })

  it("asks for 3DS, then approves only with authentication_3DS", async () => {
    culqi.script("createCharge", "review")
    const input = request()
    expect((await outcome(input)).kind).toBe("review")
    expect((await outcome(input)).kind).toBe("review")
    expect(culqi.charges).toHaveLength(0)
    const retry = { ...input, authentication3DS: { eci: "05" } }
    expect((await outcome(retry)).kind).toBe("approved")
  })

  it("refuses a used token", async () => {
    const input = request()
    await outcome(input)
    expect(await outcome(input)).toMatchObject({ kind: "rejected" })
    expect(culqi.charges).toHaveLength(1)
  })

  it.each([
    [{ decline: "stolen_card" }, "declined"],
    [{ status: 422 }, "rejected"],
    [{ status: 429 }, "rejected"],
    [{ status: 500 }, "ambiguous"],
    [{ status: 503, stored: true }, "ambiguous"],
  ] as const)("reads a scripted %p as %s", async (action, kind) => {
    culqi.script("createCharge", action)
    expect((await outcome(request())).kind).toBe(kind)
    expect(culqi.chargePosts()).toBe(1)
  })

  it.each([
    ["drop", "network", 5000],
    [{ delayMs: 500 }, "timeout", 100],
    [{ rawBody: "<html>bad gateway</html>" }, "unparseable", 5000],
  ] as const)(
    "is ambiguous and posts once when the answer is %p",
    async (action, reason, timeoutMs) => {
      culqi.script("createCharge", action)
      expect(await outcome(request(), timeoutMs)).toEqual({
        kind: "ambiguous",
        reason,
      })
      expect(culqi.chargePosts()).toBe(1)
      expect(culqi.charges).toHaveLength(1)
    },
  )

  it("is rejected with a wrong secret key", async () => {
    const answer = await client({ secretKey: "sk_test_wrong" }).createCharge(
      request(),
    )
    expect(classifyChargeAnswer(answer)).toMatchObject({
      kind: "rejected",
      status: 401,
    })
  })

  it.each([
    { amountCents: 99 },
    { email: "a@bc" },
    { sourceId: "tkn_test_short" },
    { sessionId: "x".repeat(201) },
  ])("is held to the documented limit on %p", async (over) => {
    expect((await outcome(request(over))).kind).toBe("rejected")
    expect(culqi.charges).toHaveLength(0)
  })
})

describe("secrets", () => {
  it("shows neither the key nor the input", async () => {
    const broken = createCulqiClient({
      baseUrl: culqi.baseUrl,
      secretKey: culqi.secretKey,
      fetch: async (url) => {
        throw new Error(`boom ${url} ${culqi.secretKey}`)
      },
    })
    expect(inspect(broken, { depth: 5 })).not.toContain(culqi.secretKey)
    const answers = [
      await broken.createCharge(request()),
      await broken.listCharges(),
    ]
    expect(answers).toEqual([
      { kind: "no_answer", reason: "network" },
      { kind: "no_answer", reason: "network" },
    ])
  })

  it("uses the official host by default", async () => {
    const urls: string[] = []
    await createCulqiClient({
      secretKey: "sk_test_x",
      fetch: async (url) => {
        urls.push(String(url))
        return new Response("{}")
      },
    }).getCharge("chr_test_1")
    expect(urls).toEqual(["https://api.culqi.com/v2/charges/chr_test_1"])
  })
})

describe("reads and refunds", () => {
  it("gets, lists newest first and pages with after", async () => {
    const first = culqi.addCharge()
    const second = culqi.addCharge()
    const page = await client().listCharges({ limit: 1 })
    expect(page).toMatchObject({ body: { data: [{ id: second.id }] } })
    const next = await client().listCharges({
      limit: 1,
      after: second.id,
    })
    expect(next).toMatchObject({ body: { data: [{ id: first.id }] } })
    expect(await client().getCharge(first.id)).toMatchObject({
      status: 200,
      body: { id: first.id },
    })
  })

  it("creates, gets and lists refunds", async () => {
    const charge = culqi.addCharge({ amount: 5000 })
    culqi.script("createRefund", { refund: "Pendiente" })
    const created = await client().createRefund({
      chargeId: charge.id,
      amountCents: 2000,
      reason: "solicitud_comprador",
    })
    expect(created).toMatchObject({
      status: 201,
      body: { object: "refund", charge_id: charge.id, status: "Pendiente" },
    })
    const id = (created as { body: { id: string } }).body.id
    expect(await client().getRefund(id)).toMatchObject({ body: { id } })
    expect(await client().listRefunds()).toMatchObject({
      body: { data: [{ id }] },
    })
    expect(culqi.requests[0].body).toEqual({
      charge_id: charge.id,
      amount: 2000,
      reason: "solicitud_comprador",
    })
  })
})
