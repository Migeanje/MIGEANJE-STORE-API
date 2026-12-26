import type {
  MedusaResponse,
  MedusaStoreRequest,
} from "@medusajs/framework/http"
import { parseBatchIds } from "../../../lib/batch-ids"
import { listExpertReviews } from "../../../workflows/catalog/list-expert-reviews"

export const GET = async (req: MedusaStoreRequest, res: MedusaResponse) => {
  const ids = parseBatchIds(req.query, "product_id")
  res.status(200).json({
    expert_reviews: await listExpertReviews(
      req.scope,
      ids,
      req.publishable_key_context.sales_channel_ids,
    ),
  })
}
