import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { type CheckedCart, checkCulqiPayment } from "./culqi-payment-check"

// Medusa allows one handler per hook: every check of `validate` (F3c adds
// availability) is called from here, each from its own function.
completeCartWorkflow.hooks.validate(async ({ cart }, { container }) => {
  await checkCulqiPayment(
    cart as unknown as CheckedCart,
    container.resolve(ContainerRegistrationKeys.QUERY),
    container.resolve(ContainerRegistrationKeys.LOGGER),
  )
})
