import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { sendComplaintAnswerWorkflow } from "../../../../../../../workflows/complaints/answer-complaint"
import { readComplaintForAdmin } from "../../../../../../../workflows/complaints/complaint-admin-view"
import { WITHOUT_EVENT_GROUP } from "../../../../../../../workflows/complaints/run-context"

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const { id, answer_id } = req.params
  await sendComplaintAnswerWorkflow(req.scope).run({
    context: WITHOUT_EVENT_GROUP,
    input: { complaint_id: id, answer_id },
  })
  res
    .status(200)
    .json({ complaint: await readComplaintForAdmin(req.scope, id) })
}
