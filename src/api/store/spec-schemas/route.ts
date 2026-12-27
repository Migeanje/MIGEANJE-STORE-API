import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseBatchIds } from "../../../lib/batch-ids"
import { listSpecSchemas } from "../../../workflows/catalog/list-spec-schemas"

export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  const ids = parseBatchIds(req.query, "category_id")
  res.status(200).json({
    spec_schemas: await listSpecSchemas(req.scope, ids),
  })
}
