/**
 * The quantity rules of a cart (ADR 0007, decision 5). Limits apply to the sum
 * of every line of a variant, and the server never lowers a quantity.
 */
import type { VariantAvailability } from "./variant-availability"

export type QuantityLine = {
  variant_id?: string | null
  quantity: unknown
}

export type VariantLimit = Pick<VariantAvailability, "status" | "max_quantity">

export type LimitViolation = {
  code: "variant_unavailable" | "quantity_limit"
  variant_id: string
}

const WHOLE_NUMBER = /^\d+(\.0*)?$/

type BigNumberLike = {
  raw?: { value?: unknown }
  value?: unknown
  numeric?: unknown
}

/**
 * A quantity as a positive integer, or null. It reads the decimal string of a
 * big number, so a fraction is never rounded into an integer.
 */
export const toPositiveInteger = (value: unknown): number | null => {
  if (typeof value === "object" && value !== null) {
    const big = value as BigNumberLike
    return toPositiveInteger(big.raw?.value ?? big.value ?? big.numeric)
  }
  if (typeof value === "string" && !WHOLE_NUMBER.test(value)) return null
  if (typeof value !== "string" && typeof value !== "number") return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

/**
 * Units of each variant, in the order the variants first appear. Null when a
 * line has a quantity that is not a positive integer. Lines without a variant
 * are not counted.
 */
export const totalsByVariant = (
  lines: QuantityLine[],
): Map<string, number> | null => {
  const totals = new Map<string, number>()
  for (const line of lines) {
    const quantity = toPositiveInteger(line.quantity)
    if (quantity === null) return null
    if (!line.variant_id) continue
    totals.set(line.variant_id, (totals.get(line.variant_id) ?? 0) + quantity)
  }
  return totals
}

/**
 * The first variant that cannot be bought in its total. A variant without a
 * limit is one the storefront cannot see.
 */
export const findLimitViolation = (
  totals: Map<string, number>,
  limits: Map<string, VariantLimit>,
): LimitViolation | null => {
  for (const [variant_id, total] of totals) {
    const limit = limits.get(variant_id)
    if (!limit || limit.status === "unavailable") {
      return { code: "variant_unavailable", variant_id }
    }
    if (total > limit.max_quantity) {
      return { code: "quantity_limit", variant_id }
    }
  }
  return null
}

/** `allow_backorder` skips Medusa's stock check, so no request may carry it. */
export const hasBackorderOverride = (
  items: { allow_backorder?: unknown }[],
): boolean => items.some((item) => item.allow_backorder !== undefined)
