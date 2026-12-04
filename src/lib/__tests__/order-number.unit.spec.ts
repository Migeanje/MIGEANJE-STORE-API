import {
  formatOrderNumber,
  limaYearOf,
  MAX_DISPLAY_ID,
  parseOrderNumber,
} from "../order-number"

describe("formatOrderNumber (ADR 0002, decision 1)", () => {
  it("pads display_id to six digits and prefixes the Lima year", () => {
    expect(formatOrderNumber(412, "2026-03-10T15:00:00.000Z")).toEqual(
      "MG-2026-000412",
    )
    expect(formatOrderNumber(1, new Date("2026-03-10T15:00:00.000Z"))).toEqual(
      "MG-2026-000001",
    )
  })

  it("uses the Lima year, not the UTC year (ADR example)", () => {
    // 2026-12-31 23:30 in Lima (UTC-5) is 2027-01-01 04:30 UTC.
    expect(formatOrderNumber(412, "2027-01-01T04:30:00.000Z")).toEqual(
      "MG-2026-000412",
    )
    expect(formatOrderNumber(412, "2026-12-31T23:30:00-05:00")).toEqual(
      "MG-2026-000412",
    )
  })

  it("moves to the next year at midnight in Lima", () => {
    expect(formatOrderNumber(7, "2027-01-01T05:00:00.000Z")).toEqual(
      "MG-2027-000007",
    )
    expect(limaYearOf("2027-01-01T04:59:59.999Z")).toEqual(2026)
    expect(limaYearOf("2027-01-01T05:00:00.000Z")).toEqual(2027)
  })

  it("accepts display_id 999999 and rejects anything above (ADR 0002, consequences)", () => {
    expect(MAX_DISPLAY_ID).toEqual(999999)
    expect(formatOrderNumber(999999, "2026-03-10T15:00:00.000Z")).toEqual(
      "MG-2026-999999",
    )
    expect(() =>
      formatOrderNumber(1000000, "2026-03-10T15:00:00.000Z"),
    ).toThrow("display_id 1000000 does not fit the MG-YYYY-NNNNNN format")
  })

  it.each([0, -1, 1.5, Number.NaN])("rejects display_id %p", (displayId) => {
    expect(() =>
      formatOrderNumber(displayId, "2026-03-10T15:00:00.000Z"),
    ).toThrow()
  })

  it("rejects an invalid date", () => {
    expect(() => formatOrderNumber(1, "not a date")).toThrow()
  })
})

describe("parseOrderNumber (ADR 0002, decision 4)", () => {
  it("returns the year and the display_id", () => {
    expect(parseOrderNumber("MG-2026-000412")).toEqual({
      year: 2026,
      displayId: 412,
    })
  })

  it("trims surrounding whitespace", () => {
    expect(parseOrderNumber("  MG-2026-000412\n")).toEqual({
      year: 2026,
      displayId: 412,
    })
  })

  it.each([
    "",
    "mg-2026-000412",
    "MG2026000412",
    "MG-2026-412",
    "MG-26-000412",
    "MG-2026-0004123",
    "MG-2026-000000",
    "MG-2026-00041a",
    "XX-2026-000412",
    "MG-2026-000412 extra",
    "MG- 2026-000412",
  ])("rejects %p", (text) => {
    expect(parseOrderNumber(text)).toBeNull()
  })

  it.each([undefined, null, 412, {}])("rejects the non-string %p", (value) => {
    expect(parseOrderNumber(value as never)).toBeNull()
  })

  it("round-trips the formatter", () => {
    const number = formatOrderNumber(98765, "2026-06-01T12:00:00.000Z")
    expect(parseOrderNumber(number)).toEqual({ year: 2026, displayId: 98765 })
  })
})
