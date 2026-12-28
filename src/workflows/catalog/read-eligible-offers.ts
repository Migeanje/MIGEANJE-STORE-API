import type { MedusaContainer } from "@medusajs/framework/types"
import { graphRows } from "../../lib/graph-rows"
import { PROCUREMENT_MODULE } from "../../modules/procurement"
import type { OfferCandidate } from "../../modules/procurement/domain/offer"
import type ProcurementModuleService from "../../modules/procurement/service"

export type EligibleOffer = {
  id: string
  lead_time_min_days: number
  lead_time_max_days: number
}

type LinkedOffer = OfferCandidate & EligibleOffer

type VariantOffersRow = {
  id: string
  supplier_offers?: (LinkedOffer | null)[] | null
}

/**
 * The eligible offer of each variant, under the module's regime (ADR 0007,
 * point 3). Variants without one are absent.
 */
export const readEligibleOffers = async (
  container: MedusaContainer,
  variantIds: string[],
): Promise<Map<string, EligibleOffer>> => {
  const eligible = new Map<string, EligibleOffer>()
  if (variantIds.length === 0) return eligible
  // Without pagination the graph returns every variant and every offer.
  const rows = await graphRows<VariantOffersRow>(
    container,
    "variant",
    ["id", "supplier_offers.*", "supplier_offers.supplier.*"],
    { id: variantIds },
  )
  const procurement =
    container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
  for (const row of rows) {
    const offers = (row.supplier_offers ?? []).filter(
      (offer): offer is LinkedOffer => Boolean(offer?.supplier),
    )
    const offer = await procurement.eligibleOffer(offers)
    if (!offer) continue
    eligible.set(row.id, {
      id: offer.id,
      lead_time_min_days: offer.lead_time_min_days,
      lead_time_max_days: offer.lead_time_max_days,
    })
  }
  return eligible
}
