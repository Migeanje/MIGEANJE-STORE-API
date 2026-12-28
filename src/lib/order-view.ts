import type { OrderDetailDTO } from "@medusajs/framework/types"
import {
  getLastFulfillmentStatus,
  getLastPaymentStatus,
} from "@medusajs/medusa/core-flows"
import { formatOrderNumber } from "./order-number"
import {
  type OrderProjection,
  type OrderStatusInput,
  type ProcurementItemStatus,
  projectOrderStatus,
  type RefundStatus,
} from "./order-status"

/**
 * The order view the order routes answer (contract map, Orders section): the
 * number, the ADR 0003 status, timeline and refunds, the items and the totals.
 * It carries no email, address or customer id.
 *
 * Money (ADR 0001): amounts are exactly what Medusa returns, plain numbers in
 * major units (`150` is S/ 150.00) with the lowercase `currency_code` of the
 * order. Refund amounts are in major units too. The storefront's adapter
 * converts them to integer céntimos.
 */

/**
 * The Query fields the view needs. The core-flows statuses read the payment
 * collections (`status`, `amount`, `captured_amount`, `refunded_amount`), the
 * fulfillments (`packed_at`, `shipped_at`, `delivered_at`, `canceled_at`) and
 * the items' fulfilled quantities (`items.detail.*`, `items.raw_quantity`).
 * The projection also reads the status and reception of the order's procurement
 * items (module link); nothing else of them, and none of it reaches the view.
 */
export const ORDER_VIEW_FIELDS = [
  "id",
  "display_id",
  "created_at",
  "status",
  "canceled_at",
  "is_draft_order",
  "email",
  "currency_code",
  "total",
  "subtotal",
  "tax_total",
  "shipping_total",
  "discount_total",
  "items.id",
  "items.title",
  "items.product_title",
  "items.variant_title",
  "items.quantity",
  "items.raw_quantity",
  "items.unit_price",
  "items.thumbnail",
  "items.detail.*",
  "payment_collections.status",
  "payment_collections.amount",
  "payment_collections.captured_amount",
  "payment_collections.refunded_amount",
  "payment_collections.payments.refunds.amount",
  "payment_collections.payments.refunds.created_at",
  "payment_collections.payments.refunds.status",
  "fulfillments.created_at",
  "fulfillments.packed_at",
  "fulfillments.shipped_at",
  "fulfillments.delivered_at",
  "fulfillments.canceled_at",
  "procurement_items.status",
  "procurement_items.received_at",
]

type DateLike = string | Date

/** An order as the Query returns it for `ORDER_VIEW_FIELDS`. */
export type OrderViewRecord = {
  id: string
  display_id: number
  created_at: DateLike
  status: string
  canceled_at: DateLike | null
  is_draft_order: boolean
  email?: string | null
  currency_code: string
  total?: number
  subtotal?: number
  tax_total?: number
  shipping_total?: number
  discount_total?: number
  items?: Array<{
    id: string
    title: string
    product_title?: string | null
    variant_title?: string | null
    quantity: number
    raw_quantity?: unknown
    unit_price: number
    thumbnail?: string | null
    detail?: { raw_fulfilled_quantity?: unknown } | null
  }>
  payment_collections?: Array<{
    status: string
    amount: number
    captured_amount?: number | null
    refunded_amount?: number | null
    payments?: Array<{
      refunds?: Array<{
        amount: number
        created_at: DateLike
        status: RefundStatus
      }> | null
    }> | null
  }>
  fulfillments?: Array<{
    created_at: DateLike
    packed_at?: DateLike | null
    shipped_at?: DateLike | null
    delivered_at?: DateLike | null
    canceled_at?: DateLike | null
  }>
  procurement_items?:
    | ({
        status: ProcurementItemStatus
        received_at: DateLike | null
      } | null)[]
    | null
}

export type OrderView = OrderProjection & {
  id: string
  /** `MG-YYYY-NNNNNN` (ADR 0002). */
  number: string
  created_at: DateLike
  currency_code: string
  items: Array<{
    id: string
    title: string
    product_title: string | null
    variant_title: string | null
    quantity: number
    unit_price: number
    thumbnail: string | null
  }>
  totals: {
    total: number | null
    subtotal: number | null
    tax_total: number | null
    shipping_total: number | null
    discount_total: number | null
  }
}

/**
 * Builds the order view: the core-flows payment and fulfillment statuses feed
 * the ADR 0003 projection, with the order's procurement items.
 *
 * Returns `null` for a draft order (ADR 0003, decision 8), so the caller
 * answers it as "not found".
 */
export const buildOrderView = (order: OrderViewRecord): OrderView | null => {
  const statusSource = {
    currency_code: order.currency_code,
    items: order.items ?? [],
    payment_collections: order.payment_collections ?? [],
    fulfillments: order.fulfillments ?? [],
  } as unknown as OrderDetailDTO

  const input: OrderStatusInput = {
    order: {
      status: order.status,
      canceled_at: order.canceled_at ?? null,
      created_at: order.created_at,
      is_draft_order: order.is_draft_order,
    },
    paymentStatus: getLastPaymentStatus(statusSource),
    fulfillmentStatus: getLastFulfillmentStatus(statusSource),
    currencyCode: order.currency_code,
    fulfillments: (order.fulfillments ?? []).map((f) => ({
      created_at: f.created_at,
      shipped_at: f.shipped_at ?? null,
      delivered_at: f.delivered_at ?? null,
      canceled_at: f.canceled_at ?? null,
    })),
    refunds: (order.payment_collections ?? []).flatMap((collection) =>
      (collection.payments ?? []).flatMap((payment) =>
        (payment.refunds ?? []).map((refund) => ({
          amount: Number(refund.amount),
          created_at: refund.created_at,
          status: refund.status,
        })),
      ),
    ),
    procurementItems: (order.procurement_items ?? []).flatMap((item) =>
      item ? [{ status: item.status, received_at: item.received_at }] : [],
    ),
  }

  const projection = projectOrderStatus(input)
  if (!projection) {
    return null
  }

  return {
    id: order.id,
    number: formatOrderNumber(order.display_id, order.created_at),
    created_at: order.created_at,
    currency_code: order.currency_code,
    ...projection,
    items: (order.items ?? []).map((item) => ({
      id: item.id,
      title: item.title,
      product_title: item.product_title ?? null,
      variant_title: item.variant_title ?? null,
      quantity: item.quantity,
      unit_price: item.unit_price,
      thumbnail: item.thumbnail ?? null,
    })),
    totals: {
      total: order.total ?? null,
      subtotal: order.subtotal ?? null,
      tax_total: order.tax_total ?? null,
      shipping_total: order.shipping_total ?? null,
      discount_total: order.discount_total ?? null,
    },
  }
}
