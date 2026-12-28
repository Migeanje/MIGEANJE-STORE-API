import type { Context } from "@medusajs/framework/types"
import { MedusaError, MedusaService } from "@medusajs/framework/utils"
import { ProcurementRuleError } from "./domain/errors"
import {
  assertProcurementLine,
  CANCELABLE_STATUSES,
  type CancelReason,
  type ItemStatus,
  type ProcurementLine,
} from "./domain/item"
import {
  eligibleOffer,
  type OfferCandidate,
  type RegimeFlags,
} from "./domain/offer"
import {
  type OfferTerms,
  type SupplierInput,
  type ValidOfferTerms,
  type ValidSupplier,
  validateOffer,
  validateSupplier,
} from "./domain/supplier"
import ProcurementItem from "./models/procurement-item"
import RestockRequest from "./models/restock-request"
import Supplier from "./models/supplier"
import SupplierOffer from "./models/supplier-offer"
import SupplierPurchase from "./models/supplier-purchase"

export type ProcurementOptions = Partial<RegimeFlags>

export type SupplierRow = ValidSupplier & { id: string; created_at: Date }

export type CreateOfferInput = OfferTerms & { supplier_id: string }

/** An offer's supplier, like its variant, is part of what it is. */
export type UpdateOfferInput = Partial<OfferTerms>

export type OfferRow = ValidOfferTerms & {
  id: string
  supplier_id: string
  created_at: Date
}

export type ProcurementItemRow = {
  id: string
  status: ItemStatus
  line_item_id: string
  supplier_offer_id: string
  supplier_id: string
  purchase_id: string | null
  quantity: number
  lead_time_min_days: number
  lead_time_max_days: number
  expected_by: string
  expected_unit_cost: number | null
  expected_cost_currency_code: string | null
  purchase_unit_price: number | null
  purchase_currency_code: string | null
  landed_unit_cost: number | null
  landed_cost_currency_code: string | null
  dispatched_at: Date | null
  tracking_reference: string | null
  received_at: Date | null
  canceled_at: Date | null
  cancel_reason: CancelReason | null
  max_wait_notified_at: Date | null
  overdue_notified_at: Date | null
  created_at: Date
}

type StoredRow = Record<string, unknown> & { id: string }

/** The module's own writes: the generated service methods are blocked. */
type InternalService = {
  list(filters: object, config: object, context: Context): Promise<StoredRow[]>
  create(data: object, context: Context): Promise<StoredRow | StoredRow[]>
  update(data: object, context: Context): Promise<StoredRow>
}

/** What `MedusaService` provides and its types leave out. */
type Repository = {
  serialize<T>(data: unknown): Promise<T>
  getFreshManager(): Context["manager"]
  transaction<T>(task: (manager: Context["manager"]) => Promise<T>): Promise<T>
}

type SqlManager = {
  execute<T>(query: string, params: unknown[]): Promise<T[]>
}

const sql = (context: Context): SqlManager =>
  (context.transactionManager ?? context.manager) as unknown as SqlManager

const placeholders = (values: readonly unknown[]) =>
  values.map(() => "?").join(", ")

const transactional = (manager: Context["manager"]) => ({
  manager,
  transactionManager: manager,
})

/** Turns a broken domain rule into the framework's `invalid_data`. */
function checked<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof ProcurementRuleError) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, error.message)
    }
    throw error
  }
}

const notFound = (what: string, id: string) =>
  new MedusaError(MedusaError.Types.NOT_FOUND, `${what} ${id} was not found`)

const money = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value)

class ProcurementModuleService extends MedusaService({
  Supplier,
  SupplierOffer,
  SupplierPurchase,
  ProcurementItem,
  RestockRequest,
}) {
  declare protected readonly baseRepository_: Repository
  protected readonly flags_: RegimeFlags
  protected readonly suppliers_: InternalService
  protected readonly offers_: InternalService
  protected readonly items_: InternalService

  // Medusa passes the module options as the second argument.
  constructor(...args: [container: object, options?: ProcurementOptions]) {
    super(...args)
    const container = args[0] as {
      supplierService: InternalService
      supplierOfferService: InternalService
      procurementItemService: InternalService
    }
    this.suppliers_ = container.supplierService
    this.offers_ = container.supplierOfferService
    this.items_ = container.procurementItemService
    this.flags_ = {
      marketplaceSuppliers: args[1]?.marketplaceSuppliers === true,
    }
  }

  /*
   * The managers `@InjectManager` and `@InjectTransactionManager` would
   * inject, taken from the repository: Biome cannot parse the parameter
   * decorators they need.
   */
  protected reader_() {
    return { manager: this.baseRepository_.getFreshManager() }
  }

  protected transaction_<T>(
    run: (context: ReturnType<typeof transactional>) => Promise<T>,
  ): Promise<T> {
    return this.baseRepository_.transaction((manager) =>
      run(transactional(manager)),
    )
  }

  /** The row as plain data, with money as numbers. */
  protected async row_<T>(
    internal: InternalService,
    what: string,
    id: string,
  ): Promise<T> {
    const [row] = await internal.list({ id }, {}, this.reader_())
    if (!row) throw notFound(what, id)
    const plain = await this.baseRepository_.serialize<StoredRow>(row)
    const {
      raw_min_order_amount,
      raw_unit_cost,
      updated_at,
      deleted_at,
      ...fields
    } = plain
    for (const key of ["min_order_amount", "unit_cost"]) {
      if (key in fields) fields[key] = money(fields[key])
    }
    return fields as T
  }

  async createSupplier(input: SupplierInput): Promise<SupplierRow> {
    const valid = checked(() => validateSupplier(input))
    const created = (await this.suppliers_.create(valid, {})) as StoredRow
    return this.row_(this.suppliers_, "Supplier", created.id)
  }

  /** Applies the changes and validates the whole supplier again. */
  async updateSupplier(
    id: string,
    changes: Partial<SupplierInput>,
  ): Promise<SupplierRow> {
    const current = await this.row_<SupplierRow>(
      this.suppliers_,
      "Supplier",
      id,
    )
    const valid = checked(() => validateSupplier({ ...current, ...changes }))
    await this.suppliers_.update({ id, ...valid }, {})
    return this.row_(this.suppliers_, "Supplier", id)
  }

  /** An inactive supplier gets no new offers. */
  async createOffer(input: CreateOfferInput): Promise<OfferRow> {
    const valid = checked(() => validateOffer(input))
    const supplier = await this.row_<SupplierRow>(
      this.suppliers_,
      "Supplier",
      input.supplier_id,
    )
    if (!supplier.active) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "An inactive supplier gets no new offers",
      )
    }
    const created = (await this.offers_.create(
      { ...valid, supplier_id: supplier.id },
      {},
    )) as StoredRow
    return this.row_(this.offers_, "Supplier offer", created.id)
  }

  async updateOffer(id: string, changes: UpdateOfferInput): Promise<OfferRow> {
    const current = await this.row_<OfferRow>(
      this.offers_,
      "Supplier offer",
      id,
    )
    const valid = checked(() => validateOffer({ ...current, ...changes }))
    await this.offers_.update({ id, ...valid }, {})
    return this.row_(this.offers_, "Supplier offer", id)
  }

  /** The offer that feeds availability, under this regime. Pure. */
  async eligibleOffer<T extends OfferCandidate>(
    offers: readonly T[],
  ): Promise<T | null> {
    return eligibleOffer(offers, this.flags_)
  }

  /** Quantity of items neither received nor canceled, per offer. */
  async openQuantityByOffer(
    offerIds: string[],
  ): Promise<Record<string, number>> {
    const open: Record<string, number> = Object.fromEntries(
      offerIds.map((id) => [id, 0]),
    )
    if (!offerIds.length) return open
    const rows = await sql(this.reader_()).execute<{
      supplier_offer_id: string
      quantity: string
    }>(
      `select supplier_offer_id, sum(quantity) as quantity from procurement_item
       where supplier_offer_id in (${placeholders(offerIds)})
         and status in (${placeholders(CANCELABLE_STATUSES)})
         and deleted_at is null
       group by supplier_offer_id`,
      [...offerIds, ...CANCELABLE_STATUSES],
    )
    for (const row of rows) open[row.supplier_offer_id] = Number(row.quantity)
    return open
  }

  /**
   * One item per order line, with its offer's promise copied. A line that has
   * its item keeps it unchanged, so a repeated event creates nothing new. All
   * new lines are stored, or none.
   */
  async createItems(
    lines: ProcurementLine[],
  ): Promise<{ items: ProcurementItemRow[]; created_ids: string[] }> {
    const byLine = new Map<string, ProcurementLine>()
    for (const line of lines) {
      checked(() => assertProcurementLine(line))
      if (!byLine.has(line.line_item_id)) byLine.set(line.line_item_id, line)
    }
    const lineIds = [...byLine.keys()]
    if (!lineIds.length) return { items: [], created_ids: [] }

    const createdIds = await this.transaction_(async (context) => {
      // Concurrent deliveries of the event queue here. Locked in one order,
      // so two of them cannot deadlock.
      for (const lineId of [...lineIds].sort()) {
        await sql(context).execute(
          "select pg_advisory_xact_lock(hashtextextended(?, 0))",
          [`procurement_item:${lineId}`],
        )
      }
      const existing = await this.items_.list(
        { line_item_id: lineIds },
        { take: null },
        context,
      )
      const known = new Set(existing.map((item) => item.line_item_id))
      const fresh = [...byLine.values()].filter(
        (line) => !known.has(line.line_item_id),
      )
      if (!fresh.length) return []

      const offers = await this.offers_.list(
        { id: fresh.map((line) => line.supplier_offer_id) },
        { take: null },
        context,
      )
      const offersById = new Map(offers.map((offer) => [offer.id, offer]))
      const data = fresh.map((line) => {
        const offer = offersById.get(line.supplier_offer_id)
        if (!offer) throw notFound("Supplier offer", line.supplier_offer_id)
        return {
          line_item_id: line.line_item_id,
          supplier_offer_id: offer.id,
          supplier_id: offer.supplier_id,
          quantity: line.quantity,
          expected_by: line.expected_by,
          lead_time_min_days: offer.lead_time_min_days,
          lead_time_max_days: offer.lead_time_max_days,
          expected_unit_cost: money(offer.unit_cost),
          expected_cost_currency_code: offer.currency_code,
        }
      })
      const created = (await this.items_.create(data, context)) as StoredRow[]
      return created.map((item) => item.id)
    })

    const stored = await this.readItems_({ line_item_id: lineIds })
    const itemsByLine = new Map(stored.map((item) => [item.line_item_id, item]))
    return {
      items: lineIds.map((id) => itemsByLine.get(id) as ProcurementItemRow),
      created_ids: createdIds,
    }
  }

  /**
   * Cancels the items not received, because their order was canceled.
   * Returns the ids this call canceled; a repeated call cancels nothing.
   */
  async cancelItems(itemIds: string[], at: Date): Promise<string[]> {
    if (!itemIds.length) return []
    const reason: CancelReason = "order_canceled"
    return this.transaction_(async (context) => {
      const rows = await sql(context).execute<{ id: string }>(
        `update procurement_item
         set status = 'canceled', canceled_at = ?, cancel_reason = ?, updated_at = now()
         where id in (${placeholders(itemIds)})
           and status in (${placeholders(CANCELABLE_STATUSES)})
           and deleted_at is null
         returning id`,
        [at, reason, ...itemIds, ...CANCELABLE_STATUSES],
      )
      return rows.map((row) => row.id)
    })
  }

  /** The items with these ids, oldest first; unknown ids are left out. */
  async listItems(ids: string[]): Promise<ProcurementItemRow[]> {
    return ids.length ? this.readItems_({ id: ids }) : []
  }

  protected async readItems_(filters: object): Promise<ProcurementItemRow[]> {
    const rows = await this.items_.list(
      filters,
      { take: null, order: { created_at: "ASC", id: "ASC" } },
      this.reader_(),
    )
    const plain = await this.baseRepository_.serialize<StoredRow[]>(rows)
    return plain.map((row) => {
      const {
        raw_expected_unit_cost,
        raw_purchase_unit_price,
        raw_landed_unit_cost,
        updated_at,
        deleted_at,
        ...item
      } = row
      return {
        ...item,
        expected_unit_cost: money(item.expected_unit_cost),
        purchase_unit_price: money(item.purchase_unit_price),
        landed_unit_cost: money(item.landed_unit_cost),
      } as ProcurementItemRow
    })
  }
}

// The generated writes would skip the supplier and offer rules (RUC check
// digit, inactive supplier).
for (const method of [
  "createSuppliers",
  "updateSuppliers",
  "createSupplierOffers",
  "updateSupplierOffers",
]) {
  Object.defineProperty(ProcurementModuleService.prototype, method, {
    value: async () => {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `${method} is blocked: use the supplier and offer operations`,
      )
    },
  })
}

export default ProcurementModuleService
