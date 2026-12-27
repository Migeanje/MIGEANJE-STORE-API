import type { MedusaContainer } from "@medusajs/framework/types"
import { graphRows } from "../../lib/graph-rows"
import { SPECS_MODULE } from "../../modules/specs"
import type SpecsModuleService from "../../modules/specs/service"

type CategoryRow = {
  id: string
  is_active: boolean
  is_internal: boolean
  spec_schema?: { id: string } | null
}

/** The spec schema of each active, public category that has one. */
export const listSpecSchemas = async (
  container: MedusaContainer,
  categoryIds: string[],
) => {
  const specs = container.resolve<SpecsModuleService>(SPECS_MODULE)
  const rows = await graphRows<CategoryRow>(
    container,
    "product_category",
    ["id", "is_active", "is_internal", "spec_schema.id"],
    { id: categoryIds },
  )
  const byId = new Map(rows.map((row) => [row.id, row]))
  const visible = categoryIds.flatMap((id) => {
    const row = byId.get(id)
    return row?.is_active && !row.is_internal && row.spec_schema
      ? [{ category_id: id, schema_id: row.spec_schema.id }]
      : []
  })
  return Promise.all(
    visible.map(async ({ category_id, schema_id }) => ({
      category_id,
      definitions: (await specs.getSchema(schema_id)).definitions.map(
        ({ id: _id, schema_id: _schema, ...definition }) => definition,
      ),
    })),
  )
}
