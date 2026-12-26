import {
  type CulqiSimulator,
  startCulqiServer,
} from "../../../../integration-tests/support/culqi-server"
import { classifyChargeAnswer } from "../answers"
import { createCulqiClient } from "../client"
import { type LookupInput, lookupCharge } from "../lookup"

let culqi: CulqiSimulator
const now = new Date()
const minutesAgo = (minutes: number) => now.getTime() - minutes * 60_000

beforeEach(async () => {
  culqi = await startCulqiServer()
})
afterEach(() => culqi.close())

const lookup = (over: Partial<LookupInput> = {}, budgetMs?: number) =>
  lookupCharge(
    createCulqiClient({
      baseUrl: culqi.baseUrl,
      secretKey: culqi.secretKey,
    }),
    {
      email: "ana@example.com",
      sessionId: "payses_1",
      paymentCollectionId: "pay_col_1",
      amountCents: 10000,
      currency: "pen",
      now,
      ...over,
    },
    { budgetMs },
  )

const ours = {
  medusa_session_id: "payses_1",
  medusa_payment_collection_id: "pay_col_1",
}
const theirs = {
  medusa_session_id: "payses_2",
  medusa_payment_collection_id: "pay_col_2",
}
const seed = (over: Record<string, unknown> = {}) =>
  culqi.addCharge({ metadata: ours, at: minutesAgo(1), ...over })
const refund = (chargeId: string, amount: number, status = "Completa") =>
  culqi.addRefund({ charge_id: chargeId, amount, status })

describe("lookupCharge", () => {
  it("finds nothing on an empty list, asking for no filter", async () => {
    expect(await lookup()).toEqual({ kind: "none" })
    expect(culqi.requests[0].query).toEqual({ limit: "100" })
  })

  it.each(["seconds", "milliseconds"] as const)(
    "adopts a matching charge dated in %s",
    async (unit) => {
      culqi.dates = unit
      const charge = seed()
      expect(await lookup()).toMatchObject({
        kind: "adopt",
        charge: { id: charge.id, amount: 10000 },
      })
    },
  )

  it.each(["seconds", "milliseconds"] as const)(
    "ignores charges older than 20 minutes, in %s",
    async (unit) => {
      culqi.dates = unit
      seed({ at: minutesAgo(21) })
      expect(await lookup()).toEqual({ kind: "none" })
    },
  )

  it.each([
    { medusa_session_id: "payses_1" },
    { medusa_payment_collection_id: "pay_col_1" },
  ])("matches on either id: %p", async (metadata) => {
    seed({ metadata })
    expect((await lookup()).kind).toBe("adopt")
  })

  it("skips another checkout's charge and denied charges", async () => {
    seed({ metadata: theirs })
    seed({
      capture: false,
      metadata: ours,
      outcome: { type: "card_error", code: "card_declined" },
    })
    expect(await lookup()).toEqual({ kind: "none" })
  })

  it.each([
    [{ amount: 9999 }, "amount_mismatch"],
    [{ currency_code: "USD" }, "amount_mismatch"],
    [{ amount: undefined }, "amount_mismatch"],
  ])("is unknown on %p", async (over, reason) => {
    seed(over)
    expect(await lookup()).toEqual({ kind: "unknown", reason })
  })

  it("is unknown with two live matches", async () => {
    seed()
    seed({ amount: 500 })
    expect(await lookup()).toEqual({
      kind: "unknown",
      reason: "several_charges",
    })
  })

  it.each([
    ["no outcome", { outcome: undefined }],
    ["an unknown outcome", { outcome: { type: "en_revision" } }],
    ["no capture", { capture: false }],
    ["empty metadata", { metadata: {} }],
    ["no date", { creation_date: null }],
    ["a nonsense date", { creation_date: 0 }],
  ])("fails on a recent charge with %s", async (_name, over) => {
    seed(over)
    expect(await lookup()).toEqual({
      kind: "failed",
      reason: "unreadable_charge",
    })
  })

  it("ignores an unclear charge that is old", async () => {
    seed({ at: minutesAgo(30), metadata: {}, outcome: undefined })
    expect(await lookup()).toEqual({ kind: "none" })
  })

  it("fetches by id what the list leaves out", async () => {
    culqi.listOmits = ["metadata", "amount_refunded"]
    seed({ metadata: theirs })
    const charge = seed()
    expect(await lookup()).toMatchObject({
      kind: "adopt",
      charge: { id: charge.id },
    })
  })

  it("fails when that fetch fails", async () => {
    culqi.listOmits = ["metadata"]
    seed()
    culqi.script("getCharge", { status: 500 })
    expect(await lookup()).toEqual({
      kind: "failed",
      reason: "detail_unavailable",
    })
  })

  it.each([
    { status: 500 },
    { status: 429 },
    { rawBody: "{}" },
    { rawBody: "oops", status: 200 },
    "drop",
  ] as const)("fails when the list answers %p", async (action) => {
    seed()
    culqi.script("listCharges", action)
    expect(await lookup()).toEqual({
      kind: "failed",
      reason: "list_unavailable",
    })
  })

  it("fails when the budget runs out", async () => {
    culqi.script("listCharges", { delayMs: 500 })
    expect((await lookup({}, 100)).kind).toBe("failed")
  })

  it("fails on a list that is not newest first", async () => {
    seed({ metadata: theirs, at: minutesAgo(25) })
    seed({ metadata: theirs })
    culqi.charges.reverse()
    expect(await lookup()).toEqual({ kind: "failed", reason: "unordered_list" })
  })

  it("pages with after until charges are old", async () => {
    const charge = seed({ at: minutesAgo(10) })
    for (let i = 0; i < 120; i++) seed({ metadata: theirs })
    expect(await lookup()).toMatchObject({ charge: { id: charge.id } })
    expect(culqi.requests[1].query.after).toHaveLength(25)
  })

  it("stops paging at the first old charge", async () => {
    for (let i = 0; i < 120; i++) seed({ metadata: theirs, at: minutesAgo(25) })
    seed({ metadata: theirs })
    expect(await lookup()).toEqual({ kind: "none" })
    expect(culqi.requests).toHaveLength(1)
  })

  it("fails at the page limit", async () => {
    for (let i = 0; i < 501; i++) seed({ metadata: theirs })
    expect(await lookup()).toEqual({ kind: "failed", reason: "page_limit" })
  })

  it("is unknown when it found a match but could not finish", async () => {
    for (let i = 0; i < 120; i++) seed({ metadata: theirs })
    seed({ at: minutesAgo(0) })
    culqi.script("listCharges", "approve", { status: 500 })
    expect(await lookup()).toEqual({
      kind: "unknown",
      reason: "incomplete_search",
    })
  })

  describe("across customers", () => {
    const other = "luis@example.com"
    const odd = { outcome: { type: "en_revision" } }
    const fetches = () =>
      culqi.requests.filter((r) => r.path.startsWith("/v2/charges/"))

    it("does not charge again after a lost answer and a new email", async () => {
      const client = createCulqiClient({
        baseUrl: culqi.baseUrl,
        secretKey: culqi.secretKey,
      })
      const charge = (email: string) =>
        client.createCharge({
          amountCents: 10000,
          currency: "pen",
          email,
          sourceId: culqi.newToken(),
          sessionId: "payses_1",
          paymentCollectionId: "pay_col_1",
        })
      culqi.script("createCharge", "drop")
      await charge("anna@example.com")
      // The provider charges only on `none`.
      const result = await lookup({ now: new Date() })
      if (result.kind === "none") await charge("ana@example.com")
      expect(culqi.chargePosts()).toBe(1)
      expect(result.kind).toBe("adopt")
    })

    it.each([other, "ana@example.com"])(
      "is not blocked by another checkout's odd charge (%s)",
      async (email) => {
        seed({ metadata: theirs, email, ...odd })
        expect(await lookup()).toEqual({ kind: "none" })
        expect(fetches()).toHaveLength(0)
      },
    )

    it("skips a charge without metadata under another email", async () => {
      seed({ metadata: {}, email: other })
      expect(await lookup()).toEqual({ kind: "none" })
      expect(fetches()).toHaveLength(1)
    })

    it.each([
      ["the same email", "ana@example.com"],
      ["the same email in another case", "Ana@Example.com"],
      ["no email", undefined],
    ])("fails on a charge without metadata with %s", async (_name, email) => {
      seed({ metadata: {}, email })
      expect(await lookup()).toEqual({
        kind: "failed",
        reason: "unreadable_charge",
      })
    })

    it("finds its charge by id under another email", async () => {
      culqi.listOmits = ["metadata"]
      const charge = seed({ email: other })
      expect(await lookup()).toMatchObject({
        kind: "adopt",
        charge: { id: charge.id },
      })
    })

    it("skips a charge already denied, whatever its shape", async () => {
      const denied = seed({ capture: false, ...odd })
      expect(await lookup({ deniedChargeIds: [denied.id] })).toEqual({
        kind: "none",
      })
      expect(fetches()).toHaveLength(0)
    })

    it("needs the id to pass an undocumented denial", async () => {
      culqi.script("createCharge", { decline: "x", undocumented: true })
      const answer = await createCulqiClient({
        baseUrl: culqi.baseUrl,
        secretKey: culqi.secretKey,
      }).createCharge({
        amountCents: 10000,
        currency: "pen",
        email: "ana@example.com",
        sourceId: culqi.newToken(),
        sessionId: "payses_1",
        paymentCollectionId: "pay_col_1",
      })
      const outcome = classifyChargeAnswer(answer)
      const id = outcome.kind === "declined" ? outcome.chargeId : undefined
      const later = { now: new Date() }
      expect((await lookup(later)).kind).toBe("failed")
      expect(await lookup({ ...later, deniedChargeIds: [String(id)] })).toEqual(
        { kind: "none" },
      )
    })

    it("does not skip a denied id that shows as approved", async () => {
      const charge = seed({ email: other })
      expect(await lookup({ deniedChargeIds: [charge.id] })).toMatchObject({
        kind: "adopt",
        charge: { id: charge.id },
      })
    })

    it("never returns the email", async () => {
      seed({ email: other })
      expect(JSON.stringify(await lookup())).not.toContain("@")
    })
  })

  describe("refunded matches", () => {
    it.each([
      ["Completa", 10000],
      ["completa", 10000],
    ])("ignores a fully %s refund", async (status, amount) => {
      refund(seed().id, amount, status)
      expect(await lookup()).toEqual({ kind: "none" })
    })

    it("takes the larger of the list and amount_refunded", async () => {
      const charge = seed()
      refund(charge.id, 4000)
      charge.amount_refunded = 10000
      expect(await lookup()).toEqual({ kind: "none" })
    })

    it.each([
      ["Completa", 4000],
      ["Pendiente", 10000],
      ["Rechazado", 10000],
      ["otro", 10000],
    ])("is unknown after a %s refund of %i", async (status, amount) => {
      refund(seed().id, amount, status)
      expect(await lookup()).toEqual({
        kind: "unknown",
        reason: "refund_unconfirmed",
      })
    })

    it("is unknown when amount_refunded has no listed refund", async () => {
      seed({ amount_refunded: 10000 })
      expect(await lookup()).toEqual({
        kind: "unknown",
        reason: "refund_unconfirmed",
      })
    })

    it("is unknown when the refunds cannot be read", async () => {
      seed()
      culqi.script("listRefunds", { status: 500 })
      expect(await lookup()).toEqual({
        kind: "unknown",
        reason: "refunds_unreadable",
      })
    })

    it("adopts the live charge next to a refunded one", async () => {
      refund(seed().id, 10000)
      const live = seed()
      expect(await lookup()).toMatchObject({
        kind: "adopt",
        charge: { id: live.id },
      })
    })
  })
})

describe("lookupCharge from an earlier start", () => {
  it("reaches back to `since` when it is older than the window", async () => {
    const charge = seed({ at: minutesAgo(40) })
    expect(await lookup({ since: new Date(minutesAgo(45)) })).toMatchObject({
      kind: "adopt",
      charge: { id: charge.id },
    })
  })

  it("never narrows the window", async () => {
    seed({ at: minutesAgo(10) })
    expect((await lookup({ since: new Date(minutesAgo(1)) })).kind).toBe(
      "adopt",
    )
  })
})
