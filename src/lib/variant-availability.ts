/** Server-side quantity limits per cart line (ADR 0007, decision 5). */
export const IN_STOCK_MAX_QUANTITY = 5
export const BACKORDER_MAX_QUANTITY = 2

export type SupplierOfferLeadTime = {
  lead_time_min_days: number
  lead_time_max_days: number
}

export type VariantAvailabilityInput = {
  is_apple_line: boolean
  apple_line_purchasable: boolean
  manage_inventory: boolean
  allow_backorder: boolean
  /** Stocked minus reserved at the store's stock location. */
  available: number
  /** The active offer to use, already filtered by regime; null when none. */
  offer: SupplierOfferLeadTime | null
}

export type VariantAvailability = {
  status: "in_stock" | "backorder" | "unavailable"
  lead_time_days: { min: number; max: number } | null
  max_quantity: number
}

const unavailable = (): VariantAvailability => ({
  status: "unavailable",
  lead_time_days: null,
  max_quantity: 0,
})

/** ADR 0007, decision 2: the first row that holds sets the status. */
export const variantAvailability = (
  input: VariantAvailabilityInput,
): VariantAvailability => {
  if (input.is_apple_line && !input.apple_line_purchasable) {
    return unavailable()
  }
  if (!input.manage_inventory) {
    return unavailable()
  }
  if (input.available > 0) {
    return {
      status: "in_stock",
      lead_time_days: null,
      max_quantity: Math.min(IN_STOCK_MAX_QUANTITY, input.available),
    }
  }
  if (input.allow_backorder && input.offer) {
    return {
      status: "backorder",
      lead_time_days: {
        min: input.offer.lead_time_min_days,
        max: input.offer.lead_time_max_days,
      },
      max_quantity: BACKORDER_MAX_QUANTITY,
    }
  }
  return unavailable()
}
