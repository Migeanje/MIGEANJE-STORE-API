/** Refusals the storefront maps to copy; the rest are plain invalid data. */
export type ReceiptRefusal =
  | "factura_not_enabled"
  | "receipt_contact_required"
  | "receipt_required"

/**
 * A broken billing rule. The message never carries a document number, a name
 * or an address.
 */
export class SunatBillingRuleError extends Error {
  constructor(
    message: string,
    readonly code?: ReceiptRefusal,
  ) {
    super(message)
    this.name = "SunatBillingRuleError"
  }
}
