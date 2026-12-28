import {
  moduleIntegrationTestRunner,
  TestDatabaseUtils,
} from "@medusajs/test-utils"
import SunatBillingModule, { SUNAT_BILLING_MODULE } from ".."
import type SunatBillingModuleService from "../service"

jest.setTimeout(120 * 1000)

const contact = {
  type: null,
  document_type: "dni" as const,
  document_number: "12345678",
  customer_name: "Ana Quispe",
  fiscal_address: null,
}

const factura = {
  type: "factura" as const,
  document_type: "ruc" as const,
  document_number: "20131312955",
  customer_name: "Migeanje SAC",
  fiscal_address: "Av. Arequipa 100",
}

// The module runner connects to its database but never creates it.
const DB_NAME = "medusa-sunat_billing-integration"

beforeAll(async () => {
  await TestDatabaseUtils.dbTestUtilFactory().create(DB_NAME)
})

moduleIntegrationTestRunner<SunatBillingModuleService>({
  moduleName: SUNAT_BILLING_MODULE,
  dbName: DB_NAME,
  resolve: "./src/modules/sunat-billing",
  moduleOptions: { facturas: true },
  testSuite: ({ service }) => {
    describe("receipt_request", () => {
      it("exposes its linkable key", () => {
        expect(Object.keys(SunatBillingModule.linkable)).toEqual([
          "receiptRequest",
        ])
      })

      it.each([
        ["a contact", contact],
        ["a CE boleta", { ...contact, type: "boleta" as const }],
        ["a factura", factura],
      ])("stores %s", async (_name, row) => {
        const created = await service.createReceiptRequests(row)
        expect(created).toMatchObject(row)
        expect(created.id).toMatch(/^rcptreq_/)
      })

      it.each([
        ["a RUC without a type", { ...contact, document_type: "ruc" }],
        ["a RUC boleta", { ...factura, type: "boleta", fiscal_address: null }],
        ["a DNI factura", { ...contact, type: "factura", fiscal_address: "x" }],
        ["an address without a type", { ...contact, fiscal_address: "x" }],
        ["a boleta with an address", { ...contact, fiscal_address: "x" }],
        ["a factura without address", { ...factura, fiscal_address: null }],
        ["a short DNI", { ...contact, document_number: "1234567" }],
        [
          "a lowercase CE",
          { ...contact, document_type: "ce", document_number: "ab1234567" },
        ],
        ["a RUC of prefix 30", { ...factura, document_number: "30131312955" }],
        ["a blank name", { ...contact, customer_name: "   " }],
        ["a long name", { ...contact, customer_name: "a".repeat(151) }],
        ["a blank address", { ...factura, fiscal_address: " " }],
        ["a long address", { ...factura, fiscal_address: "a".repeat(201) }],
      ])("the database refuses %s", async (_name, row) => {
        await expect(
          service.createReceiptRequests(row as typeof contact),
        ).rejects.toThrow()
        expect(await service.listReceiptRequests()).toEqual([])
      })

      it("updates in place through the checkout steps with facturas on", async () => {
        const created = await service.upsertReceiptRequest(null, {
          type: null,
          document_type: "ce",
          document_number: " ab1234567 ",
          customer_name: " Ana ",
        })
        const boleta = await service.upsertReceiptRequest(created.id, {
          type: "boleta",
        })
        expect(boleta).toMatchObject({
          id: created.id,
          type: "boleta",
          document_number: "AB1234567",
          customer_name: "Ana",
        })
        const invoiced = await service.upsertReceiptRequest(created.id, {
          type: "factura",
          document_number: factura.document_number,
          customer_name: factura.customer_name,
          fiscal_address: factura.fiscal_address,
        })
        expect(invoiced).toMatchObject({ id: created.id, ...factura })
        await expect(
          service.upsertReceiptRequest(created.id, { type: "boleta" }),
        ).rejects.toMatchObject({
          type: "not_allowed",
          code: "receipt_contact_required",
        })
        await expect(
          service.assertReceiptAllowsCompletion("factura"),
        ).resolves.toBeUndefined()
        expect(await service.listReceiptRequests()).toHaveLength(1)
      })

      it("refuses bad content as invalid_data and writes nothing", async () => {
        await expect(
          service.upsertReceiptRequest(null, {
            type: null,
            document_type: "dni",
            document_number: "123",
            customer_name: "Ana",
          }),
        ).rejects.toMatchObject({ type: "invalid_data" })
        expect(await service.listReceiptRequests()).toEqual([])
      })
    })
  },
})
