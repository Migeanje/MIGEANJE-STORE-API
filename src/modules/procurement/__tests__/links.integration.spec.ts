import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createProductsWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { PROCUREMENT_MODULE } from ".."
import type { OfferCandidate } from "../domain/offer"
import type ProcurementModuleService from "../service"

jest.setTimeout(240 * 1000)

// The whole application, so the links of `src/links` and the module's
// migration are loaded as they run.
medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    describe("procurement module links", () => {
      it("reads offers and requests on a variant, items on an order", async () => {
        const container = getContainer()
        const procurement =
          container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
        const link = container.resolve(ContainerRegistrationKeys.LINK)
        const query = container.resolve(ContainerRegistrationKeys.QUERY)

        const { result } = await createProductsWorkflow(container).run({
          input: {
            products: [
              {
                title: "Dock",
                status: "published",
                options: [{ title: "Talla", values: ["única"] }],
                variants: [{ title: "única", options: { Talla: "única" } }],
              },
            ],
          },
        })
        const variantId = result[0].variants[0].id
        const order = await container
          .resolve(Modules.ORDER)
          .createOrders({ currency_code: "pen" })

        const supplier = await procurement.createSupplier({
          name: "Importador",
          type: "local_importer",
        })
        const offer = await procurement.createOffer({
          supplier_id: supplier.id,
          lead_time_min_days: 15,
          lead_time_max_days: 20,
          priority: 0,
        })
        const [request] = await procurement.createRestockRequests([
          { email: "ana@example.com" },
        ])
        const {
          items: [item],
        } = await procurement.createItems([
          {
            line_item_id: "ordli_1",
            supplier_offer_id: offer.id,
            quantity: 1,
            expected_by: "2026-12-30",
          },
        ])
        await link.create([
          {
            [Modules.PRODUCT]: { product_variant_id: variantId },
            [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
          },
          {
            [Modules.PRODUCT]: { product_variant_id: variantId },
            [PROCUREMENT_MODULE]: { restock_request_id: request.id },
          },
          {
            [Modules.ORDER]: { order_id: order.id },
            [PROCUREMENT_MODULE]: { procurement_item_id: item.id },
          },
        ])

        const {
          data: [variant],
        } = await query.graph({
          entity: "variant",
          fields: [
            "id",
            "supplier_offers.*",
            "supplier_offers.supplier.*",
            "restock_requests.*",
          ],
          filters: { id: variantId },
        })
        expect(variant).toMatchObject({
          supplier_offers: [
            { id: offer.id, supplier: { type: "local_importer" } },
          ],
          restock_requests: [{ id: request.id }],
        })
        const chosen = await procurement.eligibleOffer(
          (variant as unknown as { supplier_offers: OfferCandidate[] })
            .supplier_offers,
        )
        expect(chosen?.id).toBe(offer.id)

        const {
          data: [stored],
        } = await query.graph({
          entity: "order",
          fields: ["id", "procurement_items.*"],
          filters: { id: order.id },
        })
        expect(stored).toMatchObject({
          procurement_items: [{ id: item.id, status: "pending" }],
        })

        const { data: back } = await query.graph({
          entity: "supplier_offer",
          fields: ["id", "product_variant.id"],
        })
        expect(back).toMatchObject([{ product_variant: { id: variantId } }])
      })
    })
  },
})
