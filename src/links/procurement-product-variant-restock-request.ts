import { defineLink } from "@medusajs/framework/utils"
import ProductModule from "@medusajs/medusa/product"
import ProcurementModule from "../modules/procurement"

// The "Avísame" requests of a variant, one-to-many (ADR 0007, point 4): their
// count is the demand signal.
export default defineLink(ProductModule.linkable.productVariant, {
  linkable: ProcurementModule.linkable.restockRequest,
  isList: true,
})
