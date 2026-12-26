import type {
  MedusaResponse,
  MedusaStoreRequest,
} from "@medusajs/framework/http"
import { parseBatchIds } from "../../../lib/batch-ids"
import { listProductSpecs } from "../../../workflows/catalog/list-product-specs"

export const GET = async (req: MedusaStoreRequest, res: MedusaResponse) => {
  const ids = parseBatchIds(req.query, "product_id")
  res.status(200).json({
    product_specs: await listProductSpecs(
      req.scope,
      ids,
      req.publishable_key_context.sales_channel_ids,
    ),
  })
}
