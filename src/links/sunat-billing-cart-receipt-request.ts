import { defineLink } from "@medusajs/framework/utils"
import CartModule from "@medusajs/medusa/cart"
import SunatBillingModule from "../modules/sunat-billing"

// The receipt chosen at checkout, one per cart, before the order exists
// (docs/data-model/sunat-billing.md).
export default defineLink(
  CartModule.linkable.cart,
  SunatBillingModule.linkable.receiptRequest,
)
