import { Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { verifyCustomerEmail } from "../support/verify-customer"

jest.setTimeout(120 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// URL is set here (same pattern as session-redis.spec.ts).
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const PASSWORD = "correct-horse-battery"
const LIMIT_MESSAGE =
  "Tu lista de favoritos está llena: quita uno para guardar otro."

type FavoriteBody = {
  favorites: { product_id: string; handle: string; favorited_at: string }[]
  count: number
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let publishableKey = ""
    let counter = 0

    const reject = async (promise: Promise<unknown>) =>
      promise.then(
        () => {
          throw new Error("Expected the request to be rejected")
        },
        (error) => error.response,
      )

    beforeAll(async () => {
      const {
        result: [apiKey],
      } = await createApiKeysWorkflow(getContainer()).run({
        input: {
          api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
        },
      })
      publishableKey = apiKey.token
    })

    const signUp = async () => {
      const email = `fav-${++counter}@example.com`
      const registration = await api.post("/auth/customer/emailpass/register", {
        email,
        password: PASSWORD,
      })
      const created = await api.post(
        "/store/customers",
        { email },
        {
          headers: {
            authorization: `Bearer ${registration.data.token}`,
            "x-publishable-api-key": publishableKey,
          },
        },
      )
      await verifyCustomerEmail(getContainer(), email)
      const login = await api.post("/auth/customer/emailpass", {
        email,
        password: PASSWORD,
      })
      return {
        id: created.data.customer.id as string,
        headers: {
          headers: {
            authorization: `Bearer ${login.data.token}`,
            "x-publishable-api-key": publishableKey,
          },
        },
      }
    }

    const createProducts = async (
      handles: string[],
      status: "published" | "draft" = "published",
    ) => {
      const { result } = await createProductsWorkflow(getContainer()).run({
        input: {
          products: handles.map((handle) => ({
            title: handle,
            handle,
            status,
            options: [{ title: "Modelo", values: ["Único"] }],
          })),
        },
      })
      return result
    }

    const list = async (customer: { headers: object }) =>
      (await api.get("/store/customers/me/favorites", customer.headers))
        .data as FavoriteBody

    const add = (customer: { headers: object }, productId: string) =>
      api.post(
        "/store/customers/me/favorites",
        { product_id: productId },
        customer.headers,
      )

    const wait = () => new Promise((resolve) => setTimeout(resolve, 15))

    it("answers 401 without a session on all three routes", async () => {
      const headers = { headers: { "x-publishable-api-key": publishableKey } }
      const [get, post, del] = await Promise.all([
        reject(api.get("/store/customers/me/favorites", headers)),
        reject(
          api.post(
            "/store/customers/me/favorites",
            { product_id: "x" },
            headers,
          ),
        ),
        reject(api.delete("/store/customers/me/favorites/x", headers)),
      ])

      expect([get.status, post.status, del.status]).toEqual([401, 401, 401])
    })

    it("lists an empty set for a new customer", async () => {
      const customer = await signUp()

      expect(await list(customer)).toEqual({ favorites: [], count: 0 })
    })

    it("lists favorites newest first and echoes the list on add", async () => {
      const customer = await signUp()
      const [a, b, c] = await createProducts(["list-a", "list-b", "list-c"])

      await add(customer, a.id)
      await wait()
      await add(customer, b.id)
      await wait()
      const response = await add(customer, c.id)

      const body = await list(customer)
      expect(body.count).toEqual(3)
      expect(body.favorites.map((favorite) => favorite.handle)).toEqual([
        "list-c",
        "list-b",
        "list-a",
      ])
      expect(body.favorites[0].product_id).toEqual(c.id)
      expect(typeof body.favorites[0].favorited_at).toEqual("string")
      expect(response.status).toEqual(200)
      expect(response.data).toEqual(body)
    })

    it("adding twice is a no-op that keeps the position and date", async () => {
      const customer = await signUp()
      const [a, b] = await createProducts(["twice-a", "twice-b"])
      await add(customer, a.id)
      await wait()
      await add(customer, b.id)
      const before = await list(customer)
      await wait()

      const again = await add(customer, a.id)

      expect(again.status).toEqual(200)
      expect(again.data).toEqual(before)
      expect(await list(customer)).toEqual(before)
    })

    it("removes a favorite and leaves the others", async () => {
      const customer = await signUp()
      const [a, b] = await createProducts(["rm-a", "rm-b"])
      await add(customer, a.id)
      await add(customer, b.id)

      const response = await api.delete(
        `/store/customers/me/favorites/${a.id}`,
        customer.headers,
      )

      expect(response.status).toEqual(200)
      expect(
        response.data.favorites.map((f: { handle: string }) => f.handle),
      ).toEqual(["rm-b"])
      expect(response.data.count).toEqual(1)
      expect(await list(customer)).toEqual(response.data)
    })

    it("removing a product that is not a favorite succeeds", async () => {
      const customer = await signUp()
      const [a, b] = await createProducts(["notfav-a", "notfav-b"])
      await add(customer, a.id)

      const response = await api.delete(
        `/store/customers/me/favorites/${b.id}`,
        customer.headers,
      )
      const unknown = await api.delete(
        "/store/customers/me/favorites/prod_does_not_exist",
        customer.headers,
      )

      expect(response.status).toEqual(200)
      expect(response.data.count).toEqual(1)
      expect(unknown.status).toEqual(200)
    })

    it("answers 404 invalid_product for an unknown product", async () => {
      const customer = await signUp()

      const response = await reject(add(customer, "prod_does_not_exist"))

      expect(response.status).toEqual(404)
      expect(response.data.type).toEqual("not_found")
      expect(response.data.code).toEqual("invalid_product")
      expect(await list(customer)).toEqual({ favorites: [], count: 0 })
    })

    it("answers 404 invalid_product for an unpublished product", async () => {
      const customer = await signUp()
      const [draft] = await createProducts(["draft-a"], "draft")

      const response = await reject(add(customer, draft.id))

      expect(response.status).toEqual(404)
      expect(response.data.code).toEqual("invalid_product")
      expect(await list(customer)).toEqual({ favorites: [], count: 0 })
    })

    it("hides a favorite once its product is unpublished", async () => {
      const customer = await signUp()
      const [a, b] = await createProducts(["unpub-a", "unpub-b"])
      await add(customer, a.id)
      await add(customer, b.id)

      await getContainer()
        .resolve(Modules.PRODUCT)
        .updateProducts(a.id, { status: "draft" })

      const body = await list(customer)
      expect(body.favorites.map((favorite) => favorite.handle)).toEqual([
        "unpub-b",
      ])
      expect(body.count).toEqual(1)
    })

    it("rejects a body without product_id with 400", async () => {
      const customer = await signUp()

      const response = await reject(
        api.post("/store/customers/me/favorites", {}, customer.headers),
      )

      expect(response.status).toEqual(400)
      expect(response.data.type).toEqual("invalid_data")
    })

    it("refuses the 101st favorite with favorites_limit", async () => {
      const customer = await signUp()
      const products = await createProducts(
        Array.from({ length: 101 }, (_, index) => `limit-${index}`),
      )
      const link = getContainer().resolve("link")
      await link.create(
        products.slice(0, 100).map((product, index) => ({
          [Modules.CUSTOMER]: { customer_id: customer.id },
          [Modules.PRODUCT]: { product_id: product.id },
          data: {
            favorited_at: new Date(
              Date.UTC(2026, 0, 1, 0, index),
            ).toISOString(),
          },
        })),
      )
      expect((await list(customer)).count).toEqual(100)

      const refused = await reject(add(customer, products[100].id))

      expect(refused.status).toEqual(400)
      expect(refused.data.type).toEqual("not_allowed")
      expect(refused.data.code).toEqual("favorites_limit")
      expect(refused.data.message).toEqual(LIMIT_MESSAGE)
      expect((await list(customer)).count).toEqual(100)

      // An existing favorite is still a no-op on a full list.
      expect((await add(customer, products[0].id)).status).toEqual(200)
      // Removing one makes room again.
      await api.delete(
        `/store/customers/me/favorites/${products[0].id}`,
        customer.headers,
      )
      expect((await add(customer, products[100].id)).data.count).toEqual(100)
    })

    it("counts only published favorites toward the limit", async () => {
      const customer = await signUp()
      const products = await createProducts(
        Array.from({ length: 103 }, (_, index) => `hidden-${index}`),
      )
      const link = getContainer().resolve("link")
      await link.create(
        products.slice(0, 100).map((product, index) => ({
          [Modules.CUSTOMER]: { customer_id: customer.id },
          [Modules.PRODUCT]: { product_id: product.id },
          data: {
            favorited_at: new Date(
              Date.UTC(2026, 0, 1, 0, index),
            ).toISOString(),
          },
        })),
      )
      // 100 links, 3 of them to products that are now hidden.
      const productModule = getContainer().resolve(Modules.PRODUCT)
      for (const product of products.slice(0, 3)) {
        await productModule.updateProducts(product.id, { status: "draft" })
      }
      expect((await list(customer)).count).toEqual(97)

      // Room for 3 more visible favorites, although 100 links are stored.
      const added = await add(customer, products[100].id)
      expect(added.status).toEqual(200)
      expect(added.data.count).toEqual(98)

      // Republishing a hidden product brings its favorite back.
      await productModule.updateProducts(products[0].id, {
        status: "published",
      })
      expect((await list(customer)).count).toEqual(99)

      // 100 visible favorites (101 stored links with 2 hidden): the next one is
      // refused.
      expect((await add(customer, products[101].id)).data.count).toEqual(100)
      const refused = await reject(add(customer, products[102].id))
      expect(refused.status).toEqual(400)
      expect(refused.data.code).toEqual("favorites_limit")
      expect((await list(customer)).count).toEqual(100)
    })

    it("never shows or removes another customer's favorites", async () => {
      const ana = await signUp()
      const beto = await signUp()
      const [a] = await createProducts(["iso-a"])
      await add(ana, a.id)

      expect(await list(beto)).toEqual({ favorites: [], count: 0 })

      await api.delete(`/store/customers/me/favorites/${a.id}`, beto.headers)

      expect((await list(ana)).count).toEqual(1)

      // Both can favorite the same product independently.
      await add(beto, a.id)
      await api.delete(`/store/customers/me/favorites/${a.id}`, beto.headers)
      expect((await list(ana)).count).toEqual(1)
      expect((await list(beto)).count).toEqual(0)
    })
  },
})
