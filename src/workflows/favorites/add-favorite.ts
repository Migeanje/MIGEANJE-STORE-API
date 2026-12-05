import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { createRemoteLinkStep } from "@medusajs/medusa/core-flows"
import customerProductFavorite from "../../links/customer-product-favorite"
import {
  decideAddFavorite,
  FAVORITES_LIMIT_CODE,
  FAVORITES_LIMIT_MESSAGE,
  INVALID_PRODUCT_CODE,
  INVALID_PRODUCT_MESSAGE,
} from "./rules"

export type FavoriteInput = { customer_id: string; product_id: string }

/**
 * Applies the add rules. Throws `invalid_product` (404) or `favorites_limit`
 * (NOT_ALLOWED); otherwise says whether the link already exists. `link.create`
 * on an existing pair would overwrite `favorited_at` and move it to the top
 * (spike), so the workflow creates nothing for an existing favorite.
 */
export const validateAddFavoriteStep = createStep(
  "validate-add-favorite",
  async (input: FavoriteInput, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)

    const { data: products } = await query.graph({
      entity: "product",
      fields: ["id", "status"],
      filters: { id: input.product_id },
    })
    const published = products[0]?.status === "published"

    const { data: existing } = await query.graph({
      entity: customerProductFavorite.entryPoint,
      fields: ["product_id"],
      filters: {
        customer_id: input.customer_id,
        product_id: input.product_id,
      },
    })
    const { metadata } = await query.graph({
      entity: customerProductFavorite.entryPoint,
      fields: ["product_id"],
      filters: { customer_id: input.customer_id },
      pagination: { take: 1, skip: 0 },
    })

    const decision = decideAddFavorite({
      published,
      alreadyFavorite: existing.length > 0,
      count: metadata?.count ?? 0,
    })

    if (decision === "invalid_product") {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        INVALID_PRODUCT_MESSAGE,
        INVALID_PRODUCT_CODE,
      )
    }
    if (decision === "limit") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        FAVORITES_LIMIT_MESSAGE,
        FAVORITES_LIMIT_CODE,
      )
    }
    return new StepResponse({ already: decision === "already" })
  },
)

export const addFavoriteWorkflow = createWorkflow(
  "add-favorite",
  (input: FavoriteInput) => {
    const decision = validateAddFavoriteStep(input)

    // `createRemoteLinkStep` with an empty list does nothing.
    const links = transform({ input, decision }, ({ input, decision }) =>
      decision.already
        ? []
        : [
            {
              [Modules.CUSTOMER]: { customer_id: input.customer_id },
              [Modules.PRODUCT]: { product_id: input.product_id },
              data: { favorited_at: new Date().toISOString() },
            },
          ],
    )
    createRemoteLinkStep(links)

    return new WorkflowResponse(decision)
  },
)
