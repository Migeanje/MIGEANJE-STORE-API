import type { SupplierType } from "./supplier"

export type RegimeFlags = {
  /** `marketplace_suppliers` of ADR 0008. */
  marketplaceSuppliers: boolean
}

/** What choosing an offer reads: the offer with its supplier. */
export type OfferCandidate = {
  id: string
  active: boolean
  priority: number
  lead_time_max_days: number
  created_at: Date | string
  supplier: { type: SupplierType; active: boolean }
}

export const supplierTypeAllowed = (
  type: SupplierType,
  flags: RegimeFlags,
): boolean => type !== "international_marketplace" || flags.marketplaceSuppliers

/**
 * The offer that feeds availability (ADR 0007, point 3): the first active one
 * by priority, then shorter maximum lead time, then older, then lower id, from
 * an active supplier the regime allows.
 */
export function eligibleOffer<T extends OfferCandidate>(
  offers: readonly T[],
  flags: RegimeFlags,
): T | null {
  const [first] = offers
    .filter(
      (offer) =>
        offer.active &&
        offer.supplier.active &&
        supplierTypeAllowed(offer.supplier.type, flags),
    )
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        a.lead_time_max_days - b.lead_time_max_days ||
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime() ||
        (a.id < b.id ? -1 : 1),
    )
  return first ?? null
}
