import { model } from "@medusajs/framework/utils"
import { MAX_LENGTHS, RESPONSE_CHANNELS } from "../domain/sheet"
import Complaint from "./complaint"

/** One answer to a sheet. Appended, never edited or deleted. */
const ComplaintAnswer = model
  .define("complaint_answer", {
    id: model.id({ prefix: "cmplans" }).primaryKey(),
    complaint: model.belongsTo(() => Complaint, { mappedBy: "answers" }),
    body: model.text(),
    channel: model.enum([...RESPONSE_CHANNELS]),
    communicated_at: model.dateTime().nullable(),
    delivery_attempts: model.number().default(0),
    notification_id: model.text().nullable(),
    recorded_by: model.text(),
  })
  .checks([
    {
      name: "complaint_answer_body",
      expression: `btrim(body) <> '' AND char_length(body) <= ${MAX_LENGTHS.body}`,
    },
    {
      name: "complaint_answer_delivery_attempts",
      expression: "delivery_attempts >= 0",
    },
    {
      name: "complaint_answer_carta_without_attempts",
      expression: "channel <> 'carta' OR delivery_attempts = 0",
    },
    {
      name: "complaint_answer_recorded_by",
      expression: "btrim(recorded_by) <> ''",
    },
  ])

export default ComplaintAnswer
