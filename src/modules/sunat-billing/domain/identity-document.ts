/**
 * The buyer's documents and comprobante texts, as the storefront's receipt
 * schemas validate them (docs/data-model/sunat-billing.md).
 */
import { SunatBillingRuleError } from "./errors"

export const DOCUMENT_TYPES = ["dni", "ce", "ruc"] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]
export type ContactDocumentType = Exclude<DocumentType, "ruc">

export const DOCUMENT_PATTERNS: Record<DocumentType, string> = {
  dni: "^[0-9]{8}$",
  ce: "^[A-Z0-9]{9,12}$",
  ruc: "^(10|20)[0-9]{9}$",
}

export const CUSTOMER_NAME_MAX = 150
export const FISCAL_ADDRESS_MAX = 200

const RUC_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]

/** An 11-digit RUC of a person (10) or company (20) with its check digit. */
export const isValidRuc = (ruc: string): boolean => {
  if (!new RegExp(DOCUMENT_PATTERNS.ruc).test(ruc)) return false
  const sum = RUC_WEIGHTS.reduce(
    (total, weight, index) => total + weight * Number(ruc[index]),
    0,
  )
  // Modulo 11: a remainder of 10 stands for 0 and one of 11 for 1.
  const check = (11 - (sum % 11)) % 10
  return check === Number(ruc[10])
}

/** The document as stored. Only a CE is trimmed and uppercased first. */
export const documentNumber = (type: DocumentType, raw: string): string => {
  const value = type === "ce" ? raw.trim().toUpperCase() : raw
  const valid =
    type === "ruc"
      ? isValidRuc(value)
      : new RegExp(DOCUMENT_PATTERNS[type]).test(value)
  if (!valid) {
    throw new SunatBillingRuleError(`Invalid ${type} document number`)
  }
  return value
}

const boundedText = (field: string, raw: string, max: number): string => {
  const value = raw.trim()
  // Characters as PostgreSQL counts them. It cannot store a NUL.
  const length = [...value].length
  if (length === 0 || length > max || value.includes("\u0000")) {
    throw new SunatBillingRuleError(
      `${field} must have between 1 and ${max} characters`,
    )
  }
  return value
}

export const customerName = (raw: string): string =>
  boundedText("customer_name", raw, CUSTOMER_NAME_MAX)

export const fiscalAddress = (raw: string): string =>
  boundedText("fiscal_address", raw, FISCAL_ADDRESS_MAX)
