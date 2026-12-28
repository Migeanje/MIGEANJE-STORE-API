import { defineLink } from "@medusajs/framework/utils"
import ProductModule from "@medusajs/medusa/product"
import ProcurementModule from "../modules/procurement"

// The offers of a variant, one-to-many (ADR 0007, point 3). No cascade: offers
// stay with their items' history when a variant is deleted.
export default defineLink(ProductModule.linkable.productVariant, {
  linkable: ProcurementModule.linkable.supplierOffer,
  isList: true,
})
