import { model } from "@medusajs/framework/utils"
import { RUC_PATTERN } from "../../../lib/ruc"
import { SUPPLIER_TYPES } from "../domain/supplier"
import { CURRENCY_PATTERN, matches, named, notBlank, together } from "./checks"
import ProcurementItem from "./procurement-item"
import SupplierOffer from "./supplier-offer"
import SupplierPurchase from "./supplier-purchase"

/** Who the store buys from, and its purchase policy (#28). */
const Supplier = model
  .define("supplier", {
    id: model.id({ prefix: "sup" }).primaryKey(),
    name: model.text().unique(),
    type: model.enum([...SUPPLIER_TYPES]),
    ruc: model.text().nullable(),
    min_order_amount: model.bigNumber().nullable(),
    min_order_currency_code: model.text().nullable(),
    max_wait_days: model.number().nullable(),
    policy_notes: model.text().nullable(),
    active: model.boolean().default(true),
    offers: model.hasMany(() => SupplierOffer, { mappedBy: "supplier" }),
    purchases: model.hasMany(() => SupplierPurchase, { mappedBy: "supplier" }),
    items: model.hasMany(() => ProcurementItem, { mappedBy: "supplier" }),
  })
  .checks(
    named("supplier", {
      name_not_blank: notBlank("name"),
      // The check digit is the service's rule.
      ruc_format: matches("ruc", RUC_PATTERN),
      marketplace_without_ruc:
        "type <> 'international_marketplace' OR ruc IS NULL",
      min_order_amount_positive: "min_order_amount > 0",
      min_order_currency_format: matches(
        "min_order_currency_code",
        CURRENCY_PATTERN,
      ),
      min_order_currency_with_amount: together(
        "min_order_currency_code",
        "min_order_amount",
      ),
      max_wait_days_min: "max_wait_days >= 1",
      policy_notes_not_blank: notBlank("policy_notes"),
    }),
  )

export default Supplier
