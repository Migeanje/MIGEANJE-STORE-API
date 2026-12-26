/**
 * The report's reads in the store: only the orders that a charge or a payment
 * points to, and the recently canceled ones, always in pages.
 */
import type { RemoteQueryFunction } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { formatOrderNumber } from "../../lib/order-number"
import type {
  CanceledCharge,
  Checkout,
  ReportCharge,
  ReportOrder,
} from "../../lib/payment-report/facts"

export type Query = Pick<RemoteQueryFunction, "graph">

const CULQI_PROVIDER_ID = "pp_culqi_culqi"
const PAGE = 50
const MAX_PAGES = 20

type PaymentCollectionRow = {
  id: string
  payments?: ({ data?: { charge_id?: unknown } | null } | null)[] | null
}

type OrderRow = {
  id: string
  display_id: number
  created_at: string | Date
  canceled_at?: string | Date | null
  payment_collections?: (PaymentCollectionRow | null)[] | null
}

const ORDER_FIELDS = [
  "id",
  "display_id",
  "created_at",
  "canceled_at",
  "payment_collections.payments.data",
]

const unique = (values: (string | undefined)[]) => [
  ...new Set(values.filter((value): value is string => Boolean(value))),
]

async function byIds<T>(
  query: Query,
  entity: string,
  fields: string[],
  key: string,
  ids: string[],
): Promise<T[]> {
  const rows: T[] = []
  for (let start = 0; start < ids.length; start += PAGE) {
    const { data } = await query.graph({
      entity,
      fields,
      filters: { [key]: ids.slice(start, start + PAGE) },
    })
    rows.push(...(data as unknown as T[]))
  }
  return rows
}

const toOrder = (row: OrderRow): ReportOrder => ({
  number: formatOrderNumber(row.display_id, row.created_at),
  canceled: Boolean(row.canceled_at),
  chargeIds: unique(
    (row.payment_collections ?? []).flatMap((collection) =>
      (collection?.payments ?? []).map((payment) => {
        const id = payment?.data?.charge_id
        return typeof id === "string" ? id : undefined
      }),
    ),
  ),
})

/** The order of each charge's checkout, found by its metadata. */
export async function readCheckouts(
  query: Query,
  charges: Pick<ReportCharge, "id" | "sessionId" | "collectionId">[],
): Promise<Map<string, Checkout>> {
  const sessions = await byIds<{ id: string; payment_collection_id: string }>(
    query,
    "payment_session",
    ["id", "payment_collection_id"],
    "id",
    unique(charges.map((charge) => charge.sessionId)),
  )
  const collectionOfSession = new Map(
    sessions.map((row) => [row.id, row.payment_collection_id]),
  )
  const candidates = (charge: (typeof charges)[number]) =>
    unique([
      charge.collectionId,
      collectionOfSession.get(charge.sessionId ?? ""),
    ])

  const collections = await byIds<PaymentCollectionRow>(
    query,
    "payment_collection",
    ["id"],
    "id",
    unique(charges.flatMap(candidates)),
  )
  const existing = new Set(collections.map((row) => row.id))
  const links = await byIds<{
    order_id: string
    payment_collection_id: string
  }>(
    query,
    "order_payment_collection",
    ["order_id", "payment_collection_id"],
    "payment_collection_id",
    [...existing],
  )
  const orders = await byIds<OrderRow>(
    query,
    "order",
    ORDER_FIELDS,
    "id",
    unique(links.map((link) => link.order_id)),
  )
  const orderById = new Map(orders.map((row) => [row.id, toOrder(row)]))

  return new Map(
    charges.map((charge) => {
      const ids = candidates(charge).filter((id) => existing.has(id))
      const found = links
        .filter((link) => ids.includes(link.payment_collection_id))
        .flatMap((link) => orderById.get(link.order_id) ?? [])
      const order =
        found.find((item) => item.chargeIds.includes(charge.id)) ?? found[0]
      const checkout: Checkout = order
        ? { kind: "order", order }
        : { kind: ids.length ? "no_order" : "not_found" }
      return [charge.id, checkout]
    }),
  )
}

/** The charges still held by orders canceled since `since`, newest first. */
export async function readCanceled(
  query: Query,
  since: Date,
): Promise<{ canceled: CanceledCharge[]; truncated: boolean }> {
  const canceled: CanceledCharge[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data } = await query.graph({
      entity: "order",
      fields: ORDER_FIELDS,
      filters: { canceled_at: { $gte: since } } as Record<string, unknown>,
      pagination: {
        skip: page * PAGE,
        take: PAGE,
        order: { canceled_at: "DESC" },
      },
    })
    const rows = data as unknown as OrderRow[]
    for (const row of rows) {
      const { number, chargeIds } = toOrder(row)
      const canceledAt = new Date(row.canceled_at as string).getTime()
      if (Number.isNaN(canceledAt)) {
        throw new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          "A canceled order has no readable date",
        )
      }
      for (const chargeId of chargeIds) {
        canceled.push({ orderNumber: number, canceledAt, chargeId })
      }
    }
    if (rows.length < PAGE) return { canceled, truncated: false }
  }
  return { canceled, truncated: true }
}

export type StorePayment = {
  chargeId: string
  amountCents?: number
  currency?: string
  createdAt: number
  collectionId: string
}

type PaymentRow = {
  data?: { charge_id?: unknown; amount_cents?: unknown } | null
  currency_code?: string | null
  created_at: string | Date
  payment_collection_id: string
}

/**
 * The Culqi payments recorded since `since`, newest first. One refunded in full
 * holds no charge id any more.
 */
export async function readPayments(
  query: Query,
  since: Date,
): Promise<{ payments: StorePayment[]; truncated: boolean }> {
  const payments: StorePayment[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data } = await query.graph({
      entity: "payment",
      fields: [
        "id",
        "data",
        "currency_code",
        "created_at",
        "payment_collection_id",
      ],
      filters: {
        provider_id: CULQI_PROVIDER_ID,
        created_at: { $gte: since },
      } as Record<string, unknown>,
      pagination: {
        skip: page * PAGE,
        take: PAGE,
        order: { created_at: "DESC" },
      },
    })
    const rows = data as unknown as PaymentRow[]
    for (const row of rows) {
      const chargeId = row.data?.charge_id
      if (typeof chargeId !== "string" || !chargeId) continue
      const cents = row.data?.amount_cents
      payments.push({
        chargeId,
        amountCents: typeof cents === "number" ? cents : undefined,
        currency: row.currency_code?.toUpperCase(),
        createdAt: new Date(row.created_at).getTime(),
        collectionId: row.payment_collection_id,
      })
    }
    if (rows.length < PAGE) return { payments, truncated: false }
  }
  return { payments, truncated: true }
}
