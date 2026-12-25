import { type Data, type Harness, harness, merge } from "./support"

let h: Harness
beforeEach(async () => {
  h = await harness()
})
afterEach(() => h.culqi.close())

/** A captured payment: its data is what `authorizePayment` returned. */
const captured = async () => {
  const session = await h.open()
  await session.pay()
  const { data } = await session.authorize()
  const payment: { data: Data } = { data }
  const run = async (
    method: "refundPayment" | "cancelPayment",
    amount?: number,
  ) => {
    const result = await h.provider[method]({
      data: payment.data,
      amount: { value: String(amount), precision: 20 },
    } as never)
    payment.data = merge(payment.data, result.data as Data)
    return payment.data
  }
  return {
    payment,
    chargeId: data.charge_id as string,
    refund: (amount: number) => run("refundPayment", amount),
    cancel: () => run("cancelPayment"),
  }
}

const posts = () =>
  h.culqi.requests.filter(
    (request) => request.method === "POST" && request.path === "/v2/refunds",
  )
const returned = () =>
  h.culqi.refunds.reduce((sum, refund) => sum + refund.body.amount, 0)

describe("refundPayment", () => {
  it("refunds with solicitud_comprador and records it", async () => {
    const p = await captured()
    const data = await p.refund(30)

    expect(posts()[0].body).toEqual({
      charge_id: p.chargeId,
      amount: 3000,
      reason: "solicitud_comprador",
    })
    expect(data.refunds).toEqual([
      {
        id: h.culqi.refunds[0].body.id,
        amount_cents: 3000,
        status: "completa",
      },
    ])
    expect(data.charge_id).toBe(p.chargeId)
  })

  it("lets two equal partial refunds through, then clears the charge", async () => {
    const p = await captured()
    await p.refund(50)
    const data = await p.refund(50)

    expect(posts()).toHaveLength(2)
    expect(returned()).toBe(10000)
    expect(data.refunds).toHaveLength(2)
    expect(data.charge_id).toBeNull()
  })

  it("throws on Rechazado and records nothing", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { refund: "Rechazado" })
    await expect(p.refund(30)).rejects.toThrow(/rejected/i)
    expect(p.payment.data.refunds).toBeFalsy()
  })

  it("keeps the charge while a refund is Pendiente", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { refund: "Pendiente" })
    const data = await p.refund(100)
    expect(data.refunds).toMatchObject([{ status: "pendiente" }])
    expect(data.charge_id).toBe(p.chargeId)
  })

  it("re-reads once when the answer is lost", async () => {
    const p = await captured()
    h.culqi.script("createRefund", "drop")
    expect((await p.refund(30)).refunds).toHaveLength(1)
    expect(posts()).toHaveLength(1)
  })

  it("returns the money once when the answer and the re-read are lost", async () => {
    const p = await captured()
    h.culqi.script("listRefunds", "approve", { status: 500 })
    h.culqi.script("createRefund", "drop")
    await expect(p.refund(30)).rejects.toThrow()

    const data = await p.refund(30)

    expect(data.refunds).toHaveLength(1)
    expect(posts()).toHaveLength(1)
    expect(returned()).toBe(3000)
  })

  it("throws when the ambiguous refund is not listed", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { status: 500 })
    await expect(p.refund(30)).rejects.toThrow(/unconfirmed/i)
  })

  it.each(["listRefunds", "getCharge"] as const)(
    "sends nothing when %s fails",
    async (operation) => {
      const p = await captured()
      h.culqi.script(operation, { status: 500 })
      await expect(p.refund(30)).rejects.toThrow()
      expect(posts()).toHaveLength(0)
    },
  )

  it("sends nothing when the charge shows a refund the list does not", async () => {
    const p = await captured()
    h.culqi.charges[0].body.amount_refunded = 3000
    await expect(p.refund(30)).rejects.toThrow()
    expect(posts()).toHaveLength(0)
  })

  // Medusa hands each request its own copy of the payment data and saves
  // whole copies: the second one must wait and keep the first one's record.
  it("runs overlapping refunds one after the other and keeps both", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { delayMs: 200 })
    const first = p.refund(10)
    const second = p.refund(10)
    expect((await first).refunds).toHaveLength(1)
    expect((await second).refunds).toHaveLength(2)
    expect(returned()).toBe(2000)
  })

  it("returns the rest when a cancel overlaps a refund", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { delayMs: 200 })
    const first = p.refund(10)
    const cancel = p.cancel()
    await first
    expect((await cancel).refunds).toHaveLength(2)
    expect(returned()).toBe(10000)
  })

  it("lets a waiting refund through when the first one fails", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { refund: "Rechazado" })
    const first = p.refund(10)
    const second = p.refund(20)
    await expect(first).rejects.toThrow(/rejected/i)
    expect((await second).refunds).toHaveLength(1)
    expect(returned() - 1000).toBe(2000)
  })

  // Neither overlapping nor saved: the earlier refund may be missing in Medusa.
  it("does not guess when a copy still lacks a refund seconds later", async () => {
    const p = await captured()
    const unsaved = p.payment.data
    await p.refund(10)
    p.payment.data = unsaved
    const now = Date.now()
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 5_000)
    try {
      await expect(p.refund(10)).rejects.toThrow(/retry/i)
    } finally {
      clock.mockRestore()
    }
    expect(posts()).toHaveLength(1)
  })

  it("adopts a refund that Medusa failed to save, once it is not recent", async () => {
    const p = await captured()
    const unsaved = p.payment.data
    await p.refund(30)
    p.payment.data = unsaved
    const now = Date.now()
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 60_000)
    try {
      expect((await p.refund(30)).refunds).toHaveLength(1)
    } finally {
      clock.mockRestore()
    }
    expect(posts()).toHaveLength(1)
  })

  // Medusa's own check lets a rounding difference of a céntimo through.
  it("asks Culqi nothing for more than what is left", async () => {
    const p = await captured()
    await p.refund(80)
    const before = h.culqi.requests.length
    await expect(p.refund(20.01)).rejects.toThrow(/left to refund/i)
    expect(h.culqi.requests).toHaveLength(before)
  })

  it("refuses any amount once everything was refunded", async () => {
    const p = await captured()
    await p.refund(100)
    await expect(p.refund(0.01)).rejects.toThrow(/left to refund/i)
    expect(p.payment.data.refunds).toHaveLength(1)
  })

  it("refunds again after a pending refund was rejected", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { refund: "Pendiente" })
    await p.refund(100)
    h.culqi.refunds[0].body.status = "Rechazado"
    h.culqi.charges[0].body.amount_refunded = 0

    const data = await p.refund(100)

    expect(posts()).toHaveLength(2)
    expect(data.charge_id).toBeNull()
  })

  it("rejects a fraction of a céntimo", async () => {
    const p = await captured()
    await expect(p.refund(0.001)).rejects.toThrow()
    expect(posts()).toHaveLength(0)
  })
})

describe("cancelPayment", () => {
  it("refunds what is left of the charge", async () => {
    const p = await captured()
    await p.refund(30)
    const data = await p.cancel()

    expect(posts()[1].body).toMatchObject({
      amount: 7000,
      reason: "solicitud_comprador",
    })
    expect(data.charge_id).toBeNull()
  })

  it("followed by a refund returns the money once", async () => {
    const p = await captured()
    await p.cancel()
    const data = await p.refund(100)

    expect(posts()).toHaveLength(1)
    expect(returned()).toBe(10000)
    expect(data.refunds).toHaveLength(1)
  })

  it("covers the refund of its own amount only once", async () => {
    const p = await captured()
    await p.cancel()
    await p.refund(100)
    await expect(p.refund(0.01)).rejects.toThrow(/left to refund/i)
    expect(posts()).toHaveLength(1)
  })

  // Medusa cancels the order even when this fails: it must not give up.
  it("returns the rest although its copy lacks a refund seconds later", async () => {
    const p = await captured()
    const unsaved = p.payment.data
    await p.refund(10)
    p.payment.data = unsaved
    const now = Date.now()
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 5_000)
    try {
      expect((await p.cancel()).refunds).toHaveLength(2)
    } finally {
      clock.mockRestore()
    }
    expect(returned()).toBe(10000)
  })

  it.each(["refund", "cancel"] as const)(
    "logs which charge a failed %s left unreturned",
    async (method) => {
      const p = await captured()
      h.culqi.script("getCharge", { status: 500 })
      await expect(p[method](30)).rejects.toThrow()
      const line = h.logs.find((log) => log.startsWith("culqi_refund_failed"))
      expect(line).toContain(p.chargeId)
      expect(line).toContain("unreadable")
    },
  )

  it("after a full refund sends nothing", async () => {
    const p = await captured()
    await p.refund(100)
    await p.cancel()
    expect(posts()).toHaveLength(1)
  })

  it("does nothing without a charge", async () => {
    const data = { charge_status: null, charge_id: null }
    expect(await h.provider.cancelPayment({ data })).toEqual({ data })
    expect(h.culqi.requests).toHaveLength(0)
  })

  it("throws on Rechazado", async () => {
    const p = await captured()
    h.culqi.script("createRefund", { refund: "Rechazado" })
    await expect(p.cancel()).rejects.toThrow(/rejected/i)
  })
})
