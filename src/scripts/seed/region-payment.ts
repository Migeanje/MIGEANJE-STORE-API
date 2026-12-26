import type { CheckResult } from "./check"
import { SETUP } from "./setup"

/**
 * Any other provider in region Perú (`pp_system_default`, for one) would let a
 * customer complete an order without paying. The seed never removes one, so the
 * check refuses it, whether or not Culqi is registered.
 */
export function otherProvidersCheck(providers: string[]): CheckResult {
  const name = "Region takes no unpaid payment provider"
  const others = providers.filter((id) => id !== SETUP.paymentProviderId)
  return others.length === 0
    ? { name, status: "pass", detail: "" }
    : {
        name,
        status: "fail",
        detail: `remove ${others.join(", ")} from the region in the admin: customers could complete an order without paying`,
      }
}
