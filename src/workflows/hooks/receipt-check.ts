/**
 * The receipt check of `completeCartWorkflow`: an order is placed only with a
 * receipt the store can issue. It runs with the `validate` hook, before the
 * payment is authorized, so a refused completion charges nothing.
 */
import type { RemoteQueryFunction } from "@medusajs/framework/types"
import type { ReceiptType } from "../../modules/sunat-billing/domain/receipt"
import type SunatBillingModuleService from "../../modules/sunat-billing/service"
import { cartHasOrder } from "./cart-order"

export const checkCartReceipt = async (
  cartId: string,
  query: Pick<RemoteQueryFunction, "graph">,
  billing: Pick<SunatBillingModuleService, "assertReceiptAllowsCompletion">,
): Promise<void> => {
  // Completing again answers the order, whatever the flags say by now.
  if (await cartHasOrder(cartId, query)) {
    return
  }
  const {
    data: [cart],
  } = await query.graph({
    entity: "cart",
    fields: ["id", "receipt_request.type"],
    filters: { id: cartId },
  })
  const row = cart as unknown as {
    receipt_request?: { type?: ReceiptType | null } | null
  }
  await billing.assertReceiptAllowsCompletion(
    row?.receipt_request?.type ?? null,
  )
}
