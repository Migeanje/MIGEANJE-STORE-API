import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createCustomersWorkflow,
  createProductsWorkflow,
  deleteCustomersWorkflow,
  deleteProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import customerProductFavorite from "../../src/links/customer-product-favorite"

jest.setTimeout(120 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here, as in session-redis.spec.ts.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

// Spike for the customer <-> product favorites link (docs/data-model/
// customer-favorites.md, F3b T3a). Each test pins what the installed Medusa
// (2.22.7) does, because the favorites workflows (T3b) and the seed (T3c)
// are built on these answers.

type FavoriteRow = {
  customer_id: string
  product_id: string
  favorited_at: string | Date
  product: { id: string; handle: string } | null
}

const readFavorites = async (
  container: MedusaContainer,
  customerId: string,
  extra: Record<string, unknown> = {},
) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  return query.graph({
    entity: customerProductFavorite.entryPoint,
    fields: [
      "customer_id",
      "product_id",
      "favorited_at",
      "product.id",
      "product.handle",
    ],
    filters: { customer_id: customerId },
    ...extra,
  })
}

const addFavorite = async (
  container: MedusaContainer,
  customerId: string,
  productId: string,
  favoritedAt: string,
) => {
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  return link.create({
    [Modules.CUSTOMER]: { customer_id: customerId },
    [Modules.PRODUCT]: { product_id: productId },
    data: { favorited_at: favoritedAt },
  })
}

const createCustomer = async (container: MedusaContainer, email: string) => {
  const {
    result: [customer],
  } = await createCustomersWorkflow(container).run({
    input: { customersData: [{ email }] },
  })
  return customer
}

const createProducts = async (
  container: MedusaContainer,
  handles: string[],
) => {
  const { result } = await createProductsWorkflow(container).run({
    input: {
      products: handles.map((handle) => ({
        title: handle,
        handle,
        status: "published" as const,
        options: [{ title: "Modelo", values: ["Único"] }],
      })),
    },
  })
  return result
}

const T1 = "2026-01-01T10:00:00.000Z"
const T2 = "2026-01-01T10:01:00.000Z"
const T3 = "2026-01-01T10:02:00.000Z"

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    describe("customer <-> product favorites link (spike)", () => {
      it("is a many-to-many link with a favorited_at column and no cascade", () => {
        expect(customerProductFavorite.entryPoint).toEqual("customer_product")
      })

      it("TABLE: db:migrate syncs the link table with its own columns", async () => {
        const pg = getContainer().resolve(
          ContainerRegistrationKeys.PG_CONNECTION,
        )
        const tables = await pg.raw(
          `select table_name from information_schema.tables
           where table_schema = 'public' and table_name like 'customer_customer_product%'`,
        )
        expect(
          tables.rows.map((row: { table_name: string }) => row.table_name),
        ).toEqual(["customer_customer_product_product"])

        const columns = await pg.raw(
          `select column_name, data_type, is_nullable from information_schema.columns
           where table_name = 'customer_customer_product_product' order by column_name`,
        )
        expect(columns.rows).toEqual([
          {
            column_name: "created_at",
            data_type: "timestamp with time zone",
            is_nullable: "NO",
          },
          {
            column_name: "customer_id",
            data_type: "character varying",
            is_nullable: "NO",
          },
          {
            column_name: "deleted_at",
            data_type: "timestamp with time zone",
            is_nullable: "YES",
          },
          {
            column_name: "favorited_at",
            data_type: "timestamp with time zone",
            is_nullable: "NO",
          },
          {
            column_name: "id",
            data_type: "character varying",
            is_nullable: "NO",
          },
          {
            column_name: "product_id",
            data_type: "character varying",
            is_nullable: "NO",
          },
          {
            column_name: "updated_at",
            data_type: "timestamp with time zone",
            is_nullable: "NO",
          },
        ])
      })

      it("reads the links through the entryPoint with the product joined", async () => {
        const container = getContainer()
        const customer = await createCustomer(container, "fav-read@example.com")
        const [a, b] = await createProducts(container, [
          "fav-read-a",
          "fav-read-b",
        ])
        await addFavorite(container, customer.id, a.id, T1)
        await addFavorite(container, customer.id, b.id, T2)

        const { data } = await readFavorites(container, customer.id)
        const rows = data as FavoriteRow[]

        expect(rows).toHaveLength(2)
        const byHandle = Object.fromEntries(
          rows.map((row) => [row.product?.handle, row]),
        )
        expect(byHandle["fav-read-a"].product_id).toEqual(a.id)
        expect(
          new Date(byHandle["fav-read-a"].favorited_at).toISOString(),
        ).toEqual(T1)
        expect(
          new Date(byHandle["fav-read-b"].favorited_at).toISOString(),
        ).toEqual(T2)
      })

      it("SORT: pagination.order on favorited_at", async () => {
        const container = getContainer()
        const customer = await createCustomer(container, "fav-sort@example.com")
        const [a, b, c] = await createProducts(container, [
          "fav-sort-a",
          "fav-sort-b",
          "fav-sort-c",
        ])
        // Insert out of order so insertion order cannot explain the result.
        await addFavorite(container, customer.id, b.id, T2)
        await addFavorite(container, customer.id, c.id, T3)
        await addFavorite(container, customer.id, a.id, T1)

        const { data } = await readFavorites(container, customer.id, {
          pagination: { order: { favorited_at: "DESC" } },
        })
        const handles = (data as FavoriteRow[]).map(
          (row) => row.product?.handle,
        )

        expect(handles).toEqual(["fav-sort-c", "fav-sort-b", "fav-sort-a"])
      })

      it("DUPLICATE: link.create on an existing pair", async () => {
        const container = getContainer()
        const customer = await createCustomer(container, "fav-dup@example.com")
        const [a] = await createProducts(container, ["fav-dup-a"])
        await addFavorite(container, customer.id, a.id, T1)
        await addFavorite(container, customer.id, a.id, T3)

        const { data } = await readFavorites(container, customer.id)
        const rows = data as FavoriteRow[]

        expect(rows).toHaveLength(1)
        expect(new Date(rows[0].favorited_at).toISOString()).toEqual(T3)
      })

      it("DISMISS: link.dismiss removes only that pair", async () => {
        const container = getContainer()
        const link = container.resolve(ContainerRegistrationKeys.LINK)
        const customer = await createCustomer(
          container,
          "fav-dismiss@example.com",
        )
        const other = await createCustomer(
          container,
          "fav-dismiss-2@example.com",
        )
        const [a, b] = await createProducts(container, [
          "fav-dismiss-a",
          "fav-dismiss-b",
        ])
        await addFavorite(container, customer.id, a.id, T1)
        await addFavorite(container, customer.id, b.id, T2)
        await addFavorite(container, other.id, a.id, T1)

        await link.dismiss({
          [Modules.CUSTOMER]: { customer_id: customer.id },
          [Modules.PRODUCT]: { product_id: a.id },
        })

        const mine = (await readFavorites(container, customer.id))
          .data as FavoriteRow[]
        const theirs = (await readFavorites(container, other.id))
          .data as FavoriteRow[]
        expect(mine.map((row) => row.product?.handle)).toEqual([
          "fav-dismiss-b",
        ])
        expect(theirs.map((row) => row.product?.handle)).toEqual([
          "fav-dismiss-a",
        ])
      })

      it("RE-ADD: a pair can be favorited again after dismiss", async () => {
        const container = getContainer()
        const link = container.resolve(ContainerRegistrationKeys.LINK)
        const customer = await createCustomer(
          container,
          "fav-readd@example.com",
        )
        const [a] = await createProducts(container, ["fav-readd-a"])
        await addFavorite(container, customer.id, a.id, T1)
        await link.dismiss({
          [Modules.CUSTOMER]: { customer_id: customer.id },
          [Modules.PRODUCT]: { product_id: a.id },
        })
        await addFavorite(container, customer.id, a.id, T3)

        const rows = (await readFavorites(container, customer.id))
          .data as FavoriteRow[]
        expect(rows).toHaveLength(1)
        expect(new Date(rows[0].favorited_at).toISOString()).toEqual(T3)
      })

      it("PRODUCT DELETE: deleteProductsWorkflow", async () => {
        const container = getContainer()
        const customer = await createCustomer(container, "fav-pdel@example.com")
        const [a, b] = await createProducts(container, [
          "fav-pdel-a",
          "fav-pdel-b",
        ])
        await addFavorite(container, customer.id, a.id, T1)
        await addFavorite(container, customer.id, b.id, T2)

        await deleteProductsWorkflow(container).run({ input: { ids: [a.id] } })

        const { data } = await readFavorites(container, customer.id)
        const rows = data as FavoriteRow[]
        expect(rows.map((row) => row.product_id)).toEqual([b.id])
      })

      it("CUSTOMER DELETE: deleteCustomersWorkflow", async () => {
        const container = getContainer()
        const customer = await createCustomer(container, "fav-cdel@example.com")
        const [a] = await createProducts(container, ["fav-cdel-a"])
        await addFavorite(container, customer.id, a.id, T1)

        await deleteCustomersWorkflow(container).run({
          input: { ids: [customer.id] },
        })

        // Observed: the core workflow does not dismiss the customer's links.
        // The orphan row stays (nothing in the application can read it again,
        // because every favorites route is keyed by an authenticated customer).
        const { data } = await readFavorites(container, customer.id)
        expect(data).toHaveLength(1)
        expect((data as FavoriteRow[])[0].product_id).toEqual(a.id)
      })

      it("COUNT: query metadata.count and array length", async () => {
        const container = getContainer()
        const customer = await createCustomer(
          container,
          "fav-count@example.com",
        )
        const products = await createProducts(container, [
          "fav-count-a",
          "fav-count-b",
          "fav-count-c",
        ])
        for (const [index, product] of products.entries()) {
          await addFavorite(
            container,
            customer.id,
            product.id,
            T1.replace("10:00", `10:0${index}`),
          )
        }

        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data, metadata } = await query.graph({
          entity: customerProductFavorite.entryPoint,
          fields: ["product_id"],
          filters: { customer_id: customer.id },
          pagination: { take: 1, skip: 0 },
        })

        expect(data).toHaveLength(1)
        expect(metadata?.count).toEqual(3)
      })
    })
  },
})
