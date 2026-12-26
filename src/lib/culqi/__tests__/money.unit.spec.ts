import { BigNumber } from "@medusajs/framework/utils"
import { CulqiAmountError, toCentimos, toChargeCentimos } from "../money"

describe("toCentimos (strict, used for refunds)", () => {
  it.each([
    ["248.90", 24890],
    ["1.1", 110],
    [1.1, 110],
    ["0.5", 50],
    ["1.15000000000000000", 115],
    ["0", 0],
    [{ value: "248.90000000000000000", precision: 20 }, 24890],
    [new BigNumber("19.99"), 1999],
  ])("parses %p without float math", (amount, expected) => {
    expect(toCentimos(amount)).toBe(expected)
  })

  it.each(["0.999", "1.00000000000000001", 0.1 + 0.2, "-1", "1e3", "", "abc"])(
    "throws on %p",
    (amount) => {
      expect(() => toCentimos(amount)).toThrow(CulqiAmountError)
    },
  )

  it("throws on values that are not amounts or exceed safe integers", () => {
    for (const amount of [null, undefined, {}, Number.NaN, "90071992547410"]) {
      expect(() => toCentimos(amount)).toThrow(CulqiAmountError)
    }
  })
})

describe("toChargeCentimos", () => {
  it("accepts the Culqi charge bounds", () => {
    expect(toChargeCentimos("1.00")).toBe(100)
    expect(toChargeCentimos("99999.00")).toBe(9_999_900)
  })

  it.each(["0.99", "99999.01", "100000.00"])("throws on %p", (amount) => {
    expect(() => toChargeCentimos(amount)).toThrow(CulqiAmountError)
  })
})
