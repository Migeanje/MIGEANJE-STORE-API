/**
 * The cart's receipt request through checkout: the contact step leaves `type`
 * null, the receipt step sets it (decision D5).
 */
import { SunatBillingRuleError } from "./errors"
import {
  type ContactDocumentType,
  customerName,
  type DocumentType,
  documentNumber,
  fiscalAddress,
} from "./identity-document"

export const RECEIPT_TYPES = ["boleta", "factura"] as const
export type ReceiptType = (typeof RECEIPT_TYPES)[number]

export type ReceiptFields = {
  type: ReceiptType | null
  document_type: DocumentType
  document_number: string
  customer_name: string
  fiscal_address: string | null
}

export type ReceiptInput =
  | {
      type: null
      document_type: ContactDocumentType
      document_number: string
      customer_name: string
    }
  | { type: "boleta" }
  | {
      type: "factura"
      document_number: string
      customer_name: string
      fiscal_address: string
    }

/** The regime flags that decide which receipts exist (ADR 0008). */
export type ReceiptFlags = { facturas: boolean }

const assertFacturaEnabled = ({ facturas }: ReceiptFlags) => {
  if (!facturas) {
    throw new SunatBillingRuleError(
      "Facturas are not enabled",
      "factura_not_enabled",
    )
  }
}

/** The request after applying one step to what the cart has now. */
export const nextReceipt = (
  current: ReceiptFields | null,
  input: ReceiptInput,
  flags: ReceiptFlags,
): ReceiptFields => {
  if (input.type === null) {
    return {
      type: null,
      document_type: input.document_type,
      document_number: documentNumber(
        input.document_type,
        input.document_number,
      ),
      customer_name: customerName(input.customer_name),
      fiscal_address: null,
    }
  }
  if (input.type === "boleta") {
    if (!current || current.document_type === "ruc") {
      throw new SunatBillingRuleError(
        "A boleta needs the contact document first",
        "receipt_contact_required",
      )
    }
    return {
      type: "boleta",
      document_type: current.document_type,
      document_number: current.document_number,
      customer_name: current.customer_name,
      fiscal_address: null,
    }
  }
  assertFacturaEnabled(flags)
  return {
    type: "factura",
    document_type: "ruc",
    document_number: documentNumber("ruc", input.document_number),
    customer_name: customerName(input.customer_name),
    fiscal_address: fiscalAddress(input.fiscal_address),
  }
}

/** A cart is completed only with a receipt type the regime allows. */
export const assertReceiptReady = (
  type: ReceiptType | null,
  flags: ReceiptFlags,
): void => {
  if (type === null) {
    throw new SunatBillingRuleError(
      "The cart has no receipt type",
      "receipt_required",
    )
  }
  if (type === "factura") {
    assertFacturaEnabled(flags)
  }
}
