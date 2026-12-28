import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { readComplaintForAdmin } from "../../../../../workflows/complaints/complaint-admin-view"
import { WITHOUT_EVENT_GROUP } from "../../../../../workflows/complaints/run-context"
import { sendComplaintCopyWorkflow } from "../../../../../workflows/complaints/send-complaint-copy"

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  // An unknown id is a 404 before anything is sent.
  await readComplaintForAdmin(req.scope, req.params.id)
  const { result } = await sendComplaintCopyWorkflow(req.scope).run({
    context: WITHOUT_EVENT_GROUP,
    input: { complaint_id: req.params.id, resend: true },
  })
  res.status(200).json({ copy: result.copy })
}
