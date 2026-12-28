import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import customerProductFavorite from "../../src/links/customer-product-favorite"
import { PROCUREMENT_MODULE } from "../../src/modules/procurement"
import type ProcurementModuleService from "../../src/modules/procurement/service"
import { snapshot } from "../../src/scripts/seed/__tests__/support"
import { seedCatalog } from "../../src/scripts/seed/catalog"
import { runCounts } from "../../src/scripts/seed/check"
import { seedDemo } from "../../src/scripts/seed/demo"
import { graphRows } from "../../src/scripts/seed/query"
import { seedReference } from "../../src/scripts/seed/reference"
import { seedSetup } from "../../src/scripts/seed/setup"
import { PRODUCTS } from "../../src/scripts/seed-data/products"

jest.setTimeout(300 * 1000)

// Sign-in runs the auth throttles, which fail closed without Redis. The URL is
// set here because medusa-config is loaded before the runner applies its env.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const PASSWORD = "demo-password-for-tests"
const env = { SEED_DEMO_PASSWORD: PASSWORD }
const development = { nodeEnv: "development", env }

const IN_STOCK = PRODUCTS.flatMap((product) =>
  product.variants.filter((v) => v.availability === "in_stock"),
).map((variant) => variant.sku)

const stockBySku = async (container: MedusaContainer) => {
  const items = await graphRows<{
    sku: string
    location_levels: { stocked_quantity: number | string }[]
  }>(container, "inventory_item", ["sku", "location_levels.stocked_quantity"])
  return new Map(
    items.map((item) => [
      item.sku,
      item.location_levels.map((level) => Number(level.stocked_quantity)),
    ]),
  )
}

type FavoriteRow = {
  product_id: string
  favorited_at: string | Date
  product: { handle: string }
}

/** The demo customer's favorites, newest first, as the favorites list reads them. */
const demoFavorites = async (container: MedusaContainer) => {
  const [customer] = await graphRows<{ id: string }>(
    container,
    "customer",
    ["id"],
    { email: "demo@migeanje.pe" },
  )
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: customerProductFavorite.entryPoint,
    fields: ["product_id", "favorited_at", "product.handle"],
    filters: { customer_id: customer.id },
    pagination: { order: { favorited_at: "DESC" } },
  })
  return (data as unknown as FavoriteRow[]).map((row) => ({
    product_id: row.product_id,
    handle: row.product.handle,
    favorited_at: new Date(row.favorited_at).toISOString(),
  }))
}

const seedBase = async (container: MedusaContainer) => {
  await seedReference(container)
  await seedSetup(container, { regime: "nrus" })
  await seedCatalog(container)
}

const BACKORDER = PRODUCTS.flatMap((product) =>
  product.variants.filter((v) => v.availability === "backorder"),
).map((variant) => variant.sku)

const procurementOf = (container: MedusaContainer) =>
  container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)

/** The linked offers, as `sku` and offer. */
const linkedOffers = async (container: MedusaContainer) => {
  const variants = await graphRows<{
    sku: string
    supplier_offers?: ({ id: string; supplier_id: string } | null)[]
  }>(container, "variant", ["sku", "supplier_offers.*"])
  return variants.flatMap(({ sku, supplier_offers }) =>
    (supplier_offers ?? []).flatMap((offer) =>
      offer ? [{ sku, ...offer }] : [],
    ),
  )
}

const offersCheck = async (container: MedusaContainer) =>
  (await runCounts(container, ["demo"])).find(
    (result) => result.name === "Demo supplier and 7 offers",
  )?.status

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("seed demo layer", () => {
      it("refuses to run when NODE_ENV is production, and writes nothing", async () => {
        const container = getContainer()
        await seedBase(container)
        const before = await snapshot(container)

        await expect(
          seedDemo(container, { nodeEnv: "production", env }),
        ).rejects.toThrow(/production/)

        expect(await snapshot(container)).toEqual(before)
      })

      it("refuses to run without SEED_DEMO_PASSWORD, and writes nothing", async () => {
        const container = getContainer()
        await seedBase(container)
        const before = await snapshot(container)

        await expect(
          seedDemo(container, { nodeEnv: "development", env: {} }),
        ).rejects.toThrow(/SEED_DEMO_PASSWORD/)

        expect(await snapshot(container)).toEqual(before)
      })

      it("needs the catalog first and writes nothing without it", async () => {
        const container = getContainer()
        await seedReference(container)
        await seedSetup(container, { regime: "nrus" })
        const before = await snapshot(container)

        await expect(seedDemo(container, development)).rejects.toThrow(
          /catalog layers first/,
        )

        expect(await snapshot(container)).toEqual(before)
      })

      it("stocks the 24 in-stock variants at 10 and leaves the other 32 at 0", async () => {
        const container = getContainer()
        await seedBase(container)

        const result = await seedDemo(container, development)

        expect(result.created.stockLevels).toBe(24)
        const stock = await stockBySku(container)
        expect(stock.size).toBe(56)
        for (const [sku, levels] of stock) {
          expect(levels).toEqual([IN_STOCK.includes(sku) ? 10 : 0])
        }
        expect(IN_STOCK).toHaveLength(24)
      })

      it("creates the demo customer who can sign in with the password from the environment", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)

        const [customer] = await graphRows<{
          email: string
          first_name: string
          last_name: string
          phone: string
          has_account: boolean
        }>(container, "customer", [
          "email",
          "first_name",
          "last_name",
          "phone",
          "has_account",
        ])
        expect(customer).toMatchObject({
          email: "demo@migeanje.pe",
          first_name: "Lucía",
          last_name: "Demo",
          phone: "900000000",
          has_account: true,
        })

        const login = await api.post("/auth/customer/emailpass", {
          email: "demo@migeanje.pe",
          password: PASSWORD,
        })
        expect(login.status).toBe(200)
        expect(login.data.token).toEqual(expect.any(String))
        expect(login.data.verification_required).toBeUndefined()

        const wrong = await api
          .post("/auth/customer/emailpass", {
            email: "demo@migeanje.pe",
            password: "not-the-password",
          })
          .catch((error) => error.response)
        expect(wrong.status).toBe(401)
      })

      it("marks the demo identity verified once, and a second run adds and changes nothing", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const auth = container.resolve(Modules.AUTH)
        const verifications = () =>
          auth.listAuthVerifications({
            entity_id: "demo@migeanje.pe",
            entity_type: "email",
          })

        const first = await verifications()
        expect(first).toHaveLength(1)
        expect(first[0].verified_at).toBeTruthy()
        expect(first[0].code_provider).toBe("token")

        await seedDemo(container, development)

        expect(await verifications()).toEqual(first)
      })

      it("reports the demo email as verified, and fails the check when it is not", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const verified = (results: Awaited<ReturnType<typeof runCounts>>) =>
          results.find((result) => result.name === "Demo email verified")

        expect(verified(await runCounts(container, ["demo"]))?.status).toBe(
          "pass",
        )

        const auth = container.resolve(Modules.AUTH)
        const [row] = await auth.listAuthVerifications({
          entity_id: "demo@migeanje.pe",
        })
        // Generated by MedusaService, but missing from the module's interface.
        await (
          auth as unknown as {
            deleteAuthVerifications(id: string): Promise<void>
          }
        ).deleteAuthVerifications(String(row.id))

        expect(verified(await runCounts(container, ["demo"]))?.status).toBe(
          "fail",
        )
      })

      it("creates the 2 addresses with the ubigeo as postal code and the subdivision as province", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)

        const addresses = await graphRows<{
          address_name: string
          address_1: string
          address_2: string | null
          city: string
          province: string
          postal_code: string
          country_code: string
          first_name: string
          last_name: string
          is_default_shipping: boolean
        }>(container, "customer_address", [
          "address_name",
          "address_1",
          "address_2",
          "city",
          "province",
          "postal_code",
          "country_code",
          "first_name",
          "last_name",
          "is_default_shipping",
        ])
        const byName = Object.fromEntries(
          addresses.map((address) => [address.address_name, address]),
        )
        expect(Object.keys(byName).sort()).toEqual(["Casa", "Oficina"])
        expect(byName.Casa).toMatchObject({
          address_1: "Av. José Pardo 500, dpto. 302",
          address_2: "Cerca al óvalo Gutiérrez",
          city: "Miraflores",
          province: "pe-lma",
          postal_code: "150122",
          country_code: "pe",
          first_name: "Lucía",
          last_name: "Demo",
          is_default_shipping: true,
        })
        expect(byName.Oficina).toMatchObject({
          address_1: "Calle Mercaderes 210, oficina 4",
          city: "Arequipa",
          province: "pe-are",
          postal_code: "040101",
          is_default_shipping: false,
        })
        expect(byName.Oficina.address_2 || null).toBeNull()
      })

      it("links the 2 favorites one minute apart, the first slug newest", async () => {
        const container = getContainer()
        await seedBase(container)

        const result = await seedDemo(container, development)

        const favorites = await demoFavorites(container)
        expect(favorites.map((favorite) => favorite.handle)).toEqual([
          "anker-prime-charger-100w-3-puertos",
          "soundcore-liberty-5",
        ])
        expect(
          new Date(favorites[0].favorited_at).getTime() -
            new Date(favorites[1].favorited_at).getTime(),
        ).toBe(60_000)
        expect(result.created.favorites).toBe(2)
      })

      it("leaves existing favorites untouched on a second run", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const before = await demoFavorites(container)

        const second = await seedDemo(container, development)

        expect(second.created.favorites).toBe(0)
        expect(await demoFavorites(container)).toEqual(before)
      })

      it("adds only the favorite that is missing and keeps the other one's date", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const before = await demoFavorites(container)
        const link = container.resolve(ContainerRegistrationKeys.LINK)
        await link.dismiss({
          [Modules.CUSTOMER]: {
            customer_id: (
              await graphRows<{ id: string }>(container, "customer", ["id"])
            )[0].id,
          },
          [Modules.PRODUCT]: { product_id: before[0].product_id },
        })

        const second = await seedDemo(container, development)

        expect(second.created.favorites).toBe(1)
        const after = await demoFavorites(container)
        expect(after.map((favorite) => favorite.handle)).toEqual(
          before.map((favorite) => favorite.handle),
        )
        expect(after.find((f) => f.handle === before[1].handle)).toEqual(
          before[1],
        )
      })

      it("keeps the first slug newest when only the second one is missing and the first is old", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const before = await demoFavorites(container)
        const [customer] = await graphRows<{ id: string }>(
          container,
          "customer",
          ["id"],
        )
        const link = container.resolve(ContainerRegistrationKeys.LINK)
        const pair = (productId: string) => ({
          [Modules.CUSTOMER]: { customer_id: customer.id },
          [Modules.PRODUCT]: { product_id: productId },
        })
        // The first slug was favorited long ago; the second is gone.
        await link.dismiss([
          pair(before[0].product_id),
          pair(before[1].product_id),
        ])
        await link.create({
          ...pair(before[0].product_id),
          data: { favorited_at: new Date(Date.now() - 10 * 60_000) },
        })

        const second = await seedDemo(container, development)

        expect(second.created.favorites).toBe(1)
        const after = await demoFavorites(container)
        expect(after.map((favorite) => favorite.handle)).toEqual([
          "anker-prime-charger-100w-3-puertos",
          "soundcore-liberty-5",
        ])
      })

      it("reports the favorites in the check, and fails it when one is removed", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const status = async () =>
          (await runCounts(container, ["demo"])).find(
            (result) => result.name === "Demo favorites",
          )?.status

        expect(await status()).toBe("pass")

        const favorites = await demoFavorites(container)
        const [customer] = await graphRows<{ id: string }>(
          container,
          "customer",
          ["id"],
        )
        const link = container.resolve(ContainerRegistrationKeys.LINK)
        await link.dismiss({
          [Modules.CUSTOMER]: { customer_id: customer.id },
          [Modules.PRODUCT]: { product_id: favorites[1].product_id },
        })

        expect(await status()).toBe("fail")
      })

      it("creates the demo supplier and one linked offer per backorder variant", async () => {
        const container = getContainer()
        await seedBase(container)

        const result = await seedDemo(container, development)

        expect(result.created).toMatchObject({ suppliers: 1, offers: 7 })
        const suppliers = await procurementOf(container).listSuppliers()
        expect(suppliers).toMatchObject([
          {
            name: "Importador local (demo)",
            type: "local_importer",
            ruc: null,
            active: true,
          },
        ])
        const linked = await linkedOffers(container)
        expect(linked.map((offer) => offer.sku).sort()).toEqual(
          [...BACKORDER].sort(),
        )
        expect(BACKORDER).toHaveLength(7)
        for (const offer of linked) {
          expect(offer).toMatchObject({
            supplier_id: suppliers[0].id,
            lead_time_min_days: 15,
            lead_time_max_days: 20,
            priority: 0,
            active: true,
            unit_cost: null,
            currency_code: null,
          })
        }
        expect(
          await procurementOf(container).listSupplierOffers({}),
        ).toHaveLength(7)
      })

      it("changes nothing on a second run after the owner edits the supplier and an offer", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const procurement = procurementOf(container)
        const [supplier] = await procurement.listSuppliers()
        const [offer] = await procurement.listSupplierOffers({})
        await procurement.updateOffer(offer.id, {
          lead_time_max_days: 30,
          priority: 2,
          active: false,
        })
        await procurement.updateSupplier(supplier.id, {
          active: false,
          policy_notes: "Paused",
        })
        const before = await snapshot(container)
        const links = await linkedOffers(container)

        const second = await seedDemo(container, development)

        expect(second.created).toMatchObject({ suppliers: 0, offers: 0 })
        expect(await snapshot(container)).toEqual(before)
        expect(await linkedOffers(container)).toEqual(links)
        expect(await offersCheck(container)).toBe("pass")
      })

      it("fails the supplier and offers check until every offer is linked", async () => {
        const container = getContainer()
        await seedBase(container)

        expect(await offersCheck(container)).toBe("fail")
        await seedDemo(container, development)
        expect(await offersCheck(container)).toBe("pass")

        const [offer] = await linkedOffers(container)
        await procurementOf(container).softDeleteSupplierOffers([offer.id])
        expect(await offersCheck(container)).toBe("fail")
      })

      it("creates and changes nothing on a second run", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const before = await snapshot(container)

        const second = await seedDemo(container, development)

        expect(second.created).toEqual({
          stockLevels: 0,
          customers: 0,
          addresses: 0,
          favorites: 0,
          suppliers: 0,
          offers: 0,
        })
        expect(await snapshot(container)).toEqual(before)
      })

      it("keeps what the owner changed: stock above 0 and the customer's name", async () => {
        const container = getContainer()
        await seedBase(container)
        await seedDemo(container, development)
        const customers = container.resolve(Modules.CUSTOMER)
        const [customer] = await customers.listCustomers({
          email: "demo@migeanje.pe",
        })
        await customers.updateCustomers(customer.id, { first_name: "Otra" })

        const items = await graphRows<{ id: string; sku: string }>(
          container,
          "inventory_item",
          ["id", "sku"],
          { sku: IN_STOCK[0] },
        )
        const inventory = container.resolve(Modules.INVENTORY)
        const [level] = await inventory.listInventoryLevels({
          inventory_item_id: items[0].id,
        })
        await inventory.updateInventoryLevels([
          {
            id: level.id,
            inventory_item_id: items[0].id,
            location_id: level.location_id,
            stocked_quantity: 3,
          },
        ])

        const second = await seedDemo(container, development)

        expect(second.created.stockLevels).toBe(0)
        expect((await stockBySku(container)).get(IN_STOCK[0])).toEqual([3])
        expect((await customers.retrieveCustomer(customer.id)).first_name).toBe(
          "Otra",
        )
      })
    })
  },
})
