import { BigNumber, MedusaError } from "@medusajs/framework/utils"
import {
  assertCulqiSessionMatchesCart,
  checkCulqiPayment,
} from "../culqi-payment-check"

const MISMATCH = "The payment session does not match the cart"
const UNPAID = "The order of this cart has no authorized or captured payment"

type Overrides = {
  cart?: Record<string, unknown>
  data?: Record<string, unknown>
  session?: Record<string, unknown>
}

const cartWith = ({ cart, data, session }: Overrides = {}) => ({
  id: "cart_1",
  email: "Buyer@Example.com",
  currency_code: "pen",
  total: 118.1,
  payment_collection: {
    id: "pay_col_1",
    payment_sessions: [
      {
        provider_id: "pp_culqi_culqi",
        status: "pending",
        data: {
          amount_cents: 11810,
          currency_code: "pen",
          payment_collection_id: "pay_col_1",
          client: { email: "  buyer@example.COM " },
          ...data,
        },
        ...session,
      },
    ],
  },
  ...cart,
})

const failure = (overrides: Overrides): MedusaError => {
  try {
    assertCulqiSessionMatchesCart(cartWith(overrides))
  } catch (error) {
    return error as MedusaError
  }
  throw new Error("expected a mismatch")
}

describe("Culqi session against the cart (M14)", () => {
  it.each([
    ["a number total", 118.1],
    ["a BigNumber total", new BigNumber("118.10")],
    // Tax-inclusive arithmetic leaves noise past Medusa's 20 digits.
    [
      "a total within Medusa's precision",
      new BigNumber("118.099999999999999999999"),
    ],
  ])("accepts a matching session with %s", (_name, total) => {
    expect(() =>
      assertCulqiSessionMatchesCart(cartWith({ cart: { total } })),
    ).not.toThrow()
  })

  it.each<[string, Overrides]>([
    ["a lower amount", { data: { amount_cents: 11809 } }],
    ["a higher amount", { data: { amount_cents: 11811 } }],
    ["a missing amount", { data: { amount_cents: undefined } }],
    ["a string amount", { data: { amount_cents: "11810" } }],
    ["a total with a fraction of a céntimo", { cart: { total: 118.1001 } }],
    [
      "a missing total",
      { cart: { total: undefined }, data: { amount_cents: 0 } },
    ],
    ["another currency", { data: { currency_code: "usd" } }],
    [
      "a currency without a known exponent",
      { cart: { currency_code: "usd" }, data: { currency_code: "usd" } },
    ],
    ["another collection", { data: { payment_collection_id: "pay_col_2" } }],
    ["no collection", { data: { payment_collection_id: undefined } }],
    ["another email", { data: { client: { email: "other@example.com" } } }],
    ["no client", { data: { client: undefined } }],
    [
      "no email on either side",
      { cart: { email: null }, data: { client: {} } },
    ],
    ["no data", { session: { data: null } }],
  ])("refuses %s without personal data", (_name, overrides) => {
    const error = failure(overrides)
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toBe(MedusaError.Types.NOT_ALLOWED)
    expect(error.message).toBe(MISMATCH)
  })
})

describe("checkCulqiPayment", () => {
  const queryFor = (orderId?: string, payments: unknown[] = []) => {
    const graph = jest.fn(async ({ entity }: { entity: string }) => ({
      data:
        entity === "order_cart"
          ? orderId
            ? [{ order_id: orderId }]
            : []
          : [{ id: orderId, payment_collections: [{ payments }] }],
    }))
    return { graph: graph as never }
  }
  const stale = () => cartWith({ data: { amount_cents: 1 } })

  it("ignores a cart whose active session is another provider's", async () => {
    const query = queryFor()
    await checkCulqiPayment(
      cartWith({ session: { provider_id: "pp_system_default", data: {} } }),
      query,
    )
    expect(query.graph).not.toHaveBeenCalled()
  })

  it("picks the active session as core does: the first processable one", async () => {
    const cart = cartWith({ data: { amount_cents: 1 } })
    cart.payment_collection.payment_sessions.unshift({
      provider_id: "pp_system_default",
      status: "error",
      data: {} as never,
    })
    await expect(checkCulqiPayment(cart, queryFor())).rejects.toThrow(MISMATCH)
  })

  it("checks the session before the order exists", async () => {
    await expect(checkCulqiPayment(stale(), queryFor())).rejects.toThrow(
      MISMATCH,
    )
    await expect(
      checkCulqiPayment(cartWith(), queryFor()),
    ).resolves.toBeUndefined()
  })

  it.each(["authorized", "captured"])(
    "refuses an %s session that has no order",
    async (status) => {
      const logger = { error: jest.fn() }
      await expect(
        checkCulqiPayment(
          cartWith({ session: { status } }),
          queryFor(),
          logger,
        ),
      ).rejects.toThrow(/under review/)
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringMatching(
          /^culqi_payment_under_review .*cart_1.*pay_col_1/,
        ),
      )
    },
  )

  it("lets a repeated completion of a paid order through", async () => {
    await expect(
      checkCulqiPayment(stale(), queryFor("order_1", [{ id: "pay_1" }])),
    ).resolves.toBeUndefined()
  })

  it.each<[string, unknown[]]>([
    ["no payment", []],
    ["only a canceled payment", [{ id: "pay_1", canceled_at: new Date() }]],
  ])(
    "refuses a repeated completion of an order with %s",
    async (_n, payments) => {
      await expect(
        checkCulqiPayment(cartWith(), queryFor("order_1", payments)),
      ).rejects.toThrow(UNPAID)
    },
  )
})
