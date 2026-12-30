import { lookupCharge } from "../../../lib/culqi"
import { searchCheckoutCharge } from "../charge-search"

jest.mock("../../../lib/culqi", () => ({
  lookupCharge: jest.fn(async () => ({ kind: "none" })),
}))

// A real collection id: the first 10 characters are its creation time.
const COLLECTION = "pay_col_01J00000000000000000000000"
const CREATED = 1_717_986_918_400
const MARGIN = 5 * 60_000

const client = {} as never
const input = {
  email: "ana@example.com",
  sessionId: "payses_1",
  paymentCollectionId: COLLECTION,
  amountCents: 12990,
  currency: "pen",
}

const since = () =>
  (
    jest.mocked(lookupCharge).mock.calls[0][1].since as Date | undefined
  )?.getTime()

beforeEach(() => jest.clearAllMocks())

describe("searchCheckoutCharge", () => {
  it("searches from the collection's creation, less Culqi's clock margin", async () => {
    await searchCheckoutCharge(client, {
      ...input,
      deniedChargeIds: ["chr_denied"],
    })

    expect(since()).toBe(CREATED - MARGIN)
    expect(jest.mocked(lookupCharge).mock.calls[0][1]).toMatchObject({
      ...input,
      deniedChargeIds: ["chr_denied"],
      now: expect.any(Date),
    })
  })

  it("searches from an earlier unknown attempt", async () => {
    await searchCheckoutCharge(client, {
      ...input,
      unknownSince: CREATED - 1000,
    })

    expect(since()).toBe(CREATED - 1000 - MARGIN)
  })

  it("leaves the window alone when neither time is known", async () => {
    await searchCheckoutCharge(client, {
      ...input,
      paymentCollectionId: "pay_col_1",
    })

    expect(since()).toBeUndefined()
  })
})
