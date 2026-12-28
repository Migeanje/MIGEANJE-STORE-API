import { defineLink } from "@medusajs/framework/utils"
import OrderModule from "@medusajs/medusa/order"
import ProcurementModule from "../modules/procurement"

// The items bought for an order, one-to-many: the order status projection
// reads them with the order (ADR 0003).
export default defineLink(OrderModule.linkable.order, {
  linkable: ProcurementModule.linkable.procurementItem,
  isList: true,
})
