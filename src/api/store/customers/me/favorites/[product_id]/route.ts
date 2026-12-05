import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { listFavorites } from "../../../../../../workflows/favorites/list-favorites"
import { removeFavoriteWorkflow } from "../../../../../../workflows/favorites/remove-favorite"

export const DELETE = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const customerId = req.auth_context.actor_id
  await removeFavoriteWorkflow(req.scope).run({
    input: { customer_id: customerId, product_id: req.params.product_id },
  })
  const favorites = await listFavorites(req.scope, customerId)
  res.status(200).json({ favorites, count: favorites.length })
}
