import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { limaYearOf } from "../lib/order-number"
import {
  buildOrderView,
  ORDER_VIEW_FIELDS,
  type OrderView,
  type OrderViewRecord,
} from "../lib/order-view"

export type TrackOrderInput = {
  displayId: number
  year: number
  email: string
}

/**
 * What a guest sees after tracking an order (contract map, Orders section):
 * the order view with the ADR 0003 status, timeline and refunds. It carries no
 * email, address or customer id. The delivery estimate and the comprobante are
 * not part of it yet.
 */
export type TrackedOrder = OrderView

const sameEmail = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * ADR 0002, decision 4: the order is returned only when the Lima year of
 * `created_at` and the email both match. Any mismatch is `null`, so the caller
 * cannot tell which part failed. A draft order is `null` too (ADR 0003,
 * decision 8).
 */
export const toTrackedOrder = (
  order: OrderViewRecord | null | undefined,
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
  return buildOrderView(order)
}

export const findTrackedOrderStep = createStep(
  "find-tracked-order",
  async (input: TrackOrderInput, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const {
      data: [order],
    } = await query.graph({
      entity: "order",
      fields: ORDER_VIEW_FIELDS,
      // The generated query types declare `display_id` as a string; the
      // column is an integer and the filter must stay one.
      filters: {
        display_id: input.displayId,
        is_draft_order: false,
      } as unknown as Record<string, unknown>,
    })
    return new StepResponse(
      toTrackedOrder(order as unknown as OrderViewRecord | undefined, input),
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
