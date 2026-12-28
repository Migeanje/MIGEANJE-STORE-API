import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createCollectionsWorkflow,
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createReservationsWorkflow,
  createSalesChannelsWorkflow,
  createStockLocationsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { EDITORIAL_MODULE } from "../../src/modules/editorial"
import type EditorialModuleService from "../../src/modules/editorial/service"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { SPECS_MODULE } from "../../src/modules/specs"
import type SpecsModuleService from "../../src/modules/specs/service"

jest.setTimeout(180 * 1000)

const ROUTES = [
  ["spec-schemas", "category_id", "spec_schemas"],
  ["product-specs", "product_id", "product_specs"],
  ["expert-reviews", "product_id", "expert_reviews"],
  ["variant-availability", "variant_id", "variant_availability"],
] as const

type Fixture = {
  key: string
  categories: Record<"phones" | "inactive" | "internal" | "bare", string>
  products: Record<"phone" | "other" | "draft" | "apple" | "bare", string>
  variants: Record<
    | "stocked"
    | "reserved"
    | "backorder"
    | "unmanaged"
    | "other"
    | "draft"
    | "apple",
    string
  >
}

const buildFixture = async (container: MedusaContainer): Promise<Fixture> => {
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const specs = container.resolve<SpecsModuleService>(SPECS_MODULE)
  const editorial = container.resolve<EditorialModuleService>(EDITORIAL_MODULE)

  const {
    result: [channel, otherChannel],
  } = await createSalesChannelsWorkflow(container).run({
    input: { salesChannelsData: [{ name: "Store" }, { name: "Other" }] },
  })
  const {
    result: [apiKey],
  } = await createApiKeysWorkflow(container).run({
    input: {
      api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
    },
  })
  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: { id: apiKey.id, add: [channel.id] },
  })
  const {
    result: [location, otherLocation],
  } = await createStockLocationsWorkflow(container).run({
    input: { locations: [{ name: "Lima" }, { name: "Other" }] },
  })
  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: location.id, add: [channel.id] },
  })
  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: otherLocation.id, add: [otherChannel.id] },
  })

  const { result: categories } = await createProductCategoriesWorkflow(
    container,
  ).run({
    input: {
      product_categories: [
        { name: "Phones", is_active: true },
        { name: "Inactive", is_active: false },
        { name: "Internal", is_active: true, is_internal: true },
        { name: "Bare", is_active: true },
      ],
    },
  })
  const {
    result: [apple],
  } = await createCollectionsWorkflow(container).run({
    input: { collections: [{ title: "Apple", handle: "apple" }] },
  })

  const variant = (title: string, manage = true, backorder = false) => ({
    title,
    sku: title,
    options: { Model: title },
    manage_inventory: manage,
    allow_backorder: backorder,
  })
  const product = (
    handle: string,
    variants: ReturnType<typeof variant>[],
    changes: {
      status?: "published" | "draft"
      sales_channel?: string
      collection_id?: string
    } = {},
  ) => ({
    title: handle,
    handle,
    status: changes.status ?? ("published" as const),
    collection_id: changes.collection_id,
    options: [{ title: "Model", values: variants.map((v) => v.title) }],
    sales_channels: [{ id: changes.sales_channel ?? channel.id }],
    variants,
  })
  const { result: products } = await createProductsWorkflow(container).run({
    input: {
      products: [
        product("phone", [
          variant("stocked"),
          variant("reserved"),
          variant("backorder", true, true),
          variant("unmanaged", false),
        ]),
        product("other", [variant("other")], {
          sales_channel: otherChannel.id,
        }),
        product("draft", [variant("draft")], { status: "draft" }),
        product("apple", [variant("apple")], { collection_id: apple.id }),
        product("bare", [variant("bare")]),
      ],
    },
  })
  const [phone, other, draft, appleProduct, bare] = products
  const variants = Object.fromEntries(
    products.flatMap((p) => p.variants.map((v) => [v.title, v.id])),
  ) as Fixture["variants"]

  const { data: items } = await query.graph({
    entity: "inventory_item",
    fields: ["id", "sku"],
  })
  const itemOf = (sku: string) =>
    items.find((item) => item.sku === sku)?.id as string
  const stock = { stocked: 8, reserved: 4, apple: 10, other: 3, draft: 3 }
  await createInventoryLevelsWorkflow(container).run({
    input: {
      inventory_levels: [
        ...Object.entries(stock).map(([sku, quantity]) => ({
          inventory_item_id: itemOf(sku),
          location_id: location.id,
          stocked_quantity: quantity,
        })),
        // Another channel's stock must not count for this key.
        {
          inventory_item_id: itemOf("reserved"),
          location_id: otherLocation.id,
          stocked_quantity: 9,
        },
      ],
    },
  })
  await createReservationsWorkflow(container).run({
    input: {
      reservations: [
        {
          inventory_item_id: itemOf("reserved"),
          location_id: location.id,
          quantity: 3,
        },
      ],
    },
  })

  // Ranks are given out of order: the routes must sort by them.
  const schema = await specs.createSchema([
    { key: "weight", label: "Weight", unit: "kg", kind: "number", rank: 2 },
    {
      key: "screen",
      label: "Screen",
      kind: "text",
      rank: 1,
      filterable: true,
    },
    { key: "nfc", label: "NFC", kind: "boolean", rank: 3, comparable: false },
    { key: "bands", label: "Bands", kind: "list", rank: 4 },
  ])
  const otherSchema = await specs.createSchema([
    { key: "size", label: "Size", kind: "number", rank: 1 },
  ])
  for (const [category, schemaId] of [
    [categories[0], schema.id],
    [categories[1], otherSchema.id],
  ] as const) {
    await link.create({
      [Modules.PRODUCT]: { product_category_id: category.id },
      [SPECS_MODULE]: { spec_schema_id: schemaId },
    })
  }
  const internalSchema = await specs.createSchema([
    { key: "size", label: "Size", kind: "number", rank: 1 },
  ])
  await link.create({
    [Modules.PRODUCT]: { product_category_id: categories[2].id },
    [SPECS_MODULE]: { spec_schema_id: internalSchema.id },
  })

  const rubric = await editorial.createRubric([
    { name: "Battery", rank: 2 },
    { name: "Camera", rank: 1 },
  ])
  const [camera, battery] = rubric.criteria
  for (const target of [phone, other, draft]) {
    const sheet = await specs.upsertSheet(null, schema.id, {
      bands: ["n78", "n41"],
      nfc: false,
      weight: 1.24,
      screen: "OLED",
    })
    const review = await editorial.upsertReview(null, rubric.id, {
      verdict: `Verdict ${target.handle}`,
      for_whom: ["Travel"],
      not_for: ["Gaming"],
      scores: [
        { criterion_id: battery.id, score: 3, note: "Fine" },
        { criterion_id: camera.id, score: 5, note: "Great" },
      ],
    })
    await link.create({
      [Modules.PRODUCT]: { product_id: target.id },
      [SPECS_MODULE]: { product_spec_sheet_id: sheet.id },
    })
    await link.create({
      [Modules.PRODUCT]: { product_id: target.id },
      [EDITORIAL_MODULE]: { expert_review_id: review.id },
    })
  }

  return {
    key: apiKey.token,
    categories: {
      phones: categories[0].id,
      inactive: categories[1].id,
      internal: categories[2].id,
      bare: categories[3].id,
    },
    products: {
      phone: phone.id,
      other: other.id,
      draft: draft.id,
      apple: appleProduct.id,
      bare: bare.id,
    },
    variants,
  }
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let fixture: Fixture

    beforeAll(async () => {
      fixture = await buildFixture(getContainer())
    })

    const get = async (route: string, search: string) =>
      api.get(`/store/${route}?${search}`, {
        headers: { "x-publishable-api-key": fixture.key },
        validateStatus: () => true,
      })
    const many = (name: string, ids: string[]) =>
      ids.map((id) => `${name}%5B%5D=${id}`).join("&")
    const filler = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `unknown_${String(index).padStart(26, "0")}`,
      )

    it.each(ROUTES)("%s requires a publishable key", async (route, name) => {
      const response = await api.get(`/store/${route}?${name}=a`, {
        validateStatus: () => true,
      })

      expect(response.status).toBe(400)
      expect(response.data.message).toContain("x-publishable-api-key")
    })

    it.each(ROUTES)(
      "%s answers 400 without usable ids",
      async (route, name) => {
        for (const search of [
          "",
          `${name}=`,
          `${name}%5Ba%5D=b`,
          `${name}=a%00b`,
        ]) {
          const response = await get(route, search)

          expect([search, response.status]).toEqual([search, 400])
          expect(response.data.type).toBe("invalid_data")
        }
      },
    )

    it.each(ROUTES)(
      "%s takes 200 ids in every spelling and rejects 201",
      async (route, name, envelope) => {
        const known = {
          category_id: fixture.categories.phones,
          product_id: fixture.products.phone,
          variant_id: fixture.variants.stocked,
        }[name]
        // The known id comes last, so a truncated list would lose it.
        const ids = [...filler(199), known]
        for (const search of [
          many(name, ids),
          ids.map((id) => `${name}=${id}`).join("&"),
        ]) {
          const response = await get(route, search)

          expect(response.status).toBe(200)
          expect(response.data[envelope]).toHaveLength(1)
        }

        const tooMany = await get(route, many(name, [...filler(200), known]))

        expect(tooMany.status).toBe(400)
        expect(tooMany.data.type).toBe("invalid_data")
      },
    )

    it("answers the spec schemas of visible categories", async () => {
      const { phones, inactive, internal, bare } = fixture.categories

      const response = await get(
        "spec-schemas",
        many("category_id", [inactive, internal, bare, "pcat_nope", phones]),
      )

      const definition = (
        key: string,
        label: string,
        kind: string,
        rank: number,
        changes: object = {},
      ) => ({
        key,
        label,
        unit: null,
        kind,
        filterable: false,
        comparable: true,
        rank,
        ...changes,
      })
      expect(response.data).toEqual({
        spec_schemas: [
          {
            category_id: phones,
            definitions: [
              definition("screen", "Screen", "text", 1, { filterable: true }),
              definition("weight", "Weight", "number", 2, { unit: "kg" }),
              definition("nfc", "NFC", "boolean", 3, { comparable: false }),
              definition("bands", "Bands", "list", 4),
            ],
          },
        ],
      })
    })

    it("answers specs in rank order with the entered decimals", async () => {
      const { phone, other, draft, bare } = fixture.products

      const response = await get(
        "product-specs",
        many("product_id", [draft, other, bare, "prod_nope", phone]),
      )

      expect(response.data.product_specs).toHaveLength(1)
      const [entry] = response.data.product_specs
      expect(entry.product_id).toBe(phone)
      expect(
        entry.specs.map((spec: { key: string; value: unknown }) => [
          spec.key,
          spec.value,
        ]),
      ).toEqual([
        ["screen", "OLED"],
        ["weight", 1.24],
        ["nfc", false],
        ["bands", ["n78", "n41"]],
      ])
      expect(entry.specs[1]).toEqual({
        key: "weight",
        label: "Weight",
        unit: "kg",
        kind: "number",
        value: 1.24,
        rank: 2,
        filterable: false,
        comparable: true,
      })
    })

    it("answers reviews with scores in rank order", async () => {
      const { phone, other, draft, bare } = fixture.products

      const response = await get(
        "expert-reviews",
        many("product_id", [draft, other, bare, "prod_nope", phone]),
      )

      expect(response.data).toEqual({
        expert_reviews: [
          {
            product_id: phone,
            verdict: "Verdict phone",
            for_whom: ["Travel"],
            not_for: ["Gaming"],
            scores: [
              { criterion: "Camera", rank: 1, score: 5, note: "Great" },
              { criterion: "Battery", rank: 2, score: 3, note: "Fine" },
            ],
          },
        ],
      })
    })

    it("answers availability in the requested order", async () => {
      const v = fixture.variants

      const response = await get(
        "variant-availability",
        many("variant_id", [
          v.reserved,
          v.other,
          v.draft,
          "variant_nope",
          v.apple,
          v.backorder,
          v.unmanaged,
          v.stocked,
        ]),
      )

      const unavailable = (variant_id: string) => ({
        variant_id,
        status: "unavailable",
        lead_time_days: null,
        max_quantity: 0,
      })
      const inStock = (variant_id: string, max_quantity: number) => ({
        variant_id,
        status: "in_stock",
        lead_time_days: null,
        max_quantity,
      })
      expect(response.data).toEqual({
        variant_availability: [
          inStock(v.reserved, 1),
          unavailable(v.apple),
          unavailable(v.backorder),
          unavailable(v.unmanaged),
          inStock(v.stocked, 5),
        ],
      })
    })

    it("answers backorder with the lead time of the eligible offer", async () => {
      const container = getContainer()
      const procurement =
        container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
      const supplier = await procurement.createSupplier({
        name: "Importer",
        type: "local_importer",
      })
      // The lower priority wins over the shorter lead time.
      const offers = [
        { priority: 1, lead_time_min_days: 2, lead_time_max_days: 3 },
        { priority: 0, lead_time_min_days: 15, lead_time_max_days: 20 },
      ]
      for (const terms of offers) {
        const offer = await procurement.createOffer({
          supplier_id: supplier.id,
          ...terms,
        })
        await container.resolve(ContainerRegistrationKeys.LINK).create({
          [Modules.PRODUCT]: { product_variant_id: fixture.variants.backorder },
          [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
        })
      }

      const response = await get(
        "variant-availability",
        many("variant_id", [fixture.variants.backorder]),
      )

      expect(response.data).toEqual({
        variant_availability: [
          {
            variant_id: fixture.variants.backorder,
            status: "backorder",
            lead_time_days: { min: 15, max: 20 },
            max_quantity: 2,
          },
        ],
      })
    })

    it("accepts a single id without brackets", async () => {
      const response = await get(
        "variant-availability",
        `variant_id=${fixture.variants.stocked}`,
      )

      expect(response.data.variant_availability).toHaveLength(1)
    })
  },
})
