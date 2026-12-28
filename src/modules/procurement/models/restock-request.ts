import { model } from "@medusajs/framework/utils"
import { named, notBlank } from "./checks"

/** One "Avísame" request for an unavailable variant (ADR 0007, point 4). */
const RestockRequest = model
  .define("restock_request", {
    id: model.id({ prefix: "rstreq" }).primaryKey(),
    email: model.text(),
    notified_at: model.dateTime().nullable(),
  })
  .checks(
    named("restock_request", {
      email_normalized: `${notBlank("email")} AND email = lower(btrim(email))`,
      email_length: "char_length(email) <= 254",
    }),
  )

export default RestockRequest
