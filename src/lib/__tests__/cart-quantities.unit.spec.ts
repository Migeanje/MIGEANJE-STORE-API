import {
  findLimitViolation,
  hasBackorderOverride,
  toPositiveInteger,
  totalsByVariant,
  type VariantLimit,
} from "../cart-quantities"

const inStock = (max: number): VariantLimit => ({
  status: "in_stock",
  max_quantity: max,
})

const limits = (entries: Record<string, VariantLimit>) =>
  new Map(Object.entries(entries))

const line = (variant_id: string | null, quantity: unknown) => ({
  variant_id,
  quantity,
})

describe("cart quantities (ADR 0007, decision 5)", () => {
  it("reads numbers, strings and Medusa's big numbers exactly", () => {
    expect(toPositiveInteger(3)).toBe(3)
    expect(toPositiveInteger("3")).toBe(3)
    expect(toPositiveInteger("3.000")).toBe(3)
    expect(toPositiveInteger({ value: "3", precision: 20 })).toBe(3)
    expect(toPositiveInteger({ numeric: 3, raw: { value: "3" } })).toBe(3)
  })

  it.each([
    0,
    -1,
    1.5,
    "1.5",
    "0.9999999999999999999",
    { numeric: 1, raw: { value: "0.9999999999999999999" } },
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "",
    "abc",
    null,
    undefined,
    {},
  ])("refuses %p as a quantity", (value) => {
    expect(toPositiveInteger(value)).toBeNull()
  })

  it("sums every line of a variant, in line order", () => {
    const totals = totalsByVariant([line("b", 1), line("a", "2"), line("b", 3)])

    expect([...(totals ?? [])]).toEqual([
      ["b", 4],
      ["a", 2],
    ])
  })

  it("does not check the availability of a line without a variant", () => {
    expect([...(totalsByVariant([line(null, 9)]) ?? [])]).toEqual([])
  })

  it("refuses a fraction even when the sum is an integer", () => {
    expect(totalsByVariant([line("a", 0.5), line("a", 0.5)])).toBeNull()
    expect(totalsByVariant([line(null, 0.5)])).toBeNull()
  })

  it("accepts a total up to the limit and refuses one above it", () => {
    const availability = limits({ a: inStock(5) })
    expect(findLimitViolation(new Map([["a", 5]]), availability)).toBeNull()
    expect(findLimitViolation(new Map([["a", 6]]), availability)).toEqual({
      code: "quantity_limit",
      variant_id: "a",
    })
  })

  it("limits a backorder variant to 2 units", () => {
    const availability = limits({
      a: { status: "backorder", max_quantity: 2 },
    })
    expect(findLimitViolation(new Map([["a", 2]]), availability)).toBeNull()
    expect(findLimitViolation(new Map([["a", 3]]), availability)).toEqual({
      code: "quantity_limit",
      variant_id: "a",
    })
  })

  it("refuses an unavailable or invisible variant", () => {
    const availability = limits({
      a: { status: "unavailable", max_quantity: 0 },
    })
    for (const variant_id of ["a", "missing"]) {
      expect(
        findLimitViolation(new Map([[variant_id, 1]]), availability),
      ).toEqual({ code: "variant_unavailable", variant_id })
    }
  })

  it("answers the first violation in line order", () => {
    const totals = new Map([
      ["ok", 1],
      ["over", 6],
      ["gone", 1],
    ])
    expect(
      findLimitViolation(totals, limits({ ok: inStock(5), over: inStock(5) })),
    ).toEqual({ code: "quantity_limit", variant_id: "over" })
  })

  it("finds allow_backorder on an incoming item, whatever its value", () => {
    expect(hasBackorderOverride([{}, { allow_backorder: undefined }])).toBe(
      false,
    )
    for (const value of [true, false, null]) {
      expect(hasBackorderOverride([{}, { allow_backorder: value }])).toBe(true)
    }
  })
})
