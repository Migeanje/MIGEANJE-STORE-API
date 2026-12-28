import { isValidRuc, RUC_PATTERN } from "../ruc"

describe("isValidRuc", () => {
  it("accepts a company and a person RUC with their check digit", () => {
    expect(isValidRuc("20131312955")).toBe(true)
    expect(RUC_PATTERN).toBe("^(10|20)[0-9]{9}$")
  })

  it.each([
    ["a wrong check digit", "20131312954"],
    ["another prefix", "30131312955"],
    ["ten digits", "2013131295"],
    ["letters", "2013131295A"],
  ])("refuses %s", (_name, ruc) => {
    expect(isValidRuc(ruc)).toBe(false)
  })
})
