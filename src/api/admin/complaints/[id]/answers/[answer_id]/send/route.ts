import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { sendComplaintAnswerWorkflow } from "../../../../../../../workflows/complaints/answer-complaint"
import { readComplaintForAdmin } from "../../../../../../../workflows/complaints/complaint-admin-view"

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const { id, answer_id } = req.params
  await sendComplaintAnswerWorkflow(req.scope).run({
    input: { complaint_id: id, answer_id },
  })
  res
    .status(200)
    .json({ complaint: await readComplaintForAdmin(req.scope, id) })
}
