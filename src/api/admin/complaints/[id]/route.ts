import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { readComplaintForAdmin } from "../../../../workflows/complaints/complaint-admin-view"

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  res
    .status(200)
    .json({ complaint: await readComplaintForAdmin(req.scope, req.params.id) })
}
