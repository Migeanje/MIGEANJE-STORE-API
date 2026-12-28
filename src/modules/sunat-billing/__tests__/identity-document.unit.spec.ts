import { SunatBillingRuleError } from "../domain/errors"
import {
  customerName,
  documentNumber,
  fiscalAddress,
  isValidRuc,
} from "../domain/identity-document"

describe("identity documents (S10.2)", () => {
  it.each([
    ["dni", "12345678", "12345678"],
    ["ce", "001234567", "001234567"],
    ["ce", " ab1234567cd ", "AB1234567CD"],
    ["ce", "A".repeat(12), "A".repeat(12)],
    ["ruc", "20131312955", "20131312955"],
  ] as const)("accepts a %s %j", (type, raw, expected) => {
    expect(documentNumber(type, raw)).toBe(expected)
  })

  it.each([
    ["dni", "1234567"],
    ["dni", "123456789"],
    ["dni", "1234567A"],
    ["dni", " 12345678"],
    ["ce", "A".repeat(8)],
    ["ce", "A".repeat(13)],
    ["ce", "AB-1234567"],
    ["ruc", "20131312954"],
    ["ruc", "2013131295"],
    ["ruc", "30131312955"],
  ] as const)("refuses a %s %j without echoing it", (type, raw) => {
    expect(() => documentNumber(type, raw)).toThrow(SunatBillingRuleError)
    try {
      documentNumber(type, raw)
    } catch (error) {
      expect((error as Error).message).not.toContain(raw.trim())
    }
  })

  // Check digits worked out by hand with weights 5,4,3,2,7,6,5,4,3,2.
  it.each([
    "20131312955", // SUNAT
    "20100047218", // Banco de Crédito del Perú
    "10000000120", // 11 - (sum % 11) = 10 -> 0
    "20000000001", // 11 - (sum % 11) = 1
    "10000000201", // 11 - (sum % 11) = 11 -> 1
  ])("accepts the check digit of %s", (ruc) => {
    expect(isValidRuc(ruc)).toBe(true)
  })

  it.each([
    "20131312950",
    "10000000121",
    "10000000200",
    "15000000001",
    "2013131295A",
  ])("refuses %s", (ruc) => {
    expect(isValidRuc(ruc)).toBe(false)
  })

  it("trims the name and the address and bounds their length", () => {
    expect(customerName("  Ana Quispe ")).toBe("Ana Quispe")
    expect(customerName("ñ".repeat(150))).toHaveLength(150)
    expect([...customerName("😀".repeat(150))]).toHaveLength(150)
    expect(fiscalAddress(" Av. Arequipa 100 ")).toBe("Av. Arequipa 100")
    expect(fiscalAddress("a".repeat(200))).toHaveLength(200)
    for (const name of ["", "   ", "\n\t", "a".repeat(151), "Ana\u0000"]) {
      expect(() => customerName(name)).toThrow(SunatBillingRuleError)
    }
    for (const address of ["", "  ", "a".repeat(201), "Av\u0000"]) {
      expect(() => fiscalAddress(address)).toThrow(SunatBillingRuleError)
    }
  })
})
