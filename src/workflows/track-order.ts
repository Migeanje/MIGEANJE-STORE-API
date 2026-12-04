import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { formatOrderNumber, limaYearOf } from "../lib/order-number"

export type TrackOrderInput = {
  displayId: number
  year: number
  email: string
}

type OrderRecord = {
  id: string
  display_id: number
  created_at: string | Date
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
    unit_price: number
    thumbnail?: string | null
  }>
}

/**
 * What a guest sees after tracking an order (contract map, Orders section).
 * It carries no email, address or customer id.
 *
 * T4 adds the ADR 0003 status and timeline (and the refunds, delivery
 * estimate and comprobante the contract map lists). They are not here: the
 * projection reads payments, fulfillments and procurement, which this step
 * does not fetch.
 */
export type TrackedOrder = {
  id: string
  number: string
  created_at: string | Date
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

const sameEmail = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * ADR 0002, decision 4: the order is returned only when the Lima year of
 * `created_at` and the email both match. Any mismatch is `null`, so the caller
 * cannot tell which part failed.
 */
export const toTrackedOrder = (
  order: OrderRecord | null | undefined,
  match: { year: number; email: string },
): TrackedOrder | null => {
  if (!order?.email) {
    return null
  }
  if (limaYearOf(order.created_at) !== match.year) {
    return null
  }
  if (!sameEmail(order.email, match.email)) {
    return null
  }
  return {
    id: order.id,
    number: formatOrderNumber(order.display_id, order.created_at),
    created_at: order.created_at,
    currency_code: order.currency_code,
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

const ORDER_FIELDS = [
  "id",
  "display_id",
  "created_at",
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
  "items.unit_price",
  "items.thumbnail",
]

export const findTrackedOrderStep = createStep(
  "find-tracked-order",
  async (input: TrackOrderInput, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const {
      data: [order],
    } = await query.graph({
      entity: "order",
      fields: ORDER_FIELDS,
      // The generated query types declare `display_id` as a string; the
      // column is an integer and the filter must stay one.
      filters: {
        display_id: input.displayId,
        is_draft_order: false,
      } as unknown as Record<string, unknown>,
    })
    return new StepResponse(
      toTrackedOrder(order as unknown as OrderRecord | undefined, input),
    )
  },
)

/** Finds an order by `display_id`; `null` unless the Lima year and email match. */
export const trackOrderWorkflow = createWorkflow(
  "track-order",
  (input: TrackOrderInput) => {
    const order = findTrackedOrderStep(input)
    return new WorkflowResponse(order)
  },
)
