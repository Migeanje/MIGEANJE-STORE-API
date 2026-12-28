import { updateLineItemInCartWorkflow } from "@medusajs/medusa/core-flows"
import { checkLineUpdate } from "./cart-quantity-check"

updateLineItemInCartWorkflow.hooks.validate(
  async ({ input }, { container }) => {
    await checkLineUpdate(
      container,
      input.cart_id,
      input.item_id,
      input.update.quantity,
    )
  },
)
