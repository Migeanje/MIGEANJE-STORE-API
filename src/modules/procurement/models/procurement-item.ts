import { model } from "@medusajs/framework/utils"
import { CANCEL_REASONS, DATE_PATTERN, ITEM_STATUSES } from "../domain/item"
import { CURRENCY_PATTERN, matches, named, notBlank, together } from "./checks"
import Supplier from "./supplier"
import SupplierOffer from "./supplier-offer"
import SupplierPurchase from "./supplier-purchase"

/** A status check: it binds only rows in that status. */
const when = (status: string, condition: string) =>
  `status <> '${status}' OR (${condition})`

/** The purchase of one order line the store cannot serve from stock. */
const ProcurementItem = model
  .define("procurement_item", {
    id: model.id({ prefix: "procitem" }).primaryKey(),
    status: model.enum([...ITEM_STATUSES]).default("pending"),
    line_item_id: model.text().unique(),
    supplier_offer: model.belongsTo(() => SupplierOffer, {
      mappedBy: "items",
    }),
    supplier: model.belongsTo(() => Supplier, { mappedBy: "items" }),
    purchase: model
      .belongsTo(() => SupplierPurchase, { mappedBy: "items" })
      .nullable(),
    quantity: model.number(),
    lead_time_min_days: model.number(),
    lead_time_max_days: model.number(),
    expected_by: model.text(),
    expected_unit_cost: model.bigNumber().nullable(),
    expected_cost_currency_code: model.text().nullable(),
    purchase_unit_price: model.bigNumber().nullable(),
    purchase_currency_code: model.text().nullable(),
    landed_unit_cost: model.bigNumber().nullable(),
    landed_cost_currency_code: model.text().nullable(),
    dispatched_at: model.dateTime().nullable(),
    tracking_reference: model.text().nullable(),
    received_at: model.dateTime().nullable(),
    canceled_at: model.dateTime().nullable(),
    cancel_reason: model.enum([...CANCEL_REASONS]).nullable(),
    max_wait_notified_at: model.dateTime().nullable(),
    overdue_notified_at: model.dateTime().nullable(),
  })
  .checks(
    named("procurement_item", {
      quantity_min: "quantity >= 1",
      lead_time_min: "lead_time_min_days >= 1",
      lead_time_order: "lead_time_max_days >= lead_time_min_days",
      expected_by_format: matches("expected_by", DATE_PATTERN),
      expected_cost_positive: "expected_unit_cost > 0",
      expected_cost_currency_format: matches(
        "expected_cost_currency_code",
        CURRENCY_PATTERN,
      ),
      expected_cost_with_currency: together(
        "expected_unit_cost",
        "expected_cost_currency_code",
      ),
      purchase_price_positive: "purchase_unit_price > 0",
      landed_cost_positive: "landed_unit_cost > 0",
      landed_cost_in_soles: "landed_cost_currency_code = 'pen'",
      landed_cost_with_currency: together(
        "landed_unit_cost",
        "landed_cost_currency_code",
      ),
      tracking_not_blank: notBlank("tracking_reference"),
      cancel_reason_with_date: together("cancel_reason", "canceled_at"),
      pending_state: when(
        "pending",
        "purchase_id IS NULL AND dispatched_at IS NULL AND received_at IS NULL AND canceled_at IS NULL",
      ),
      purchased_state: when(
        "purchased",
        "purchase_id IS NOT NULL AND dispatched_at IS NULL",
      ),
      in_transit_state: when(
        "in_transit",
        "purchase_id IS NOT NULL AND dispatched_at IS NOT NULL",
      ),
      received_state: when(
        "received",
        "purchase_id IS NOT NULL AND received_at IS NOT NULL",
      ),
      canceled_state: when(
        "canceled",
        "canceled_at IS NOT NULL AND cancel_reason IS NOT NULL",
      ),
    }),
  )

export default ProcurementItem
