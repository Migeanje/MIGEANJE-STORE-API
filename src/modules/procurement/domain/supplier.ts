import { isValidRuc } from "../../../lib/ruc"
import { ProcurementRuleError } from "./errors"
import {
  integerAtLeast,
  optionalMoney,
  optionalText,
  requiredText,
} from "./fields"

export const SUPPLIER_TYPES = [
  "local_stock",
  "local_importer",
  "international_marketplace",
] as const

export type SupplierType = (typeof SUPPLIER_TYPES)[number]

export type SupplierInput = {
  name: string
  type: SupplierType
  ruc?: string | null
  min_order_amount?: number | null
  min_order_currency_code?: string | null
  max_wait_days?: number | null
  policy_notes?: string | null
  active?: boolean
}

export type ValidSupplier = Required<SupplierInput>

export type OfferTerms = {
  supplier_reference?: string | null
  unit_cost?: number | null
  currency_code?: string | null
  lead_time_min_days: number
  lead_time_max_days: number
  priority: number
  active?: boolean
}

export type ValidOfferTerms = Required<OfferTerms>

const flag = (value: unknown): boolean => {
  if (value === undefined) return true
  if (typeof value !== "boolean") {
    throw new ProcurementRuleError("active must be a boolean")
  }
  return value
}

export function validateSupplier(input: SupplierInput): ValidSupplier {
  if (!SUPPLIER_TYPES.includes(input.type)) {
    throw new ProcurementRuleError("Unknown supplier type")
  }
  const ruc = input.ruc ?? null
  if (ruc !== null) {
    if (input.type === "international_marketplace") {
      throw new ProcurementRuleError("A marketplace supplier has no RUC")
    }
    if (!isValidRuc(ruc)) {
      throw new ProcurementRuleError("ruc is not a valid RUC")
    }
  }
  const minimum = optionalMoney(
    "min_order_amount",
    input.min_order_amount,
    input.min_order_currency_code,
  )
  const wait = input.max_wait_days ?? null
  return {
    name: requiredText("name", input.name),
    type: input.type,
    ruc,
    min_order_amount: minimum.amount,
    min_order_currency_code: minimum.currency,
    max_wait_days:
      wait === null ? null : integerAtLeast("max_wait_days", wait, 1),
    policy_notes: optionalText("policy_notes", input.policy_notes),
    active: flag(input.active),
  }
}

export function validateOffer(input: OfferTerms): ValidOfferTerms {
  const cost = optionalMoney("unit_cost", input.unit_cost, input.currency_code)
  const min = integerAtLeast("lead_time_min_days", input.lead_time_min_days, 1)
  return {
    supplier_reference: optionalText(
      "supplier_reference",
      input.supplier_reference,
    ),
    unit_cost: cost.amount,
    currency_code: cost.currency,
    lead_time_min_days: min,
    lead_time_max_days: integerAtLeast(
      "lead_time_max_days",
      input.lead_time_max_days,
      min,
    ),
    priority: integerAtLeast("priority", input.priority, 0),
    active: flag(input.active),
  }
}
