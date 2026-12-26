import type {
  MedusaResponse,
  MedusaStoreRequest,
} from "@medusajs/framework/http"
import { parseBatchIds } from "../../../lib/batch-ids"
import { listVariantAvailability } from "../../../workflows/catalog/list-variant-availability"

export const GET = async (req: MedusaStoreRequest, res: MedusaResponse) => {
  const ids = parseBatchIds(req.query, "variant_id")
  res.status(200).json({
    variant_availability: await listVariantAvailability(
      req.scope,
      ids,
      req.publishable_key_context.sales_channel_ids,
    ),
  })
}
