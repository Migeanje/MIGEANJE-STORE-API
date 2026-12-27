import type { MedusaContainer } from "@medusajs/framework/types"
import { EDITORIAL_MODULE } from "../../modules/editorial"
import type EditorialModuleService from "../../modules/editorial/service"
import { readPublishedLinks } from "./published-products"

/**
 * The expert review of each visible product that has one, read in one batch,
 * with scores in criterion rank order.
 */
export const listExpertReviews = async (
  container: MedusaContainer,
  productIds: string[],
  salesChannelIds: string[],
) => {
  const editorial = container.resolve<EditorialModuleService>(EDITORIAL_MODULE)
  const links = await readPublishedLinks(
    container,
    productIds,
    salesChannelIds,
    "expert_review",
  )
  if (links.length === 0) return []
  const reviews = await editorial.listExpertReviews(
    { id: links.map((link) => link.linked_id) },
    { relations: ["scores", "scores.criterion"], take: null },
  )
  const byId = new Map(reviews.map((review) => [review.id, review]))
  return links.flatMap(({ product_id, linked_id }) => {
    const review = byId.get(linked_id)
    if (!review) return []
    return [
      {
        product_id,
        verdict: review.verdict,
        for_whom: review.for_whom as string[],
        not_for: review.not_for as string[],
        scores: [...review.scores]
          .map(({ criterion, score, note }) => ({
            criterion: criterion.name,
            rank: criterion.rank,
            score,
            note,
          }))
          .sort((a, b) => a.rank - b.rank),
      },
    ]
  })
}
