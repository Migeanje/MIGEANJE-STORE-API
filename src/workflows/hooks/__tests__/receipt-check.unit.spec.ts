import { MedusaError } from "@medusajs/framework/utils"
import { checkCartReceipt } from "../receipt-check"

const queryWith = (link: unknown, cart: unknown) => ({
  graph: jest.fn(async ({ entity }: { entity: string }) => ({
    data: entity === "order_cart" ? (link ? [link] : []) : [cart],
  })),
})

const run = (link: unknown, cart: unknown, billing: jest.Mock) =>
  checkCartReceipt("cart_1", queryWith(link, cart) as never, {
    assertReceiptAllowsCompletion: billing,
  })

describe("receipt check of completion (S10.6)", () => {
  it("skips a cart that already has its order", async () => {
    const billing = jest.fn()
    await run({ order_id: "order_1" }, { id: "cart_1" }, billing)
    expect(billing).not.toHaveBeenCalled()
  })

  it.each([
    ["no request", { id: "cart_1" }, null],
    ["a null type", { id: "cart_1", receipt_request: { type: null } }, null],
    [
      "a boleta",
      { id: "cart_1", receipt_request: { type: "boleta" } },
      "boleta",
    ],
  ])("asks the module about %s", async (_name, cart, type) => {
    const billing = jest.fn()
    await run(null, cart, billing)
    expect(billing).toHaveBeenCalledWith(type)
  })

  it("lets the module's refusal through", async () => {
    const refusal = new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "no",
      "receipt_required",
    )
    const billing = jest.fn(() => {
      throw refusal
    })
    await expect(run(null, { id: "cart_1" }, billing)).rejects.toBe(refusal)
  })
})
