import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { graphRows } from "../../lib/graph-rows"
import type { ReceiptFields } from "../../modules/sunat-billing/domain/receipt"
import type { ReceiptRequestRow } from "../../modules/sunat-billing/service"

type CartRow = {
  id: string
  completed_at?: string | Date | null
  receipt_request?: ReceiptRequestRow | null
}

/** The cart with its receipt request; throws 404 for an unknown cart. */
export const cartWithReceipt = async (
  container: MedusaContainer,
  cartId: string,
): Promise<CartRow> => {
  const [cart] = await graphRows<CartRow>(
    container,
    "cart",
    [
      "id",
      "completed_at",
      "receipt_request.id",
      "receipt_request.type",
      "receipt_request.document_type",
      "receipt_request.document_number",
      "receipt_request.customer_name",
      "receipt_request.fiscal_address",
    ],
    { id: cartId },
  )
  if (!cart) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
  }
  return cart
}

/**
 * The store's view of the receipt, without internal ids. A completed cart
 * answers none, so an old cart id does not reveal a document.
 */
export const readCartReceipt = async (
  container: MedusaContainer,
  cartId: string,
): Promise<ReceiptFields | null> => {
  const { completed_at, receipt_request } = await cartWithReceipt(
    container,
    cartId,
  )
  if (completed_at || !receipt_request) {
    return null
  }
  return {
    type: receipt_request.type,
    document_type: receipt_request.document_type,
    document_number: receipt_request.document_number,
    customer_name: receipt_request.customer_name,
    fiscal_address: receipt_request.fiscal_address,
  }
}
