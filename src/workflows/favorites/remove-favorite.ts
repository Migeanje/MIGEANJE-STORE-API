import { Modules } from "@medusajs/framework/utils"
import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { dismissRemoteLinkStep } from "@medusajs/medusa/core-flows"
import type { FavoriteInput } from "./add-favorite"

/** Removing a product that is not a favorite succeeds, as F1 `removeFavorite`. */
export const removeFavoriteWorkflow = createWorkflow(
  "remove-favorite",
  (input: FavoriteInput) => {
    const links = transform({ input }, ({ input }) => [
      {
        [Modules.CUSTOMER]: { customer_id: input.customer_id },
        [Modules.PRODUCT]: { product_id: input.product_id },
      },
    ])
    dismissRemoteLinkStep(links)

    return new WorkflowResponse(undefined)
  },
)
