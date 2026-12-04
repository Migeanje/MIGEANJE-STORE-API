import { defineLink } from "@medusajs/framework/utils"
import CustomerModule from "@medusajs/medusa/customer"
import ProductModule from "@medusajs/medusa/product"

// Customer favorites (docs/data-model/customer-favorites.md): many-to-many, so
// both sides are lists. `favorited_at` keeps the newest-first order. No
// `deleteCascade`: removing a customer or a product never deletes the other side.
export default defineLink(
  {
    linkable: CustomerModule.linkable.customer,
    isList: true,
  },
  {
    linkable: ProductModule.linkable.product,
    isList: true,
  },
  {
    database: {
      extraColumns: {
        favorited_at: { type: "datetime", nullable: false },
      },
    },
  },
)
