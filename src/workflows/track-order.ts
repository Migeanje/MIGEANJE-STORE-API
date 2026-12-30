import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import {
  buildOrderDetail,
  ORDER_DETAIL_FIELDS,
  type OrderDetail,
  type OrderDetailRecord,
  readOrderDetail,
} from "../lib/order-detail"
import { limaYearOf } from "../lib/order-number"
import type { ResolvedUbigeo } from "../modules/ubigeo-shipping/service"

export type TrackOrderInput = {
  displayId: number
  year: number
  email: string
}

/**
 * What a guest sees after tracking an order (contract map, Orders section):
 * the order detail. It carries no email, full address or customer id. The
 * comprobante's series and number are not part of it yet.
 */
export type TrackedOrder = OrderDetail

const sameEmail = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * ADR 0002, decision 4: the order is returned only when the Lima year of
 * `created_at` and the email both match. Any mismatch is `null`, so the caller
 * cannot tell which part failed. A draft order is `null` too (ADR 0003,
 * decision 8).
 */
const matches = (
  order: OrderDetailRecord | null | undefined,
  match: { year: number; email: string },
): order is OrderDetailRecord =>
  !!order?.email &&
  limaYearOf(order.created_at) === match.year &&
  sameEmail(order.email, match.email)

export const toTrackedOrder = (
  order: OrderDetailRecord | null | undefined,
  match: { year: number; email: string },
  place: ResolvedUbigeo | null = null,
): TrackedOrder | null =>
  matches(order, match) ? buildOrderDetail(order, place) : null

export const findTrackedOrderStep = createStep(
  "find-tracked-order",
  async (input: TrackOrderInput, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const {
      data: [order],
    } = await query.graph({
      entity: "order",
      fields: ORDER_DETAIL_FIELDS,
      // The generated query types declare `display_id` as a string; the
      // column is an integer and the filter must stay one.
      filters: {
        display_id: input.displayId,
        is_draft_order: false,
      } as unknown as Record<string, unknown>,
    })
    const record = order as unknown as OrderDetailRecord | undefined
    // The places are read only for the caller that may see the order.
    return new StepResponse(
      matches(record, input) ? await readOrderDetail(container, record) : null,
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
