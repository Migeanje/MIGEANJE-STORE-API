import { model } from "@medusajs/framework/utils"
import {
  CUSTOMER_NAME_MAX,
  DOCUMENT_PATTERNS,
  DOCUMENT_TYPES,
  FISCAL_ADDRESS_MAX,
} from "../domain/identity-document"
import { RECEIPT_TYPES } from "../domain/receipt"

// `IS NOT DISTINCT FROM` keeps the factura checks true or false, never NULL,
// while `type` is null: a NULL check passes.
const IS_FACTURA = (type: string) => `(${type} IS NOT DISTINCT FROM 'factura')`

/** The receipt the customer chose at checkout, one per cart. */
const ReceiptRequest = model
  .define("receipt_request", {
    id: model.id({ prefix: "rcptreq" }).primaryKey(),
    type: model.enum([...RECEIPT_TYPES]).nullable(),
    document_type: model.enum([...DOCUMENT_TYPES]),
    document_number: model.text(),
    customer_name: model.text(),
    fiscal_address: model.text().nullable(),
  })
  .checks([
    {
      name: "receipt_request_ruc_iff_factura",
      expression: (columns) =>
        `(${columns.document_type} = 'ruc') = ${IS_FACTURA(columns.type)}`,
    },
    {
      name: "receipt_request_fiscal_address_iff_factura",
      expression: (columns) =>
        `(${columns.fiscal_address} IS NOT NULL) = ${IS_FACTURA(columns.type)}`,
    },
    ...DOCUMENT_TYPES.map((documentType) => ({
      name: `receipt_request_${documentType}_format`,
      expression: (columns: Record<string, string>) =>
        `${columns.document_type} <> '${documentType}' OR ${columns.document_number} ~ '${DOCUMENT_PATTERNS[documentType]}'`,
    })),
    {
      name: "receipt_request_customer_name_length",
      expression: (columns) =>
        `btrim(${columns.customer_name}) <> '' AND char_length(${columns.customer_name}) <= ${CUSTOMER_NAME_MAX}`,
    },
    {
      name: "receipt_request_fiscal_address_length",
      expression: (columns) =>
        `btrim(${columns.fiscal_address}) <> '' AND char_length(${columns.fiscal_address}) <= ${FISCAL_ADDRESS_MAX}`,
    },
  ])

export default ReceiptRequest
