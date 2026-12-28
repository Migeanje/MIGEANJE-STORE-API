import { model } from "@medusajs/framework/utils"

/** One row per Lima year, written only by the filing upsert. */
const ComplaintCounter = model
  .define("complaint_counter", {
    id: model.id({ prefix: "cmplctr" }).primaryKey(),
    year: model.number().unique(),
    last_sequence: model.number(),
  })
  .checks([
    {
      name: "complaint_counter_year_range",
      expression: "year BETWEEN 1000 AND 9999",
    },
    {
      name: "complaint_counter_last_sequence",
      expression: "last_sequence >= 1",
    },
  ])

export default ComplaintCounter
