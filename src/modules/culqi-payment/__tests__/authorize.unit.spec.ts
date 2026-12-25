import {
  EMAIL,
  freezeClock,
  type Harness,
  harness,
  setMinutes,
} from "./support"

let h: Harness
beforeEach(async () => {
  freezeClock()
  h = await harness()
})
afterEach(async () => {
  jest.useRealTimers()
  await h.culqi.close()
})

const opened = async () => {
  const session = await h.open()
  await session.pay()
  return session
}

const unknown = { charge_status: "unknown", decline_reason: "pending" }
const failed = { charge_status: "failed", decline_reason: "try_again" }

/** A charge posted with no answer and nothing listed: the session is unknown. */
const lostAttempt = async () => {
  const session = await opened()
  h.culqi.script("createCharge", { status: 500 })
  await session.authorize()
  await session.pay()
  return session
}

describe("authorizePayment: charging", () => {
  it("charges once and returns captured, without client", async () => {
    const session = await opened()
    const result = await session.authorize()

    expect(result.status).toBe("captured")
    expect(result.data).toMatchObject({
      charge_status: "captured",
      charge_id: h.culqi.charges[0].body.id,
      amount_cents: 10000,
      payment_collection_id: "pay_col_1",
    })
    expect(result.data).not.toHaveProperty("client")
    expect(h.culqi.chargePosts()).toBe(1)

    expect((await session.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(1)
  })

  it.each([
    [
      "refunded",
      (id: string) => h.culqi.addRefund({ charge_id: id, amount: 10000 }),
    ],
    [
      "of another amount",
      () => Object.assign(h.culqi.charges[0].body, { amount: 1 }),
    ],
    ["not found", () => void h.culqi.charges.splice(0)],
  ])(
    "is unknown, and never posts, for a stored charge that is %s",
    async (_name, change) => {
      const session = await opened()
      await session.authorize()
      change(session.data.charge_id)

      const result = await session.authorize()

      expect(result).toMatchObject({ status: "error", data: unknown })
      expect(h.culqi.chargePosts()).toBe(1)
    },
  )

  it.each([
    ["no token", { email: EMAIL }],
    ["no email", { token_id: "tkn_test_0000000000000001" }],
    ["a Yape token", { token_id: "ype_test_0000000000000001", email: EMAIL }],
  ])("refuses %s without calling Culqi", async (_name, client) => {
    const session = await h.open()
    await session.update(client)

    expect(await session.authorize()).toMatchObject({
      status: "error",
      data: failed,
    })
    expect(h.culqi.requests).toHaveLength(0)
  })

  it("sends a Yape token only when Yape is enabled", async () => {
    await h.culqi.close()
    h = await harness({ yapeEnabled: true })
    const session = await h.open()
    await session.update({
      token_id: "ype_test_0000000000000001",
      email: EMAIL,
    })
    expect((await session.authorize()).status).toBe("captured")
  })

  it("adopts the charge when the answer is lost", async () => {
    const session = await opened()
    h.culqi.script("createCharge", "drop")
    expect((await session.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(1)
  })

  it("adopts on retry after a lost answer and a failed second lookup", async () => {
    const session = await opened()
    h.culqi.script("listCharges", "approve", { status: 500 })
    h.culqi.script("createCharge", "drop")
    expect(await session.authorize()).toMatchObject({
      status: "error",
      data: unknown,
    })

    await session.pay()
    expect((await session.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(1)
  })

  it("is unknown when the answer is ambiguous and the lookup finds nothing", async () => {
    const session = await opened()
    h.culqi.script("createCharge", { status: 500 })

    const result = await session.authorize()

    expect(result).toMatchObject({ status: "error", data: unknown })
    expect(result.data.charge_id).toBeFalsy()
    expect(result.data.attempted_at).toBe(Date.now())
  })

  it("is unknown when the approved charge differs from the session", async () => {
    const session = await opened()
    h.culqi.script("createCharge", {
      rawBody: JSON.stringify({
        object: "charge",
        id: "chr_test_other",
        amount: 1,
        currency_code: "PEN",
        capture: true,
        outcome: { type: "venta_exitosa" },
      }),
    })
    expect(await session.authorize()).toMatchObject({
      status: "error",
      data: { ...unknown, charge_id: "chr_test_other" },
    })
  })
})

describe("authorizePayment: retrying an unknown session", () => {
  it("does not trust an empty lookup at 1 minute", async () => {
    const session = await lostAttempt()
    setMinutes(1)
    expect(await session.authorize()).toMatchObject({
      status: "error",
      data: unknown,
    })
    expect(h.culqi.chargePosts()).toBe(1)
  })

  it("charges at 5 minutes when nothing is listed", async () => {
    const session = await lostAttempt()
    setMinutes(5)
    expect((await session.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(2)
  })

  it("reaches back to the attempt at 25 minutes and adopts", async () => {
    const session = await lostAttempt()
    const charge = h.seedCharge()
    setMinutes(25)

    const result = await session.authorize()

    expect(result.data.charge_id).toBe(charge.id)
    expect(result.status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(1)
  })

  it("still reaches back after a lookup that could not settle", async () => {
    const session = await opened()
    h.seedCharge({ amount: 500, at: Date.now() - 19 * 60_000 })
    expect(await session.authorize()).toMatchObject({ data: unknown })

    setMinutes(10)
    expect(await session.authorize()).toMatchObject({ data: unknown })
    expect(h.culqi.chargePosts()).toBe(0)
  })

  it("stays unknown when Culqi rejects the retried request", async () => {
    const session = await lostAttempt()
    setMinutes(5)
    h.culqi.script("createCharge", { status: 422 })
    expect(await session.authorize()).toMatchObject({ data: unknown })
  })

  it("stays unknown when the lookup fails, and when client data is unusable", async () => {
    const session = await lostAttempt()
    setMinutes(5)
    h.culqi.script("listCharges", { status: 500 })
    expect(await session.authorize()).toMatchObject({ data: unknown })
    session.data.client = {}
    expect(await session.authorize()).toMatchObject({ data: unknown })
    expect(h.culqi.chargePosts()).toBe(1)
  })
})

describe("authorizePayment: lookup before charging", () => {
  it.each([{ status: 500 }, { status: 429 }])(
    "posts nothing when the lookup fails with %p",
    async (action) => {
      const session = await opened()
      h.culqi.script("listCharges", action)
      expect(await session.authorize()).toMatchObject({
        status: "error",
        data: failed,
      })
      expect(h.culqi.chargePosts()).toBe(0)
    },
  )
})

describe("authorizePayment: declines", () => {
  it("records the decline and lets a new token succeed", async () => {
    const session = await opened()
    h.culqi.script("createCharge", {
      decline: "insufficient_funds",
      undocumented: true,
    })
    const first = await session.authorize()

    expect(first).toMatchObject({
      status: "error",
      data: {
        charge_status: "declined",
        decline_reason: "declined",
        denied_charge_ids: [h.culqi.charges[0].body.id],
      },
    })
    expect(first.data.charge_id).toBeFalsy()

    await session.pay()
    expect((await session.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(2)
  })

  it("reports a rejected request as try_again", async () => {
    const session = await opened()
    h.culqi.script("createCharge", { status: 422 })
    expect(await session.authorize()).toMatchObject({
      status: "error",
      data: failed,
    })
  })

  it("logs culqi_charge_failed and leaks no secret, token or email", async () => {
    const session = await h.open()
    const token = await session.pay()
    h.culqi.script("createCharge", { decline: "stolen_card" })
    const declined = await session.authorize()

    const line = h.logs.find((log) => log.includes("culqi_charge_failed"))
    expect(line).toContain('"session_id":"payses_1"')
    expect(line).toContain(`"charge_id":"${h.culqi.charges[0].body.id}"`)
    expect(line).toContain('"type":"card_error"')
    expect(line).toContain('"decline_code":"stolen_card"')

    const next = await session.pay()
    h.culqi.script("createCharge", "drop")
    const captured = await session.authorize()
    const leaked = JSON.stringify([h.logs, declined.data, captured.data])
    for (const secret of [h.culqi.secretKey, token, next, EMAIL]) {
      expect(leaked).not.toContain(secret)
    }
    expect(captured.status).toBe("captured")
  })
})

const AUTH = { eci: "05", xid: "x1", cavv: "c1" }

describe("authorizePayment: 3DS", () => {
  const sent = () =>
    h.culqi.requests
      .filter((request) => request.method === "POST")
      .map((request) => request.body?.authentication_3DS)

  it("keeps waiting for 3DS when the lookup fails, and then sends it", async () => {
    const session = await h.open()
    await session.pay()
    h.culqi.script("createCharge", "review")
    await session.authorize()
    await session.update({ authentication_3DS: AUTH })

    h.culqi.script("listCharges", { status: 500 })
    expect(await session.authorize()).toMatchObject({
      status: "requires_more",
      data: { charge_status: "requires_3ds", decline_reason: "try_again" },
    })

    expect((await session.authorize()).status).toBe("captured")
  })

  it("asks for authentication, then sends it with the same token", async () => {
    const session = await opened()
    h.culqi.script("createCharge", "review")
    expect(await session.authorize()).toMatchObject({
      status: "requires_more",
      data: { charge_status: "requires_3ds" },
    })

    await session.update({ authentication_3DS: AUTH })
    expect((await session.authorize()).status).toBe("captured")
    expect(sent()).toEqual([undefined, AUTH])
  })

  it("fails when Culqi asks for authentication again", async () => {
    const session = await opened()
    h.culqi.script("createCharge", "review", {
      rawBody: '{"action_code":"REVIEW"}',
      status: 200,
    })
    await session.authorize()
    await session.update({ authentication_3DS: AUTH })

    expect(await session.authorize()).toMatchObject({
      status: "error",
      data: { decline_reason: "authentication_failed" },
    })
  })

  it("never sends stale authentication data with a new token", async () => {
    const session = await opened()
    h.culqi.script("createCharge", "review", { decline: "contact_issuer" })
    await session.authorize()
    await session.update({ authentication_3DS: AUTH })
    await session.authorize()

    await session.pay()
    h.culqi.script("createCharge", "review")
    expect((await session.authorize()).status).toBe("requires_more")
    // The storefront completes again without authenticating the new token.
    await session.authorize()

    expect(sent().slice(2)).toEqual([undefined, undefined])
  })
})
