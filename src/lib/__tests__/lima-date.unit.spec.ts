import { LIMA_TIME_ZONE, limaDate } from "../lima-date"

describe("limaDate", () => {
  it.each([
    ["2026-10-03T04:59:59.999Z", "2026-10-02"],
    ["2026-10-03T05:00:00.000Z", "2026-10-03"],
    ["2027-01-01T04:59:59.999Z", "2026-12-31"],
    ["2027-01-01T05:00:00.000Z", "2027-01-01"],
  ])("%s is %s in Lima", (instant, date) => {
    expect(limaDate(new Date(instant))).toBe(date)
  })

  it("refuses an invalid instant", () => {
    expect(() => limaDate(new Date("nope"))).toThrow("Expected a valid instant")
    expect(LIMA_TIME_ZONE).toBe("America/Lima")
  })
})
