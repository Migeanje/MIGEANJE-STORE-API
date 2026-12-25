import { generateEntityId } from "@medusajs/framework/utils"
import { freezeClock, type Harness, harness, setMinutes } from "./support"

let h: Harness
beforeEach(async () => {
  freezeClock()
  h = await harness()
})
afterEach(async () => {
  jest.useRealTimers()
  await h.culqi.close()
})

/** A session of a real payment collection, with a token ready. */
const opened = async (collectionId: string, sessionId: string) => {
  const session = await h.open({}, 100, { collectionId, sessionId })
  await session.pay()
  return session
}

const chargeFor = (collectionId: string) =>
  h.seedCharge({
    metadata: {
      medusa_session_id: "payses_first",
      medusa_payment_collection_id: collectionId,
    },
  })

describe("the lookup reaches back to the payment collection", () => {
  it.each([25, 180])(
    "adopts the first charge %p minutes later on a replaced session",
    async (minutes) => {
      const collection = generateEntityId(undefined, "pay_col")
      const first = await opened(collection, "payses_first")
      h.culqi.script("createCharge", { status: 500 })
      expect((await first.authorize()).data.charge_status).toBe("unknown")
      const charge = chargeFor(collection)

      setMinutes(minutes)
      const second = await opened(collection, "payses_second")
      const result = await second.authorize()

      expect(h.culqi.chargePosts()).toBe(1)
      expect(result).toMatchObject({
        status: "captured",
        data: { charge_id: charge.id },
      })
    },
  )

  it("adopts after a process died with the charge made and nothing saved", async () => {
    const collection = generateEntityId(undefined, "pay_col")
    const session = await opened(collection, "payses_first")
    const charge = chargeFor(collection)

    setMinutes(25)
    const result = await session.authorize()

    expect(h.culqi.chargePosts()).toBe(0)
    expect(result).toMatchObject({
      status: "captured",
      data: { charge_id: charge.id },
    })
  })

  it("does not charge a replaced session while the first charge may be unlisted", async () => {
    const collection = generateEntityId(undefined, "pay_col")
    const first = await opened(collection, "payses_first")
    h.culqi.script("createCharge", { status: 500 })
    await first.authorize()

    setMinutes(1)
    const second = await opened(collection, "payses_second")
    expect((await second.authorize()).data.charge_status).toBe("unknown")
    expect(h.culqi.chargePosts()).toBe(1)

    setMinutes(3)
    expect((await second.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(2)
  })

  it("still charges a collection id it cannot read", async () => {
    const session = await opened("pay_col_1", "payses_first")
    setMinutes(25)
    expect((await session.authorize()).status).toBe("captured")
    expect(h.culqi.chargePosts()).toBe(1)
  })
})
