import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { answerComplaintWorkflow } from "../../../../../workflows/complaints/answer-complaint"
import { readComplaintForAdmin } from "../../../../../workflows/complaints/complaint-admin-view"
import { WITHOUT_EVENT_GROUP } from "../../../../../workflows/complaints/run-context"

// Shapes only; the module checks the text and the delivery date.
const AnswerBody = z
  .object({ body: z.string(), delivered_on: z.string().optional() })
  .strict()

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const parsed = AnswerBody.safeParse(req.body)
  if (!parsed.success) {
    // Never the parser's message: it can quote what was sent.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid answer fields",
    )
  }
  await answerComplaintWorkflow(req.scope).run({
    context: WITHOUT_EVENT_GROUP,
    input: {
      complaint_id: req.params.id,
      actor_id: req.auth_context.actor_id,
      body: parsed.data.body,
      delivered_on: parsed.data.delivered_on,
    },
  })
  res
    .status(201)
    .json({ complaint: await readComplaintForAdmin(req.scope, req.params.id) })
}
