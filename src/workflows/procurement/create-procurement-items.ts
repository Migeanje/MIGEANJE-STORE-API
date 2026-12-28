import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import {
  acquireLockStep,
  createRemoteLinkStep,
  emitEventStep,
  releaseLockStep,
} from "@medusajs/medusa/core-flows"
import { graphRows } from "../../lib/graph-rows"
import { limaDate } from "../../lib/lima-date"
import { formatOrderNumber } from "../../lib/order-number"
import { PROCUREMENT_MODULE } from "../../modules/procurement"
import { CANCELABLE_STATUSES } from "../../modules/procurement/domain/item"
import { shareShortfall } from "../../modules/procurement/domain/shortfall"
import type ProcurementModuleService from "../../modules/procurement/service"
import { UBIGEO_SHIPPING_MODULE } from "../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"
import { readEligibleOffers } from "../catalog/read-eligible-offers"
import {
  type OpenItem,
  openUnits,
  shortfallUnits,
  type VariantInventoryItem,
} from "./shortfall-units"

type OrderRow = {
  id: string
  status: string
  display_id: number
  created_at: string | Date
  sales_channel_id?: string | null
  items?: Array<{ id: string; variant_id?: string | null; quantity: unknown }>
  procurement_items?: ({ id: string } | null)[] | null
}

type VariantRow = {
  id: string
  manage_inventory: boolean
  inventory_items?: VariantInventoryItem[] | null
  supplier_offers?: ({ id: string } | null)[] | null
}

type ReservationRow = {
  inventory_item_id: string
  location_id: string
  line_item_id?: string | null
  quantity: unknown
}

/** Units of the variant each order line still holds reserved. */
const reservedUnitsByLine = (
  inventoryItems: readonly VariantInventoryItem[],
  reservations: readonly ReservationRow[],
) => {
  const byLine = new Map<string, number>()
  for (const { inventory_item_id, required_quantity } of inventoryItems) {
    const own = new Map<string, number>()
    for (const row of reservations) {
      if (row.inventory_item_id !== inventory_item_id) continue
      if (!row.line_item_id) continue
      const units = Number(row.quantity) / required_quantity
      own.set(row.line_item_id, (own.get(row.line_item_id) ?? 0) + units)
    }
    for (const [line, units] of own) {
      byLine.set(line, Math.max(byLine.get(line) ?? 0, Math.ceil(units)))
    }
  }
  return byLine
}

/** The shortfall of each variant with managed inventory, in variant units. */
const readShortfalls = async (
  container: MedusaContainer,
  variantIds: string[],
  salesChannelId: string,
): Promise<Record<string, number>> => {
  const locations = await graphRows<{ stock_location_id: string }>(
    container,
    "sales_channel_locations",
    ["stock_location_id"],
    { sales_channel_id: salesChannelId },
  )
  const locationIds = new Set(locations.map((row) => row.stock_location_id))
  const variants = await graphRows<VariantRow>(
    container,
    "variant",
    [
      "id",
      "manage_inventory",
      "inventory_items.inventory_item_id",
      "inventory_items.required_quantity",
      "inventory_items.inventory.location_levels.*",
      "supplier_offers.id",
    ],
    { id: variantIds },
  )
  const offerIdsOf = (variant: VariantRow) =>
    (variant.supplier_offers ?? []).flatMap((offer) =>
      offer ? [offer.id] : [],
    )
  const reservations = (
    await graphRows<ReservationRow>(
      container,
      "reservation",
      ["inventory_item_id", "location_id", "line_item_id", "quantity"],
      {
        inventory_item_id: variants.flatMap((variant) =>
          (variant.inventory_items ?? []).flatMap(
            (item) => item.inventory_item_id ?? [],
          ),
        ),
      },
    )
  ).filter((row) => locationIds.has(row.location_id))
  // By offer, inactive ones too, and by waiting line, so the item of an offer
  // removed since is not bought twice.
  const open = (await container
    .resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
    .listProcurementItems(
      {
        status: [...CANCELABLE_STATUSES],
        $or: [
          { supplier_offer_id: variants.flatMap(offerIdsOf) },
          {
            line_item_id: reservations.flatMap((row) => row.line_item_id ?? []),
          },
        ],
      },
      { take: null },
    )) as unknown as (OpenItem & { supplier_offer_id: string })[]

  return Object.fromEntries(
    variants
      .filter((variant) => variant.manage_inventory)
      .map((variant) => {
        const inventoryItems = variant.inventory_items ?? []
        const offerIds = new Set(offerIdsOf(variant))
        const byLine = reservedUnitsByLine(inventoryItems, reservations)
        const own = open.filter(
          (item) =>
            offerIds.has(item.supplier_offer_id) ||
            byLine.has(item.line_item_id),
        )
        return [
          variant.id,
          shortfallUnits(inventoryItems, locationIds, openUnits(own, byLine)),
        ]
      }),
  )
}

/**
 * The date the offer promises: the order's Lima date plus the maximum lead
 * time in business days. A year without holidays gives an earlier date; the
 * item is stored anyway and the year is reported.
 */
const expectedDates = async (
  container: MedusaContainer,
  orderDate: string,
  days: number[],
) => {
  const ubigeo = container.resolve<UbigeoShippingModuleService>(
    UBIGEO_SHIPPING_MODULE,
  )
  const dates = new Map<number, string>()
  for (const count of new Set(days)) {
    dates.set(count, await ubigeo.addBusinessDays(orderDate, count))
  }
  const years = new Set(
    [...dates.values()].flatMap((date) => [
      orderDate.slice(0, 4),
      date.slice(0, 4),
    ]),
  )
  const missingYears: string[] = []
  for (const year of [...years].sort()) {
    const holidays = await ubigeo.listHolidays(
      { date: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } },
      { select: ["id"], take: 1 },
    )
    if (!holidays.length) missingYears.push(year)
  }
  return { dates, missingYears }
}

export type CreateProcurementItemsResult = {
  order_number: string | null
  /** Short lines left without an item: no offer is eligible. */
  unserved_lines: number
  missing_holiday_years: string[]
}

type StepOutput = CreateProcurementItemsResult & {
  order_id: string
  /** Items of the order that still lack their link to it. */
  unlinked_ids: string[]
}

export const createOrderItemsStep = createStep(
  "create-order-items",
  // No compensation: a stored item is healed by the next delivery.
  async (input: { order_id: string }, { container }) => {
    const output: StepOutput = {
      order_id: input.order_id,
      order_number: null,
      unserved_lines: 0,
      missing_holiday_years: [],
      unlinked_ids: [],
    }
    const [order] = await graphRows<OrderRow>(
      container,
      "order",
      [
        "id",
        "status",
        "display_id",
        "created_at",
        "sales_channel_id",
        "items.id",
        "items.variant_id",
        "items.quantity",
        "procurement_items.id",
      ],
      { id: input.order_id },
    )
    if (!order || order.status === "canceled") {
      return new StepResponse(output)
    }
    output.order_number = formatOrderNumber(
      Number(order.display_id),
      order.created_at,
    )
    const linked = new Set(
      (order.procurement_items ?? []).map((item) => item?.id),
    )
    const unlinked = (ids: string[]) => ids.filter((id) => !linked.has(id))

    const lines = (order.items ?? []).flatMap((item) =>
      item.variant_id
        ? [
            {
              line_item_id: item.id,
              variant_id: item.variant_id,
              quantity: Number(item.quantity),
            },
          ]
        : [],
    )
    if (!lines.length) return new StepResponse(output)

    const procurement =
      container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
    const existing = await procurement.listProcurementItems(
      { line_item_id: lines.map((line) => line.line_item_id) },
      { select: ["id", "line_item_id"], take: null },
    )
    output.unlinked_ids = unlinked(existing.map((item) => item.id))
    if (!order.sales_channel_id) return new StepResponse(output)

    const shortfalls = await readShortfalls(
      container,
      [...new Set(lines.map((line) => line.variant_id))],
      order.sales_channel_id,
    )
    if (existing.length) {
      // Not recomputed, but the first delivery may have failed before it told
      // the owner about the lines left without an item.
      const stored = new Set(existing.map((item) => item.line_item_id))
      output.unserved_lines = shareShortfall(
        lines.filter((line) => !stored.has(line.line_item_id)),
        shortfalls,
      ).length
      return new StepResponse(output)
    }
    const short = shareShortfall(lines, shortfalls)
    const offers = await readEligibleOffers(container, [
      ...new Set(short.map((line) => line.variant_id)),
    ])
    const served = short.flatMap((line) => {
      const offer = offers.get(line.variant_id)
      return offer ? [{ ...line, offer }] : []
    })
    output.unserved_lines = short.length - served.length
    if (!served.length) return new StepResponse(output)

    const { dates, missingYears } = await expectedDates(
      container,
      limaDate(new Date(order.created_at)),
      served.map((line) => line.offer.lead_time_max_days),
    )
    output.missing_holiday_years = missingYears
    const { items } = await procurement.createItems(
      served.map((line) => ({
        line_item_id: line.line_item_id,
        supplier_offer_id: line.offer.id,
        quantity: line.quantity,
        expected_by: dates.get(line.offer.lead_time_max_days) as string,
      })),
    )
    output.unlinked_ids = unlinked(items.map((item) => item.id))
    return new StepResponse(output)
  },
)

/**
 * One `pending` item per short order line (ADR 0007, point 8). Running it again
 * creates nothing new and only repairs missing order-item links. The lock keeps
 * two deliveries, or a cancel, of one order from overlapping; it is per order,
 * not the per-variant lock ADR 0009 M38 defers.
 */
export const createProcurementItemsWorkflow = createWorkflow(
  "create-procurement-items",
  (input: { order_id: string }) => {
    const key = transform(
      { input },
      ({ input }) => `procurement:${input.order_id}`,
    )
    acquireLockStep({ key, timeout: 30, ttl: 60 })
    const created = createOrderItemsStep(input)
    const links = transform({ created }, ({ created }) =>
      created.unlinked_ids.map((id) => ({
        [Modules.ORDER]: { order_id: created.order_id },
        [PROCUREMENT_MODULE]: { procurement_item_id: id },
      })),
    )
    createRemoteLinkStep(links)
    const events = transform({ created }, ({ created }) =>
      created.unlinked_ids.map((id) => ({ id })),
    )
    emitEventStep({ eventName: "procurement-item.created", data: events })
    releaseLockStep({ key })
    const result = transform(
      { created },
      ({ created }): CreateProcurementItemsResult => ({
        order_number: created.order_number,
        unserved_lines: created.unserved_lines,
        missing_holiday_years: created.missing_holiday_years,
      }),
    )
    return new WorkflowResponse(result)
  },
)
