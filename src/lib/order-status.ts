/**
 * The customer order status (ADR 0003): a pure projection of the order, its
 * computed payment and fulfillment statuses, its fulfillments, its refunds and
 * its procurement items. It is never stored. This module knows nothing about
 * Medusa: the loader builds an `OrderStatusInput` and the routes answer the
 * `OrderProjection`.
 *
 * Status values are domain identifiers (ADR 0003) and stay in Spanish.
 */

export const ORDER_STATUSES = [
  "pagado",
  "en_importacion",
  "preparando",
  "en_camino",
  "entregado",
  "cancelado",
  "reembolsado",
] as const

export type OrderStatus = (typeof ORDER_STATUSES)[number]

/** Procurement item states (procurement item state machine). */
export type ProcurementItemStatus =
  | "pending"
  | "purchased"
  | "in_transit"
  | "received"
  | "canceled"

export type RefundStatus = "pending" | "succeeded" | "failed"

type DateLike = Date | string

export type OrderStatusInput = {
  order: {
    /** Medusa order status; only `canceled` matters here. */
    status: string
    canceled_at: DateLike | null
    created_at: DateLike
    is_draft_order: boolean
  }
  /** As returned by core-flows `getLastPaymentStatus`. Only `refunded` matters. */
  paymentStatus: string
  /** As returned by core-flows `getLastFulfillmentStatus`. Only `delivered` matters. */
  fulfillmentStatus: string
  /** Lowercase currency code of the order. */
  currencyCode: string
  fulfillments: Array<{
    created_at: DateLike
    shipped_at: DateLike | null
    delivered_at: DateLike | null
    canceled_at: DateLike | null
  }>
  /** Refunds of every payment of the order. `amount` is passed through. */
  refunds: Array<{
    amount: number
    created_at: DateLike
    status: RefundStatus
  }>
  /** Empty until the procurement module exists (F3c). */
  procurementItems: Array<{
    status: ProcurementItemStatus
    received_at: DateLike | null
  }>
}

export type TimelineStep = {
  status: OrderStatus
  /** ISO 8601, or `null` while the step has not been reached. */
  at: string | null
}

export type RefundLine = {
  /** The refund amount exactly as received. */
  amount: number
  currency_code: string
  /** ISO 8601 creation time of the refund. */
  at: string
}

export type OrderProjection = {
  status: OrderStatus
  timeline: TimelineStep[]
  refunds: RefundLine[]
}

const iso = (value: DateLike): string =>
  (value instanceof Date ? value : new Date(value)).toISOString()

const time = (value: DateLike): number =>
  (value instanceof Date ? value : new Date(value)).getTime()

const earliest = (values: DateLike[]): string | null =>
  values.length === 0
    ? null
    : iso(values.reduce((a, b) => (time(b) < time(a) ? b : a)))

const latest = (values: DateLike[]): string | null =>
  values.length === 0
    ? null
    : iso(values.reduce((a, b) => (time(b) > time(a) ? b : a)))

/**
 * Projects the customer status, timeline and refund lines of an order.
 *
 * Returns `null` for a draft order (ADR 0003, decision 8): a draft is not a
 * customer order, so the caller answers it as "not found".
 *
 * Refunds: every refund except `failed` is listed (oldest first), but only
 * `succeeded` refunds make an order `reembolsado`: `paymentStatus` must be
 * `refunded` and at least one succeeded refund must exist; the final step is
 * dated by the latest succeeded refund.
 */
export const projectOrderStatus = (
  input: OrderStatusInput,
): OrderProjection | null => {
  const { order } = input
  if (order.is_draft_order) {
    return null
  }

  const liveFulfillments = input.fulfillments.filter((f) => !f.canceled_at)
  const liveItems = input.procurementItems.filter(
    (i) => i.status !== "canceled",
  )
  const hasFulfillment = liveFulfillments.length > 0
  const allLiveItemsReceived = liveItems.every((i) => i.status === "received")

  const refunds: RefundLine[] = input.refunds
    .filter((r) => r.status !== "failed")
    .sort((a, b) => time(a.created_at) - time(b.created_at))
    .map((r) => ({
      amount: r.amount,
      currency_code: input.currencyCode,
      at: iso(r.created_at),
    }))
  const succeededRefundDates = input.refunds
    .filter((r) => r.status === "succeeded")
    .map((r) => r.created_at)

  const shippedAt = earliest(
    liveFulfillments.flatMap((f) => (f.shipped_at ? [f.shipped_at] : [])),
  )
  const isDelivered = input.fulfillmentStatus === "delivered"
  const deliveredAt = isDelivered
    ? latest(
        input.fulfillments.flatMap((f) =>
          f.delivered_at && !f.canceled_at ? [f.delivered_at] : [],
        ),
      )
    : null

  // Rule 5: a live fulfillment and every live procurement item received.
  const preparingReached = hasFulfillment && allLiveItemsReceived
  let preparingAt: string | null = null
  if (preparingReached) {
    const firstFulfillment = earliest(liveFulfillments.map((f) => f.created_at))
    const lastReception = latest(
      liveItems.flatMap((i) => (i.received_at ? [i.received_at] : [])),
    )
    preparingAt = latest(
      [firstFulfillment, lastReception].filter(
        (value): value is string => value !== null,
      ),
    )
  }

  const isCanceled = order.status === "canceled"
  const isRefunded =
    input.paymentStatus === "refunded" && succeededRefundDates.length > 0

  let status: OrderStatus
  if (isCanceled) {
    status = "cancelado"
  } else if (isRefunded) {
    status = "reembolsado"
  } else if (isDelivered) {
    status = "entregado"
  } else if (shippedAt !== null) {
    status = "en_camino"
  } else if (preparingReached) {
    status = "preparando"
  } else if (liveItems.length > 0) {
    // Rule 6: some live item is not received, or no live fulfillment exists.
    status = "en_importacion"
  } else {
    status = "pagado"
  }

  const progress: TimelineStep[] = [
    { status: "pagado", at: iso(order.created_at) },
    ...(liveItems.length > 0
      ? [
          {
            status: "en_importacion",
            at: iso(order.created_at),
          } satisfies TimelineStep,
        ]
      : []),
    { status: "preparando", at: preparingAt },
    { status: "en_camino", at: shippedAt },
    { status: "entregado", at: deliveredAt },
  ]

  let timeline = progress
  if (status === "cancelado") {
    timeline = [
      ...progress.filter((step) => step.at !== null),
      {
        status: "cancelado",
        at: order.canceled_at ? iso(order.canceled_at) : null,
      },
    ]
  } else if (status === "reembolsado") {
    timeline = [
      ...progress.filter((step) => step.at !== null),
      { status: "reembolsado", at: latest(succeededRefundDates) },
    ]
  }

  return { status, timeline, refunds }
}
