import { createCartWorkflow } from "@medusajs/medusa/core-flows"
import { checkNewCartItems } from "./cart-quantity-check"

// `POST /store/carts` with `items` would otherwise skip the three cart hooks.
// Core confirms inventory before this hook, so a plain stock shortage answers
// with core's own `insufficient_inventory`.
createCartWorkflow.hooks.validate(async ({ input }, { container }) => {
  await checkNewCartItems(container, input.items ?? [], input.sales_channel_id)
})
