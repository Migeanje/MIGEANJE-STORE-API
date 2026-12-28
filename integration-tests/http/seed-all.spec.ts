import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createRegionsWorkflow,
  updateRegionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { snapshot } from "../../src/scripts/seed/__tests__/support"
import {
  failures,
  runAppleCheck,
  runCounts,
} from "../../src/scripts/seed/check"
import { LAYERS } from "../../src/scripts/seed/layers"
import { graphRows } from "../../src/scripts/seed/query"
import { runSeed } from "../../src/scripts/seed/run"

jest.setTimeout(600 * 1000)

// Registers pp_culqi_culqi (the seed never calls Culqi). Set here because
// medusa-config is loaded before the runner applies its env.
process.env.CULQI_SECRET_KEY = "sk_test_simulated"
// A test process registers Culqi only with a loopback address; nothing listens.
process.env.CULQI_API_URL = "http://127.0.0.1:9"

const development = {
  nodeEnv: "development",
  env: { SEED_DEMO_PASSWORD: "demo-password-for-tests" },
  regime: "nrus" as const,
}

const regionProviders = async (container: MedusaContainer) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "region",
    fields: ["id", "payment_providers.id"],
  })
  return data.map((region) => ({
    id: region.id,
    providers: (region.payment_providers ?? [])
      .map((provider) => provider?.id)
      .sort(),
  }))
}

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    describe("seed, all layers", () => {
      it("runs twice: the second run creates nothing and changes nothing", async () => {
        const container = getContainer()
        await runSeed(container, [], development)
        const before = await snapshot(container)

        await runSeed(container, [], development)

        expect(await snapshot(container)).toEqual(before)
      })

      it("passes the post-seed check: every count of docs/seed-plan.md and the Apple line", async () => {
        const container = getContainer()
        await runSeed(container, [], development)

        const results = [
          ...(await runCounts(container, LAYERS, "nrus")),
          ...(await runAppleCheck(container)),
        ]

        expect(failures(results)).toEqual([])
        expect(results.filter((result) => result.status === "skipped")).toEqual(
          [],
        )
        for (const name of [
          "Demo supplier and 7 offers",
          "No supplier offer on an Apple variant",
        ]) {
          expect(results).toContainEqual(
            expect.objectContaining({ name, status: "pass" }),
          )
        }
      })

      it("gives the Perú region pp_culqi_culqi", async () => {
        const container = getContainer()

        await runSeed(container, ["setup"], development)

        expect(await regionProviders(container)).toEqual([
          { id: expect.any(String), providers: ["pp_culqi_culqi"] },
        ])
      })

      it("adds pp_culqi_culqi to an existing region once, keeping its providers", async () => {
        const container = getContainer()
        const {
          result: [region],
        } = await createRegionsWorkflow(container).run({
          input: {
            regions: [
              {
                name: "Perú",
                currency_code: "pen",
                countries: ["pe"],
                payment_providers: ["pp_system_default"],
              },
            ],
          },
        })

        await runSeed(container, ["setup"], development)
        const before = await snapshot(container)
        await runSeed(container, ["setup"], development)

        expect(await regionProviders(container)).toEqual([
          {
            id: region.id,
            providers: ["pp_culqi_culqi", "pp_system_default"],
          },
        ])
        expect(await snapshot(container)).toEqual(before)
        // The seed keeps the provider; the check refuses it.
        expect(
          failures(await runCounts(container, ["setup"], "nrus")).map(
            (result) => result.name,
          ),
        ).toEqual(["Region takes no unpaid payment provider"])
      })

      it("fails the check when the region loses pp_culqi_culqi", async () => {
        const container = getContainer()
        await runSeed(container, ["setup"], development)
        const [region] = await regionProviders(container)
        await updateRegionsWorkflow(container).run({
          input: {
            selector: { id: region.id },
            update: { payment_providers: [] },
          },
        })

        expect(
          failures(await runCounts(container, ["setup"], "nrus")).map(
            (result) => result.name,
          ),
        ).toEqual(["Region payment provider pp_culqi_culqi"])
      })

      it("rejects an unknown layer before writing anything", async () => {
        const container = getContainer()
        const before = await snapshot(container)

        await expect(
          runSeed(container, ["setup", "nope"], development),
        ).rejects.toThrow(
          "Unknown seed layer: nope. Layers: reference, setup, catalog, demo.",
        )

        expect(await snapshot(container)).toEqual(before)
      })

      it("refuses a run that includes the demo layer in production before writing anything", async () => {
        const container = getContainer()
        const before = await snapshot(container)

        await expect(
          runSeed(container, [], { ...development, nodeEnv: "production" }),
        ).rejects.toThrow(/production/)

        expect(await snapshot(container)).toEqual(before)
      })

      it("runs without the demo layer in production", async () => {
        const container = getContainer()

        await runSeed(container, ["reference", "setup", "catalog"], {
          nodeEnv: "production",
          env: {},
        })

        const results = await runCounts(
          container,
          ["reference", "setup", "catalog"],
          "nrus",
        )
        expect(failures(results)).toEqual([])
        expect(
          await container.resolve(Modules.CUSTOMER).listCustomers({}),
        ).toEqual([])
      })

      it("fails the Apple line check on a supplier offer of an Apple variant", async () => {
        const container = getContainer()
        await runSeed(container, ["reference", "setup", "catalog"], development)
        const [variant] = await graphRows<{ id: string }>(
          container,
          "product_variant",
          ["id"],
          { sku: "APL-MFHP4" },
        )
        const procurement =
          container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
        const supplier = await procurement.createSupplier({
          name: "Importer",
          type: "local_importer",
        })
        // Even an inactive offer: the line has none at all.
        const offer = await procurement.createOffer({
          supplier_id: supplier.id,
          lead_time_min_days: 15,
          lead_time_max_days: 20,
          priority: 0,
          active: false,
        })
        await container.resolve(ContainerRegistrationKeys.LINK).create({
          [Modules.PRODUCT]: { product_variant_id: variant.id },
          [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
        })

        expect(failures(await runAppleCheck(container))).toEqual([
          {
            name: "No supplier offer on an Apple variant",
            status: "fail",
            detail: "offending variants: APL-MFHP4",
          },
        ])
      })

      it("fails the run on an Apple variant that could be bought, lists it, and never repairs it", async () => {
        const container = getContainer()
        await runSeed(container, ["reference", "setup", "catalog"], development)
        const variants = await graphRows<{ id: string; sku: string }>(
          container,
          "product_variant",
          ["id", "sku"],
          { sku: "APL-MFHP4" },
        )
        const product = container.resolve(Modules.PRODUCT)
        await product.updateProductVariants(variants[0].id, {
          allow_backorder: true,
        })

        const check = await runAppleCheck(container)
        expect(failures(check)).toEqual([
          expect.objectContaining({
            detail: expect.stringContaining("APL-MFHP4"),
          }),
        ])

        await expect(
          runSeed(container, ["catalog"], development),
        ).rejects.toThrow(/APL-MFHP4/)
        const [after] = await product.listProductVariants({ sku: "APL-MFHP4" })
        expect(after.allow_backorder).toBe(true)
      })
    })
  },
})
