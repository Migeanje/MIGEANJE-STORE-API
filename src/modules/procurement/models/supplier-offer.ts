import { model } from "@medusajs/framework/utils"
import { CURRENCY_PATTERN, matches, named, notBlank, together } from "./checks"
import ProcurementItem from "./procurement-item"
import Supplier from "./supplier"

/** The terms under which one supplier sells one variant (ADR 0007, point 3). */
const SupplierOffer = model
  .define("supplier_offer", {
    id: model.id({ prefix: "supoff" }).primaryKey(),
    supplier: model.belongsTo(() => Supplier, { mappedBy: "offers" }),
    supplier_reference: model.text().nullable(),
    unit_cost: model.bigNumber().nullable(),
    currency_code: model.text().nullable(),
    lead_time_min_days: model.number(),
    lead_time_max_days: model.number(),
    priority: model.number(),
    active: model.boolean().default(true),
    items: model.hasMany(() => ProcurementItem, {
      mappedBy: "supplier_offer",
    }),
  })
  .checks(
    named("supplier_offer", {
      reference_not_blank: notBlank("supplier_reference"),
      unit_cost_positive: "unit_cost > 0",
      currency_format: matches("currency_code", CURRENCY_PATTERN),
      currency_with_cost: together("currency_code", "unit_cost"),
      lead_time_min: "lead_time_min_days >= 1",
      lead_time_order: "lead_time_max_days >= lead_time_min_days",
      priority_min: "priority >= 0",
    }),
  )

export default SupplierOffer
