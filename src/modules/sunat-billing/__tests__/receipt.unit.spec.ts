import { SunatBillingRuleError } from "../domain/errors"
import {
  assertReceiptReady,
  nextReceipt,
  type ReceiptFields,
} from "../domain/receipt"

const contact: ReceiptFields = {
  type: null,
  document_type: "dni",
  document_number: "12345678",
  customer_name: "Ana Quispe",
  fiscal_address: null,
}

const factura: ReceiptFields = {
  type: "factura",
  document_type: "ruc",
  document_number: "20131312955",
  customer_name: "Migeanje SAC",
  fiscal_address: "Av. Arequipa 100",
}

const facturaInput = {
  type: "factura" as const,
  document_number: factura.document_number,
  customer_name: " Migeanje SAC ",
  fiscal_address: " Av. Arequipa 100 ",
}

const codeOf = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(SunatBillingRuleError)
    return (error as SunatBillingRuleError).code
  }
  throw new Error("expected a broken rule")
}

describe("receipt transitions (S10.2)", () => {
  const off = { facturas: false }
  const on = { facturas: true }

  it("writes a contact step with a null type, over any previous receipt", () => {
    const input = {
      type: null,
      document_type: "dni" as const,
      document_number: "12345678",
      customer_name: " Ana Quispe ",
    }
    expect(nextReceipt(null, input, off)).toEqual(contact)
    expect(nextReceipt(factura, input, on)).toEqual(contact)
    expect(nextReceipt({ ...contact, type: "boleta" }, input, off)).toEqual(
      contact,
    )
  })

  it("turns a contact into a boleta, and repeating it changes nothing", () => {
    const boleta = { ...contact, type: "boleta" }
    expect(nextReceipt(contact, { type: "boleta" }, off)).toEqual(boleta)
    expect(
      nextReceipt(boleta as ReceiptFields, { type: "boleta" }, off),
    ).toEqual(boleta)
  })

  it.each([
    ["no request yet", null],
    ["the RUC of a factura", factura],
  ])("refuses a boleta with %s", (_name, current) => {
    expect(codeOf(() => nextReceipt(current, { type: "boleta" }, on))).toBe(
      "receipt_contact_required",
    )
  })

  it("refuses a factura while the flag is off", () => {
    expect(codeOf(() => nextReceipt(contact, facturaInput, off))).toBe(
      "factura_not_enabled",
    )
  })

  it("replaces the contact with the RUC when facturas are on", () => {
    expect(nextReceipt(contact, facturaInput, on)).toEqual(factura)
    expect(nextReceipt(null, facturaInput, on)).toEqual(factura)
  })

  it("completes only with a receipt type the regime allows", () => {
    expect(codeOf(() => assertReceiptReady(null, off))).toBe("receipt_required")
    expect(codeOf(() => assertReceiptReady("factura", off))).toBe(
      "factura_not_enabled",
    )
    expect(() => assertReceiptReady("boleta", off)).not.toThrow()
    expect(() => assertReceiptReady("factura", on)).not.toThrow()
  })
})
