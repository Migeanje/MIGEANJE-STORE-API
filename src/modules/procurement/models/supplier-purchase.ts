import { model } from "@medusajs/framework/utils"
import { DATE_PATTERN } from "../domain/item"
import { CURRENCY_PATTERN, matches, named, notBlank, together } from "./checks"
import ProcurementItem from "./procurement-item"
import Supplier from "./supplier"

export const COMPROBANTE_TYPES = [
  "factura",
  "boleta",
  "foreign_invoice",
] as const

/** One purchase recorded from a supplier, with its comprobante. */
const SupplierPurchase = model
  .define("supplier_purchase", {
    id: model.id({ prefix: "suppur" }).primaryKey(),
    supplier: model.belongsTo(() => Supplier, { mappedBy: "purchases" }),
    comprobante_type: model.enum([...COMPROBANTE_TYPES]),
    comprobante_reference: model.text(),
    issue_date: model.text(),
    currency_code: model.text(),
    goods_total: model.bigNumber(),
    freight_total: model.bigNumber().default(0),
    duties_total: model.bigNumber().default(0),
    importer_fee_total: model.bigNumber().default(0),
    total: model.bigNumber(),
    fx_rate: model.bigNumber().nullable(),
    fx_source: model.text().nullable(),
    fx_captured_at: model.dateTime().nullable(),
    failed_at: model.dateTime().nullable(),
    failure_reason: model.text().nullable(),
    supplier_credit_reference: model.text().nullable(),
    supplier_credit_amount: model.bigNumber().nullable(),
    recorded_by: model.text(),
    items: model.hasMany(() => ProcurementItem, { mappedBy: "purchase" }),
  })
  .indexes([
    {
      on: ["supplier_id", "comprobante_type", "comprobante_reference"],
      unique: true,
      where: "deleted_at IS NULL",
    },
  ])
  .checks(
    named("supplier_purchase", {
      reference_not_blank: notBlank("comprobante_reference"),
      reference_format: `comprobante_type = 'foreign_invoice' OR ${matches("comprobante_reference", "^[A-Z0-9]{4}-[0-9]{1,8}$")}`,
      issue_date_format: matches("issue_date", DATE_PATTERN),
      currency_format: matches("currency_code", CURRENCY_PATTERN),
      goods_total_range: "goods_total >= 0",
      freight_total_range: "freight_total >= 0",
      duties_total_range: "duties_total >= 0",
      importer_fee_total_range: "importer_fee_total >= 0",
      total_sum:
        "total = goods_total + freight_total + duties_total + importer_fee_total",
      fx_rate_positive: "fx_rate > 0",
      fx_rate_for_foreign: "(currency_code = 'pen') = (fx_rate IS NULL)",
      fx_source_not_blank: notBlank("fx_source"),
      fx_source_with_rate: together("fx_source", "fx_rate"),
      fx_captured_with_rate: together("fx_captured_at", "fx_rate"),
      failure_reason_not_blank: notBlank("failure_reason"),
      failure_reason_with_failed: together("failure_reason", "failed_at"),
      credit_reference_not_blank: notBlank("supplier_credit_reference"),
      credit_amount_positive: "supplier_credit_amount > 0",
      credit_amount_max: "supplier_credit_amount <= total",
      credit_with_reference: together(
        "supplier_credit_amount",
        "supplier_credit_reference",
      ),
    }),
  )

export default SupplierPurchase
