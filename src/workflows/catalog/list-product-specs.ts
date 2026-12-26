import type { MedusaContainer } from "@medusajs/framework/types"
import { SPECS_MODULE } from "../../modules/specs"
import type SpecsModuleService from "../../modules/specs/service"
import { readPublishedLinks } from "./published-products"

/** The resolved specs of each visible product that has a spec sheet. */
export const listProductSpecs = async (
  container: MedusaContainer,
  productIds: string[],
  salesChannelIds: string[],
) => {
  const specs = container.resolve<SpecsModuleService>(SPECS_MODULE)
  const links = await readPublishedLinks(
    container,
    productIds,
    salesChannelIds,
    "product_spec_sheet",
  )
  const sheets = await specs.listResolvedSpecs(
    links.map((link) => link.linked_id),
  )
  const bySheet = new Map(sheets.map((sheet) => [sheet.id, sheet]))
  return links.flatMap(({ product_id, linked_id }) => {
    const sheet = bySheet.get(linked_id)
    if (!sheet) return []
    return [
      {
        product_id,
        specs: sheet.specs.map(({ definition_id: _id, ...spec }) => spec),
      },
    ]
  })
}
