import { Module } from "@medusajs/framework/utils"
import SunatBillingModuleService from "./service"

/**
 * Container key of the sunat-billing module: snake_case, as Medusa's lint asks,
 * while the directory keeps the hyphen.
 */
export const SUNAT_BILLING_MODULE = "sunat_billing"

export default Module(SUNAT_BILLING_MODULE, {
  service: SunatBillingModuleService,
})
