import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { SUNAT_BILLING_MODULE } from "../../modules/sunat-billing"
import type SunatBillingModuleService from "../../modules/sunat-billing/service"
import { checkCartAvailability } from "./cart-quantity-check"
import { type CheckedCart, checkCulqiPayment } from "./culqi-payment-check"
import { checkCartReceipt } from "./receipt-check"

// Medusa allows one handler per hook: every check of `validate` is called from
// here, each from its own function, and all of them before any charge.
completeCartWorkflow.hooks.validate(async ({ cart }, { container }) => {
  await checkCulqiPayment(
    cart as unknown as CheckedCart,
    container.resolve(ContainerRegistrationKeys.QUERY),
    container.resolve(ContainerRegistrationKeys.LOGGER),
  )
  await checkCartReceipt(
    cart.id,
    container.resolve(ContainerRegistrationKeys.QUERY),
    container.resolve<SunatBillingModuleService>(SUNAT_BILLING_MODULE),
  )
  await checkCartAvailability(container, cart.id)
})
