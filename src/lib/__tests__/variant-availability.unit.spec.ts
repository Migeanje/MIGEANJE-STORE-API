import {
  BACKORDER_MAX_QUANTITY,
  IN_STOCK_MAX_QUANTITY,
  type VariantAvailabilityInput,
  variantAvailability,
} from "../variant-availability"

const offer = { lead_time_min_days: 3, lead_time_max_days: 7 }

const input = (
  changes: Partial<VariantAvailabilityInput> = {},
): VariantAvailabilityInput => ({
  is_apple_line: false,
  apple_line_purchasable: false,
  manage_inventory: true,
  allow_backorder: false,
  available: 0,
  offer: null,
  ...changes,
})

const unavailable = {
  status: "unavailable",
  lead_time_days: null,
  max_quantity: 0,
}

describe("variantAvailability (ADR 0007, decision 2)", () => {
  it("has the limits of decision 5", () => {
    expect([IN_STOCK_MAX_QUANTITY, BACKORDER_MAX_QUANTITY]).toEqual([5, 2])
  })

  it("row 1: an Apple line product is unavailable even with stock", () => {
    expect(
      variantAvailability(
        input({
          is_apple_line: true,
          available: 10,
          allow_backorder: true,
          offer,
        }),
      ),
    ).toEqual(unavailable)
  })

  it("row 1 does not apply when the Apple line is purchasable", () => {
    expect(
      variantAvailability(
        input({
          is_apple_line: true,
          apple_line_purchasable: true,
          available: 1,
        }),
      ).status,
    ).toBe("in_stock")
  })

  it("row 2: manage_inventory off is unavailable", () => {
    expect(
      variantAvailability(input({ manage_inventory: false, available: 10 })),
    ).toEqual(unavailable)
  })

  it.each([
    [1, 1],
    [5, 5],
    [6, 5],
  ])("row 3: %i available sells at most %i", (available, max) => {
    expect(
      variantAvailability(input({ available, allow_backorder: true, offer })),
    ).toEqual({
      status: "in_stock",
      lead_time_days: null,
      max_quantity: max,
    })
  })

  it("row 4: backorder with the offer's lead time", () => {
    expect(
      variantAvailability(input({ allow_backorder: true, offer })),
    ).toEqual({
      status: "backorder",
      lead_time_days: { min: 3, max: 7 },
      max_quantity: 2,
    })
  })

  it.each([
    ["no stock and no backorder", { offer }],
    ["backorder without an offer", { allow_backorder: true }],
  ])("row 5: %s", (_name, changes) => {
    expect(variantAvailability(input(changes))).toEqual(unavailable)
  })
})
