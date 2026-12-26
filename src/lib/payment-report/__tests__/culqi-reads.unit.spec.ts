import {
  type CulqiSimulator,
  startCulqiServer,
} from "../../../../integration-tests/support/culqi-server"
import { createCulqiClient } from "../../culqi/client"
import {
  readChargesById,
  readPaidCharges,
  readRecentCharges,
  readRefunds,
} from "../culqi-reads"

const HOUR = 3_600_000
const OURS = {
  medusa_session_id: "payses_1",
  medusa_payment_collection_id: "pay_col_1",
}

describe("the report's Culqi reads", () => {
  let culqi: CulqiSimulator
  const now = Date.now()
  const client = () =>
    createCulqiClient({
      secretKey: culqi.secretKey,
      baseUrl: culqi.baseUrl,
    })

  const ours = (over: Record<string, unknown> = {}) =>
    culqi.addCharge({ at: now - HOUR, metadata: OURS, ...over })
  const read = () => readRecentCharges(client(), now)
  const idsOf = (list: { id: string }[]) => list.map((item) => item.id)

  beforeAll(async () => {
    culqi = await startCulqiServer()
  })
  beforeEach(() => {
    culqi.reset()
    culqi.dates = "milliseconds"
    culqi.listOmits = []
  })
  afterAll(() => culqi.close())

  it.each(["seconds", "milliseconds"] as const)(
    "reads the charges of 48 hours dated in %s",
    async (unit) => {
      culqi.dates = unit
      const inside = ours({ at: now - 47 * HOUR })
      ours({ at: now - 49 * HOUR })

      const found = await read()

      expect(found.problems).toEqual([])
      expect(found.charges).toEqual([
        {
          id: inside.id,
          createdAt: expect.any(Number),
          amountCents: 10000,
          currency: "PEN",
          amountRefunded: 0,
          sessionId: "payses_1",
          collectionId: "pay_col_1",
        },
      ])
      expect(
        Math.abs(found.charges[0].createdAt - (now - 47 * HOUR)),
      ).toBeLessThan(1000)
      expect(JSON.stringify(found)).not.toContain("ana@example.com")
    },
  )

  it("reads more than one page", async () => {
    for (let index = 0; index < 250; index++) {
      ours({ at: now - HOUR - index * 1000 })
    }
    const found = await read()
    expect(found.problems).toEqual([])
    expect(found.charges).toHaveLength(250)
  })

  it("ignores denied charges", async () => {
    ours({ capture: false, outcome: { type: "x", code: "card_declined" } })
    const found = await read()
    expect(found).toEqual({ charges: [], unmarked: [], problems: [] })
  })

  it("sets apart the charges without our metadata", async () => {
    const bare = ours({ metadata: {} })
    const panel = ours({ at: now - 2 * HOUR, metadata: { note: "panel" } })
    const found = await read()
    expect(found.charges).toEqual([])
    expect(idsOf(found.unmarked)).toEqual([bare.id, panel.id])
  })

  it("asks for the detail when the list omits the metadata", async () => {
    const charge = ours()
    culqi.listOmits = ["metadata"]
    const found = await read()
    expect(idsOf(found.charges)).toEqual([charge.id])
    expect(found.unmarked).toEqual([])
  })

  it("reports a charge it cannot understand and reads the rest", async () => {
    const odd = ours({ outcome: { type: "venta_rara" } })
    const fine = ours({ at: now - 2 * HOUR })
    const found = await read()
    expect(found.problems).toEqual([{ code: "charge_unreadable", id: odd.id }])
    expect(idsOf(found.charges)).toEqual([fine.id])
  })

  it("reports a detail it cannot fetch", async () => {
    const charge = ours()
    culqi.listOmits = ["metadata"]
    culqi.script("getCharge", { status: 503 })
    const found = await read()
    expect(found.problems).toEqual([
      { code: "charge_lookup_failed", id: charge.id },
    ])
  })

  it("says the charges are unread when the first page fails", async () => {
    ours()
    culqi.script("listCharges", { status: 503 })
    const found = await read()
    expect(found.problems).toEqual([{ code: "charges_unread" }])
    expect(found.charges).toEqual([])
  })

  it("keeps what it read when a later page fails", async () => {
    for (let index = 0; index < 150; index++) {
      ours({ at: now - HOUR - index * 1000 })
    }
    culqi.script("listCharges", "approve", { status: 503 })
    const found = await read()
    expect(found.problems).toEqual([{ code: "charges_partial" }])
    expect(found.charges).toHaveLength(100)
  })

  it("says when there are more charges than it reads", async () => {
    for (let index = 0; index < 2001; index++) {
      ours({ at: now - HOUR - index })
    }
    const found = await read()
    expect(found.problems).toEqual([{ code: "charges_limit" }])
    expect(found.charges).toHaveLength(2000)
  })

  it("reads the refunds of 30 days", async () => {
    const charge = ours()
    const inside = culqi.addRefund({
      at: now - 29 * 24 * HOUR,
      charge_id: charge.id,
      amount: 500,
      status: "Pendiente",
    })
    culqi.addRefund({
      at: now - 31 * 24 * HOUR,
      charge_id: charge.id,
      amount: 500,
    })

    const found = await readRefunds(client(), now)

    expect(found.problems).toEqual([])
    expect(found.refunds).toEqual([
      {
        id: inside.id,
        chargeId: charge.id,
        amountCents: 500,
        status: "pendiente",
        createdAt: now - 29 * 24 * HOUR,
      },
    ])
  })

  it("says the refunds are unread when Culqi fails", async () => {
    culqi.script("listRefunds", { status: 503 })
    const found = await readRefunds(client(), now)
    expect(found.problems).toEqual([{ code: "refunds_unread" }])
  })

  it("reports a refund it cannot understand", async () => {
    culqi.addRefund({ at: now - HOUR, charge_id: "chr_x", amount: "nada" })
    const found = await readRefunds(client(), now)
    expect(found.problems).toEqual([
      { code: "refund_unreadable", id: culqi.refunds[0].body.id },
    ])
  })

  it("reads older charges by id and reports the ones it cannot", async () => {
    const charge = ours({ at: now - 100 * HOUR })
    const found = await readChargesById(client(), [charge.id, "chr_missing"])
    expect(idsOf(found.charges)).toEqual([charge.id])
    expect(found.problems).toEqual([
      { code: "charge_lookup_failed", id: "chr_missing" },
    ])
  })

  describe("a payment's charge read by id", () => {
    const paid = (ids: string[]) => readPaidCharges(client(), ids)

    it("returns the approved charge Culqi has", async () => {
      const charge = ours()
      const found = await paid([charge.id])
      expect(idsOf(found.charges)).toEqual([charge.id])
      expect(found).toMatchObject({ absent: [], problems: [] })
    })

    it("takes a 404 resource_error as not there", async () => {
      const found = await paid(["chr_test_gone"])
      expect(found).toEqual({
        charges: [],
        absent: ["chr_test_gone"],
        problems: [],
      })
    })

    it.each([
      ["denied", { type: "x", code: "card_declined" }],
      ["not a sale", { type: "venta_rara" }],
    ])("takes a charge that is %s as not there", async (_name, outcome) => {
      const charge = ours({ capture: false, outcome })
      const found = await paid([charge.id])
      expect(found.absent).toEqual([charge.id])
      expect(found.charges).toEqual([])
    })

    it.each([
      ["a 401", { status: 401 }],
      ["a 503", { status: 503 }],
      ["an unreadable answer", { rawBody: "<html>", status: 404 }],
      ["another object", { rawBody: "{}", status: 200 }],
    ])("takes %s as a failed read, not an answer", async (_name, action) => {
      const charge = ours()
      culqi.script("getCharge", action)
      const found = await paid([charge.id])
      expect(found).toEqual({
        charges: [],
        absent: [],
        problems: [{ code: "charge_lookup_failed", id: charge.id }],
      })
    })

    it("says so past the number it reads", async () => {
      const ids = Array.from({ length: 201 }, (_, i) => `chr_test_${i}`)
      const found = await paid(ids)
      expect(found.absent).toHaveLength(200)
      expect(found.problems).toEqual([
        { code: "charge_lookup_failed", id: "chr_test_200" },
      ])
    })
  })

  it("only ever reads", async () => {
    ours()
    culqi.listOmits = ["metadata"]
    await read()
    await readRefunds(client(), now)
    expect(culqi.requests.every((r) => r.method === "GET")).toBe(true)
  })
})
