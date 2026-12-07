import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { addFavoriteWorkflow } from "../../../../../workflows/favorites/add-favorite"
import { listFavorites } from "../../../../../workflows/favorites/list-favorites"

// One route takes a body and the rule is a single field, so it is checked
// inline and answers 400 `invalid_data` through `MedusaError`, with no
// middleware entry to keep in step with the route.
const AddFavoriteBody = z.object({ product_id: z.string().min(1).max(255) })

const listResponse = async (req: AuthenticatedMedusaRequest) => {
  const favorites = await listFavorites(req.scope, req.auth_context.actor_id)
  return { favorites, count: favorites.length }
}

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  res.status(200).json(await listResponse(req))
}

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const parsed = AddFavoriteBody.safeParse(req.body)
  if (!parsed.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "product_id is required",
    )
  }
  await addFavoriteWorkflow(req.scope).run({
    input: {
      customer_id: req.auth_context.actor_id,
      product_id: parsed.data.product_id,
    },
  })
  res.status(200).json(await listResponse(req))
}
