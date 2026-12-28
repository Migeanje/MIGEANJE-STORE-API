import { MedusaError } from "@medusajs/framework/utils"
import {
  moduleIntegrationTestRunner,
  TestDatabaseUtils,
} from "@medusajs/test-utils"
import ProcurementModule, { PROCUREMENT_MODULE } from ".."
import type ProcurementModuleService from "../service"

jest.setTimeout(120 * 1000)

// The module runner connects to its database but never creates it.
const DB_NAME = "medusa-procurement-integration"

beforeAll(async () => {
  await TestDatabaseUtils.dbTestUtilFactory().create(DB_NAME)
})

const rejectsWithType = async (promise: Promise<unknown>, type: string) => {
  await expect(promise).rejects.toMatchObject({ type })
}

const RUC = "20131312955"
const terms = { lead_time_min_days: 15, lead_time_max_days: 20, priority: 0 }
const NOW = new Date("2026-12-01T15:00:00.000Z")

const AMOUNT = "{}"

// Valid rows for raw inserts; each constraint case breaks one of them.
const ROWS: Record<string, Record<string, unknown>> = {
  supplier: { id: "sup_1", name: "Uno", type: "local_importer" },
  supplier_offer: { id: "supoff_1", supplier_id: "sup_1", ...terms },
  supplier_purchase: {
    id: "suppur_1",
    supplier_id: "sup_1",
    comprobante_type: "factura",
    comprobante_reference: "F001-1234",
    issue_date: "2026-12-01",
    currency_code: "pen",
    goods_total: 100,
    freight_total: 10,
    duties_total: 0,
    importer_fee_total: 0,
    total: 110,
    recorded_by: "user_1",
  },
  procurement_item: {
    id: "procitem_1",
    line_item_id: "line_1",
    supplier_offer_id: "supoff_1",
    supplier_id: "sup_1",
    quantity: 1,
    lead_time_min_days: 15,
    lead_time_max_days: 20,
    expected_by: "2026-12-30",
  },
  restock_request: { id: "rstreq_1", email: "ana@example.com" },
}

const fx = {
  fx_rate: 3.75,
  fx_source: "sbs_venta",
  fx_captured_at: NOW,
}
const usd = { currency_code: "usd", ...fx }
const purchased = { status: "purchased", purchase_id: "suppur_1" }

/** `[constraint, what breaks it]`, per table. */
const BROKEN: Record<string, [string, Record<string, unknown>][]> = {
  supplier: [
    ["name_not_blank", { name: " " }],
    ["ruc_format", { ruc: "123" }],
    [
      "marketplace_without_ruc",
      { type: "international_marketplace", ruc: RUC },
    ],
    [
      "min_order_amount_positive",
      { min_order_amount: 0, min_order_currency_code: "pen" },
    ],
    [
      "min_order_currency_format",
      { min_order_amount: 1, min_order_currency_code: "PEN" },
    ],
    ["min_order_currency_with_amount", { min_order_amount: 1 }],
    ["max_wait_days_min", { max_wait_days: 0 }],
    ["policy_notes_not_blank", { policy_notes: " " }],
  ],
  supplier_offer: [
    ["reference_not_blank", { supplier_reference: " " }],
    ["unit_cost_positive", { unit_cost: 0, currency_code: "pen" }],
    ["currency_format", { unit_cost: 1, currency_code: "PEN" }],
    ["currency_with_cost", { unit_cost: 1 }],
    ["lead_time_min", { lead_time_min_days: 0 }],
    ["lead_time_order", { lead_time_max_days: 14 }],
    ["priority_min", { priority: -1 }],
  ],
  supplier_purchase: [
    [
      "reference_not_blank",
      { comprobante_type: "foreign_invoice", comprobante_reference: " " },
    ],
    ["reference_format", { comprobante_reference: "f001-1" }],
    ["issue_date_format", { issue_date: "1/12/2026" }],
    ["currency_format", { currency_code: "US", ...fx }],
    ["goods_total_range", { goods_total: -1, total: 9 }],
    ["freight_total_range", { freight_total: -1, total: 99 }],
    ["duties_total_range", { duties_total: -1, total: 109 }],
    ["importer_fee_total_range", { importer_fee_total: -1, total: 109 }],
    ["total_sum", { total: 111 }],
    ["fx_rate_positive", { ...usd, fx_rate: 0 }],
    ["fx_rate_for_foreign", { currency_code: "usd" }],
    ["fx_source_not_blank", { ...usd, fx_source: " " }],
    ["fx_source_with_rate", { ...usd, fx_source: null }],
    ["fx_captured_with_rate", { ...usd, fx_captured_at: null }],
    ["failure_reason_not_blank", { failed_at: NOW, failure_reason: " " }],
    ["failure_reason_with_failed", { failed_at: NOW }],
    [
      "credit_reference_not_blank",
      { supplier_credit_reference: " ", supplier_credit_amount: 1 },
    ],
    [
      "credit_amount_positive",
      { supplier_credit_reference: "NC-1", supplier_credit_amount: 0 },
    ],
    [
      "credit_amount_max",
      { supplier_credit_reference: "NC-1", supplier_credit_amount: 111 },
    ],
    ["credit_with_reference", { supplier_credit_amount: 1 }],
  ],
  procurement_item: [
    ["quantity_min", { quantity: 0 }],
    ["lead_time_min", { lead_time_min_days: 0 }],
    ["lead_time_order", { lead_time_max_days: 14 }],
    ["expected_by_format", { expected_by: "soon" }],
    [
      "expected_cost_positive",
      { expected_unit_cost: 0, expected_cost_currency_code: "pen" },
    ],
    ["expected_cost_with_currency", { expected_unit_cost: 1 }],
    ["purchase_price_positive", { ...purchased, purchase_unit_price: 0 }],
    [
      "landed_cost_positive",
      { landed_unit_cost: 0, landed_cost_currency_code: "pen" },
    ],
    [
      "landed_cost_in_soles",
      { landed_unit_cost: 1, landed_cost_currency_code: "usd" },
    ],
    ["landed_cost_with_currency", { landed_unit_cost: 1 }],
    ["tracking_not_blank", { tracking_reference: " " }],
    ["cancel_reason_with_date", { canceled_at: NOW }],
    ["pending_state", { received_at: NOW }],
    ["purchased_state", { status: "purchased" }],
    ["in_transit_state", { ...purchased, status: "in_transit" }],
    ["received_state", { ...purchased, status: "received" }],
    ["canceled_state", { status: "canceled" }],
  ],
  restock_request: [
    ["email_normalized", { email: "Ana@example.com" }],
    ["email_length", { email: `${"a".repeat(250)}@b.pe` }],
  ],
}

moduleIntegrationTestRunner<ProcurementModuleService>({
  moduleName: PROCUREMENT_MODULE,
  dbName: DB_NAME,
  resolve: "./src/modules/procurement",
  moduleOptions: { marketplaceSuppliers: false },
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = <T = Record<string, unknown>>(
      query: string,
      params: unknown[] = [],
    ) => MikroOrmWrapper.forkManager().execute(query, params) as Promise<T[]>

    const insert = (table: string, over: Record<string, unknown> = {}) => {
      const row: Record<string, unknown> = { ...ROWS[table], ...over }
      for (const column of Object.keys(row)) {
        const raw = `raw_${column}`
        if (/(_cost|_price|_total|_amount|^total|^fx_rate)$/.test(column)) {
          row[raw] = row[column] === null ? null : AMOUNT
        }
      }
      const columns = Object.keys(row)
      return sql(
        `insert into ${table} (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})`,
        Object.values(row),
      )
    }

    const seedRows = async () => {
      await insert("supplier")
      await insert("supplier_offer")
      await insert("supplier_purchase")
    }

    const newSupplier = (name = "Importador", over = {}) =>
      service.createSupplier({ name, type: "local_importer", ...over })

    const newOffer = async (over = {}, supplierId?: string) =>
      service.createOffer({
        supplier_id: supplierId ?? (await newSupplier()).id,
        ...terms,
        ...over,
      })

    const line = (n: number, offerId: string, quantity = 1) => ({
      line_item_id: `ordli_${n}`,
      supplier_offer_id: offerId,
      quantity,
      expected_by: "2026-12-30",
    })

    /** Moves an item to a later status, as S3b's purchases will. */
    const moveTo = async (id: string, status: string) => {
      const [{ supplier_id }] = await sql<{ supplier_id: string }>(
        "select supplier_id from procurement_item where id = ?",
        [id],
      )
      await insert("supplier_purchase", {
        id: `suppur_${id}`,
        supplier_id,
        comprobante_reference: `F001-${Math.floor(Math.random() * 1e8)}`,
      })
      await sql(
        `update procurement_item set status = ?, purchase_id = ?,
           dispatched_at = case when ? = 'in_transit' then now() end,
           received_at = case when ? = 'received' then now() end
         where id = ?`,
        [status, `suppur_${id}`, status, status, id],
      )
    }

    describe("schema", () => {
      it("exposes its linkable keys", () => {
        expect(Object.keys(ProcurementModule.linkable).sort()).toEqual([
          "procurementItem",
          "restockRequest",
          "supplier",
          "supplierOffer",
          "supplierPurchase",
        ])
      })

      for (const [table, cases] of Object.entries(BROKEN)) {
        it(`enforces the checks of ${table}`, async () => {
          if (table !== "supplier") await insert("supplier")
          if (table === "procurement_item") {
            await insert("supplier_offer")
            await insert("supplier_purchase")
          }
          for (const [constraint, over] of cases) {
            await expect(
              insert(table, { id: "broken", ...over }),
            ).rejects.toThrow(`${table}_${constraint}`)
          }
          await insert(table)
        })
      }

      it("keeps names, comprobantes and order lines unique", async () => {
        await seedRows()
        await insert("procurement_item")
        for (const table of [
          "supplier",
          "supplier_purchase",
          "procurement_item",
        ]) {
          await expect(insert(table, { id: "other" })).rejects.toThrow(
            `IDX_${table}_`,
          )
        }
      })
    })

    describe("suppliers and offers", () => {
      it("stores a supplier and returns money as a number", async () => {
        const supplier = await newSupplier(" Importador ", {
          ruc: RUC,
          min_order_amount: 100.5,
          min_order_currency_code: "pen",
          max_wait_days: 2,
        })
        expect(supplier.id).toMatch(/^sup_/)
        expect(supplier).toMatchObject({
          name: "Importador",
          ruc: RUC,
          min_order_amount: 100.5,
          max_wait_days: 2,
          active: true,
        })
      })

      it("refuses a broken rule and a taken name", async () => {
        await rejectsWithType(
          newSupplier("Uno", { ruc: "20131312954" }),
          MedusaError.Types.INVALID_DATA,
        )
        await newSupplier("Uno")
        await expect(newSupplier("Uno")).rejects.toThrow()
        expect(await service.listSuppliers()).toHaveLength(1)
      })

      it("validates the whole supplier on update", async () => {
        const { id } = await newSupplier("Uno", { ruc: RUC })
        await rejectsWithType(
          service.updateSupplier(id, { type: "international_marketplace" }),
          MedusaError.Types.INVALID_DATA,
        )
        const updated = await service.updateSupplier(id, { active: false })
        expect(updated).toMatchObject({ ruc: RUC, active: false })
        await rejectsWithType(
          service.updateSupplier("sup_none", { active: true }),
          MedusaError.Types.NOT_FOUND,
        )
      })

      it("creates and updates offers under the rules", async () => {
        const supplier = await newSupplier()
        const offer = await newOffer(
          { unit_cost: 12.34, currency_code: "usd" },
          supplier.id,
        )
        expect(offer.id).toMatch(/^supoff_/)
        expect(offer).toMatchObject({
          ...terms,
          supplier_id: supplier.id,
          unit_cost: 12.34,
          currency_code: "usd",
          active: true,
        })
        await rejectsWithType(
          service.updateOffer(offer.id, { lead_time_max_days: 1 }),
          MedusaError.Types.INVALID_DATA,
        )
        expect(
          await service.updateOffer(offer.id, { priority: 3 }),
        ).toMatchObject({ priority: 3, unit_cost: 12.34 })

        await service.updateSupplier(supplier.id, { active: false })
        await rejectsWithType(
          newOffer({}, supplier.id),
          MedusaError.Types.INVALID_DATA,
        )
        await rejectsWithType(
          newOffer({}, "sup_none"),
          MedusaError.Types.NOT_FOUND,
        )
      })

      it("blocks the generated writes that skip the rules", async () => {
        for (const method of [
          "createSuppliers",
          "updateSuppliers",
          "createSupplierOffers",
          "updateSupplierOffers",
        ] as const) {
          await rejectsWithType(
            (service[method] as (data: object) => Promise<unknown>)({}),
            MedusaError.Types.NOT_ALLOWED,
          )
        }
      })
    })

    describe("eligibleOffer", () => {
      const pick = async () => {
        const offers = await service.listSupplierOffers(
          {},
          { relations: ["supplier"] },
        )
        return (await service.eligibleOffer(offers))?.id ?? null
      }

      it("orders by priority, lead time, age and regime", async () => {
        const local = await newSupplier("Local")
        const market = await newSupplier("Market", {
          type: "international_marketplace",
        })
        const older = await newOffer({ priority: 1 }, local.id)
        const newer = await newOffer({ priority: 1 }, local.id)
        await sql(
          "update supplier_offer set created_at = created_at - interval '1 day' where id = ?",
          [older.id],
        )
        expect(await pick()).toBe(older.id)
        const faster = await newOffer(
          { priority: 1, lead_time_max_days: 18 },
          local.id,
        )
        expect(await pick()).toBe(faster.id)
        // The flag is off: a better marketplace offer is ignored.
        await newOffer({ priority: 0 }, market.id)
        expect(await pick()).toBe(faster.id)
        const first = await newOffer({ priority: 0 }, local.id)
        expect(await pick()).toBe(first.id)
        await service.updateOffer(first.id, { active: false })
        expect(await pick()).toBe(faster.id)
        await service.updateSupplier(local.id, { active: false })
        expect(await pick()).toBeNull()
        expect(newer.id).toBeDefined()
      })
    })

    describe("createItems", () => {
      it("copies the offer's promise", async () => {
        const offer = await newOffer({ unit_cost: 12.34, currency_code: "usd" })
        const { items, created_ids } = await service.createItems([
          line(1, offer.id, 2),
        ])
        expect(created_ids).toEqual([items[0].id])
        expect(items[0].id).toMatch(/^procitem_/)
        expect(items[0]).toMatchObject({
          status: "pending",
          line_item_id: "ordli_1",
          supplier_offer_id: offer.id,
          supplier_id: offer.supplier_id,
          purchase_id: null,
          quantity: 2,
          lead_time_min_days: 15,
          lead_time_max_days: 20,
          expected_by: "2026-12-30",
          expected_unit_cost: 12.34,
          expected_cost_currency_code: "usd",
        })
      })

      it("returns existing items unchanged", async () => {
        const offer = await newOffer()
        const first = await service.createItems([line(1, offer.id)])
        await service.updateOffer(offer.id, { lead_time_max_days: 30 })
        const again = await service.createItems([
          line(2, offer.id),
          line(1, "supoff_gone", 5),
          line(2, offer.id, 9),
        ])
        expect(again.items.map((item) => item.line_item_id)).toEqual([
          "ordli_2",
          "ordli_1",
        ])
        expect(again.items[1]).toEqual(first.items[0])
        expect(again.items[0].quantity).toBe(1)
        expect(again.created_ids).toEqual([again.items[0].id])
      })

      it("creates one item per line when deliveries run at once", async () => {
        const offer = await newOffer()
        const lines = [line(1, offer.id), line(2, offer.id)]
        const results = await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            service.createItems(i % 2 ? [...lines].reverse() : lines),
          ),
        )
        expect(results.flatMap((r) => r.created_ids)).toHaveLength(2)
        const ids = results.map((r) => r.items.map((item) => item.id).sort())
        for (const set of ids) expect(set).toEqual(ids[0])
        expect(await service.listProcurementItems()).toHaveLength(2)
      })

      it("creates all lines or none", async () => {
        const offer = await newOffer()
        await rejectsWithType(
          service.createItems([line(1, offer.id), line(2, "supoff_none")]),
          MedusaError.Types.NOT_FOUND,
        )
        await rejectsWithType(
          service.createItems([line(1, offer.id), line(2, offer.id, 0)]),
          MedusaError.Types.INVALID_DATA,
        )
        expect(await service.listProcurementItems()).toHaveLength(0)
        expect(await service.createItems([])).toEqual({
          items: [],
          created_ids: [],
        })
      })
    })

    describe("cancelItems", () => {
      it("cancels what is not received, once", async () => {
        const offer = await newOffer()
        const { items } = await service.createItems(
          [1, 2, 3, 4].map((n) => line(n, offer.id)),
        )
        const [pending, bought, shipped, received] = items.map((i) => i.id)
        await moveTo(bought, "purchased")
        await moveTo(shipped, "in_transit")
        await moveTo(received, "received")
        const ids = [pending, bought, shipped, received]

        expect((await service.cancelItems(ids, NOW)).sort()).toEqual(
          [pending, bought, shipped].sort(),
        )
        expect(
          await service.cancelItems(ids, new Date("2027-01-01T00:00:00Z")),
        ).toEqual([])
        expect(await service.cancelItems([], NOW)).toEqual([])

        const after = new Map(
          (await service.listItems(ids)).map((item) => [item.id, item]),
        )
        for (const id of [pending, bought, shipped]) {
          expect(after.get(id)).toMatchObject({
            status: "canceled",
            canceled_at: NOW,
            cancel_reason: "order_canceled",
          })
        }
        expect(after.get(received)).toMatchObject({
          status: "received",
          canceled_at: null,
          cancel_reason: null,
        })
      })
    })

    describe("reads", () => {
      it("sums the open quantity per offer", async () => {
        const offer = await newOffer()
        const other = await newOffer({}, offer.supplier_id)
        const { items } = await service.createItems([
          line(1, offer.id, 2),
          line(2, offer.id, 3),
          line(3, offer.id, 5),
          line(4, offer.id, 7),
        ])
        await moveTo(items[1].id, "purchased")
        await moveTo(items[2].id, "received")
        await service.cancelItems([items[3].id], NOW)
        expect(await service.openQuantityByOffer([offer.id, other.id])).toEqual(
          { [offer.id]: 5, [other.id]: 0 },
        )
        expect(await service.openQuantityByOffer([])).toEqual({})
      })

      it("lists the items asked for", async () => {
        const offer = await newOffer()
        const { items } = await service.createItems([
          line(1, offer.id),
          line(2, offer.id),
        ])
        expect(await service.listItems([items[1].id, "procitem_none"])).toEqual(
          [items[1]],
        )
        expect(await service.listItems([])).toEqual([])
      })
    })
  },
})

moduleIntegrationTestRunner<ProcurementModuleService>({
  moduleName: PROCUREMENT_MODULE,
  dbName: DB_NAME,
  resolve: "./src/modules/procurement",
  moduleOptions: { marketplaceSuppliers: true },
  testSuite: ({ service }) => {
    describe("under a regime that allows marketplaces", () => {
      it("takes a marketplace offer", async () => {
        const market = await service.createSupplier({
          name: "Market",
          type: "international_marketplace",
        })
        const offer = await service.createOffer({
          supplier_id: market.id,
          ...terms,
        })
        const offers = await service.listSupplierOffers(
          {},
          { relations: ["supplier"] },
        )
        expect((await service.eligibleOffer(offers))?.id).toBe(offer.id)
      })
    })
  },
})
