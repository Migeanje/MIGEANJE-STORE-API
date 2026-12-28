import { addToCartWorkflow } from "@medusajs/medusa/core-flows"
import { checkAddedItems } from "./cart-quantity-check"

addToCartWorkflow.hooks.validate(async ({ input }, { container }) => {
  await checkAddedItems(container, input.cart_id, input.items ?? [])
})
