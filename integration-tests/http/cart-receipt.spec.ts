import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { quitRedisClient } from "../../src/lib/redis-client"
import { SUNAT_BILLING_MODULE } from "../../src/modules/sunat-billing"
import type SunatBillingModuleService from "../../src/modules/sunat-billing/service"
import {
  type Checkout,
  type CheckoutStore,
  checkoutDriver,
  setupCheckoutStore,
} from "../support/checkout"
import { type CulqiSimulator, startCulqiServer } from "../support/culqi-server"

jest.setTimeout(240 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here and restored after the file.
const CULQI_PORT = 47917
const ENV = {
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  STOREFRONT_SERVER_SECRET: "cart-receipt-test-secret",
  CULQI_SECRET_KEY: "sk_test_simulated",
  CULQI_API_URL: `http://127.0.0.1:${CULQI_PORT}`,
  CULQI_LIVE_ENABLED: "",
}
const previousEnv = Object.fromEntries(
  Object.keys(ENV).map((name) => [name, process.env[name]]),
)
Object.assign(process.env, ENV)

const CONTACT = {
  type: null,
  document_type: "dni",
  document_number: "45879632",
  customer_name: "Rosa Huamán",
}
const CONTACT_VIEW = { ...CONTACT, fiscal_address: null }
const BOLETA_VIEW = { ...CONTACT_VIEW, type: "boleta" }
const FACTURA = {
  type: "factura",
  document_number: "20131312955",
  customer_name: "Migeanje SAC",
  fiscal_address: "Av. Arequipa 100",
}
const REQUIRED = {
  code: "receipt_required",
  type: "not_allowed",
  message: "The cart has no receipt type",
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("Cart receipt (S10.2, S10.3, S10.6)", () => {
      let culqi: CulqiSimulator
      let store: CheckoutStore
      const shop = checkoutDriver(api, () => store)

      beforeAll(async () => {
        culqi = await startCulqiServer({ port: CULQI_PORT })
        store = await setupCheckoutStore(getContainer(), api)
      })

      beforeEach(() => culqi.reset())

      afterAll(async () => {
        await culqi.close()
        await quitRedisClient()
        for (const [name, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      })

      const billing = () =>
        getContainer().resolve<SunatBillingModuleService>(SUNAT_BILLING_MODULE)

      const url = (cartId: string) => `/store/carts/${cartId}/receipt`
      const post = (cartId: string, body: unknown) =>
        api.post(url(cartId), body, shop.options())
      const get = (cartId: string) => api.get(url(cartId), shop.options())

      /** A cart ready to pay that has no receipt yet. */
      const bare = () =>
        shop.start("buyer@example.com", undefined, { receipt: false })

      const pay = async (checkout: Checkout) => {
        await shop.sendClientData(checkout, { token_id: culqi.newToken() })
        return shop.complete(checkout)
      }

      describe("routes", () => {
        it("writes the contact, then the boleta, and reads both back", async () => {
          const { cartId } = await bare()
          const none = await get(cartId)
          expect(none.status).toBe(200)
          expect(none.data).toEqual({ receipt: null })

          const contact = await post(cartId, {
            ...CONTACT,
            customer_name: "  Rosa Huamán ",
          })
          expect(contact.status).toBe(200)
          expect(contact.data).toEqual({ receipt: CONTACT_VIEW })
          expect((await get(cartId)).data).toEqual({ receipt: CONTACT_VIEW })

          for (let i = 0; i < 2; i++) {
            const boleta = await post(cartId, { type: "boleta" })
            expect(boleta.status).toBe(200)
            expect(boleta.data).toEqual({ receipt: BOLETA_VIEW })
          }
          expect((await get(cartId)).data).toEqual({ receipt: BOLETA_VIEW })
          expect(await billing().listReceiptRequests()).toHaveLength(1)
        })

        it("changes the contact in place and drops the receipt type", async () => {
          const { cartId } = await bare()
          await post(cartId, CONTACT)
          await post(cartId, { type: "boleta" })
          const [before] = await billing().listReceiptRequests()

          const changed = await post(cartId, {
            ...CONTACT,
            document_type: "ce",
            document_number: " x1234567y ",
          })

          expect(changed.data).toEqual({
            receipt: {
              ...CONTACT_VIEW,
              document_type: "ce",
              document_number: "X1234567Y",
            },
          })
          const after = await billing().listReceiptRequests()
          expect(after.map((row) => row.id)).toEqual([before.id])
        })

        it("refuses a boleta without the contact", async () => {
          const { cartId } = await bare()
          const response = await post(cartId, { type: "boleta" })
          expect(response.status).toBe(400)
          expect(response.data).toMatchObject({
            type: "not_allowed",
            code: "receipt_contact_required",
          })
          expect(await billing().listReceiptRequests()).toEqual([])
        })

        it("refuses a factura while the flag is off", async () => {
          const { cartId } = await bare()
          await post(cartId, CONTACT)
          const response = await post(cartId, FACTURA)
          expect(response.status).toBe(400)
          expect(response.data).toMatchObject({
            type: "not_allowed",
            code: "factura_not_enabled",
          })
          expect((await get(cartId)).data).toEqual({ receipt: CONTACT_VIEW })
        })

        it.each([
          ["an empty body", {}],
          ["a missing type", { ...CONTACT, type: undefined }],
          ["an unknown type", { ...CONTACT, type: "ticket" }],
          ["an unknown key", { ...CONTACT, ruc: "20131312955" }],
          ["a boleta with a document", { ...CONTACT, type: "boleta" }],
          ["a RUC contact", { ...CONTACT, document_type: "ruc" }],
          ["a bad DNI", { ...CONTACT, document_number: "4587963" }],
          ["a number as document", { ...CONTACT, document_number: 45879632 }],
          ["a bad CE", { ...CONTACT, document_type: "ce" }],
          ["a blank name", { ...CONTACT, customer_name: "  " }],
          ["a long name", { ...CONTACT, customer_name: "Rosa".repeat(40) }],
          ["a factura without address", { ...FACTURA, fiscal_address: null }],
        ])("answers 400 invalid_data to %s, without echo", async (_n, body) => {
          const { cartId } = await bare()
          const response = await post(cartId, body)
          expect(response.status).toBe(400)
          expect(response.data.type).toBe("invalid_data")
          expect(JSON.stringify(response.data)).not.toMatch(
            /4587963|20131312955|Rosa|Arequipa/,
          )
          expect(await billing().listReceiptRequests()).toEqual([])
        })

        it("answers 404 for an unknown cart", async () => {
          for (const response of [
            await get("cart_unknown"),
            await post("cart_unknown", CONTACT),
          ]) {
            expect(response.status).toBe(404)
            expect(response.data.type).toBe("not_found")
          }
          expect(await billing().listReceiptRequests()).toEqual([])
        })

        it("hides the receipt of a completed cart and refuses changes", async () => {
          const checkout = await shop.start()
          expect((await pay(checkout)).data.type).toBe("order")

          const read = await get(checkout.cartId)
          expect(read.status).toBe(200)
          expect(read.data).toEqual({ receipt: null })
          const write = await post(checkout.cartId, CONTACT)
          expect(write.status).toBe(400)
          expect(write.data.type).toBe("not_allowed")
          const [row] = await billing().listReceiptRequests()
          expect(row.type).toBe("boleta")
        })
      })

      describe("consistency", () => {
        it("ends two concurrent first posts with one request", async () => {
          const { cartId } = await bare()
          const answers = await Promise.all([
            post(cartId, CONTACT),
            post(cartId, CONTACT),
          ])
          expect(answers.map((answer) => answer.status)).toEqual([200, 200])
          expect(await billing().listReceiptRequests()).toHaveLength(1)
          expect((await get(cartId)).data).toEqual({ receipt: CONTACT_VIEW })
        })

        it("waits for the lock that completion holds on the cart", async () => {
          const { cartId } = await bare()
          const locking = getContainer().resolve(Modules.LOCKING)
          await locking.acquire(cartId, { expire: 60 })
          let settled = false
          const pending = post(cartId, CONTACT).then((response) => {
            settled = true
            return response
          })
          await new Promise((done) => setTimeout(done, 1500))
          expect(settled).toBe(false)
          await locking.release(cartId)
          expect((await pending).status).toBe(200)
        })

        it("leaves no orphan request when the link fails", async () => {
          const { cartId } = await bare()
          const link = getContainer().resolve(ContainerRegistrationKeys.LINK)
          const create = jest
            .spyOn(link, "create")
            .mockRejectedValueOnce(new Error("link failed"))
          try {
            expect((await post(cartId, CONTACT)).status).toBe(500)
            expect(create).toHaveBeenCalledTimes(1)
          } finally {
            create.mockRestore()
          }
          expect(
            await billing().listReceiptRequests({}, { withDeleted: true }),
          ).toEqual([])
          expect((await post(cartId, CONTACT)).status).toBe(200)
        })

        it("restores the previous values when an update fails", async () => {
          const { cartId } = await bare()
          await post(cartId, CONTACT)
          const locking = getContainer().resolve(Modules.LOCKING)
          const release = jest
            .spyOn(locking, "release")
            .mockRejectedValueOnce(new Error("release failed"))
          try {
            expect((await post(cartId, { type: "boleta" })).status).toBe(500)
          } finally {
            release.mockRestore()
          }
          expect((await get(cartId)).data).toEqual({ receipt: CONTACT_VIEW })
        })
      })

      describe("completion", () => {
        it("charges nothing until there is a receipt, then charges once", async () => {
          const checkout = await bare()
          const without = await pay(checkout)
          expect(without.status).toBe(400)
          expect(without.data).toEqual(REQUIRED)

          await post(checkout.cartId, CONTACT)
          const contactOnly = await shop.complete(checkout)
          expect(contactOnly.status).toBe(400)
          expect(contactOnly.data).toEqual(REQUIRED)
          expect(culqi.chargePosts()).toBe(0)
          expect(culqi.refunds).toHaveLength(0)

          await post(checkout.cartId, { type: "boleta" })
          const placed = await shop.complete(checkout)
          expect(placed.status).toBe(200)
          expect(placed.data.type).toBe("order")
          expect(culqi.chargePosts()).toBe(1)

          const again = await shop.complete(checkout)
          expect(again.status).toBe(200)
          expect(again.data.order.id).toBe(placed.data.order.id)
          expect(culqi.chargePosts()).toBe(1)
        })

        // The charge went through but its answer was lost: the customer goes
        // back to the contact step, which clears the receipt type.
        it("recovers a lost charge after the contact is posted again", async () => {
          const checkout = await bare()
          await post(checkout.cartId, CONTACT)
          await post(checkout.cartId, { type: "boleta" })
          culqi.script("createCharge", "drop")
          culqi.script("listCharges", "approve", { status: 503 })
          expect((await pay(checkout)).status).toBe(400)
          expect(culqi.chargePosts()).toBe(1)

          await post(checkout.cartId, CONTACT)
          expect((await pay(checkout)).data).toEqual(REQUIRED)
          await post(checkout.cartId, { type: "boleta" })
          const placed = await shop.complete(checkout)

          expect(placed.data.type).toBe("order")
          expect(culqi.chargePosts()).toBe(1)
          expect(culqi.refunds).toHaveLength(0)
        })

        it("refuses a factura while the flag is off, without a charge", async () => {
          // Only a flag turned off after the step leaves this state behind.
          const checkout = await bare()
          const row = await billing().createReceiptRequests({
            ...FACTURA,
            type: "factura",
            document_type: "ruc",
          })
          await getContainer()
            .resolve(ContainerRegistrationKeys.LINK)
            .create({
              [Modules.CART]: { cart_id: checkout.cartId },
              [SUNAT_BILLING_MODULE]: { receipt_request_id: row.id },
            })

          const response = await pay(checkout)

          expect(response.status).toBe(400)
          expect(response.data).toMatchObject({
            type: "not_allowed",
            code: "factura_not_enabled",
          })
          expect(culqi.chargePosts()).toBe(0)
        })
      })
    })
  },
})
