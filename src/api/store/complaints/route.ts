import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  fileComplaintWorkflow,
  parseComplaintBody,
} from "../../../workflows/complaints/file-complaint"
import { WITHOUT_EVENT_GROUP } from "../../../workflows/complaints/run-context"
import {
  type CopyOutcome,
  reportCopyFailure,
  sendComplaintCopyWorkflow,
} from "../../../workflows/complaints/send-complaint-copy"

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const { result } = await fileComplaintWorkflow(req.scope).run({
    input: parseComplaintBody(req.body),
    context: WITHOUT_EVENT_GROUP,
  })
  const { complaint, created } = result
  let copy: CopyOutcome["copy"] = complaint.copy_sent_at ? "sent" : "pending"

  // A repeated submission sends nothing again.
  if (created) {
    try {
      const sent = await sendComplaintCopyWorkflow(req.scope).run({
        input: { complaint_id: complaint.id },
        context: WITHOUT_EVENT_GROUP,
      })
      copy = sent.result.copy
    } catch (error) {
      // The sheet is filed: the answer is never lost because of the copy.
      reportCopyFailure(req.scope, complaint, error)
    }
  }

  res.status(created ? 201 : 200).json({
    complaint: {
      number: complaint.number,
      filed_at: new Date(complaint.filed_at).toISOString(),
      response_due_date: complaint.response_due_date,
      access_token: complaint.access_token,
      copy,
    },
  })
}
