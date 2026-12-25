import { COLLECTION_ID, type Harness, harness } from "./support"

let h: Harness
beforeEach(async () => {
  h = await harness()
})
afterEach(() => h.culqi.close())

const planted = {
  charge_id: "chr_test_planted",
  charge_status: "captured",
  decline_reason: "x",
  denied_charge_ids: ["chr_x"],
  refunds: [{ id: "ref_x", amount_cents: 1, status: "completa" }],
  attempted_at: 1,
  unknown_since: 1,
  threeds_token_hash: "x",
  threeds_stale_hash: "x",
  amount_cents: 1,
  currency_code: "usd",
}

describe("initiatePayment", () => {
  it("stores the amount and resets every owned key, ignoring planted values", async () => {
    const session = await h.open(planted, "248.90")
    expect(session.data).toEqual({
      payment_collection_id: COLLECTION_ID,
      amount_cents: 24890,
      currency_code: "pen",
      charge_status: null,
      charge_id: null,
      decline_reason: null,
      denied_charge_ids: null,
      refunds: null,
      canceled_cents: null,
      attempted_at: null,
      unknown_since: null,
      threeds_token_hash: null,
      threeds_stale_hash: null,
    })
    expect(h.culqi.requests).toHaveLength(0)
  })

  it("never adopts a planted charge id: the checkout is charged once", async () => {
    const session = await h.open({ charge_id: "chr_test_planted" })
    await session.pay()
    expect((await session.authorize()).status).toBe("captured")
    expect(session.data.charge_id).not.toBe("chr_test_planted")
    expect(h.culqi.chargePosts()).toBe(1)
  })

  it("requires the payment collection id", async () => {
    await expect(
      h.provider.initiatePayment({
        amount: 100,
        currency_code: "pen",
        data: { session_id: "payses_1" },
      }),
    ).rejects.toThrow(/payment collection/i)
  })

  it.each([0.999, 0.99, 100000])("refuses the amount %p", async (amount) => {
    await expect(h.open({}, amount)).rejects.toMatchObject({
      type: "invalid_data",
    })
  })
})

describe("updatePayment", () => {
  it("recomputes the amount, passes client through and resets nothing", async () => {
    const session = await h.open()
    session.data.charge_status = "unknown"
    session.data.unknown_since = 5
    const result = await session.update({ token_id: "tkn_1" }, "150.5")
    expect(result.status).toBe("pending")
    expect(result.data).toEqual({
      amount_cents: 15050,
      currency_code: "pen",
      client: { token_id: "tkn_1" },
    })
    expect(session.data.charge_status).toBe("unknown")
    expect(session.data.unknown_since).toBe(5)
    expect(h.culqi.requests).toHaveLength(0)
  })
})
