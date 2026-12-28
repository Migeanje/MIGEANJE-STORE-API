import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import {
  acquireLockStep,
  emitEventStep,
  releaseLockStep,
} from "@medusajs/medusa/core-flows"
import { graphRows } from "../../lib/graph-rows"
import { formatOrderNumber } from "../../lib/order-number"
import { PROCUREMENT_MODULE } from "../../modules/procurement"
import type ProcurementModuleService from "../../modules/procurement/service"

type OrderRow = {
  status: string
  display_id: number
  created_at: string | Date
  items?: Array<{ id: string }>
}

export type CancelProcurementItemsResult = {
  order_number: string | null
  /** Canceled items already bought: their goods still arrive. */
  goods_coming: number
}

export const cancelOrderItemsStep = createStep(
  "cancel-order-items",
  // No compensation: a canceled order never wants its items back.
  async (input: { order_id: string }, { container }) => {
    const output = {
      order_number: null as string | null,
      goods_coming: 0,
      canceled_ids: [] as string[],
    }
    const [order] = await graphRows<OrderRow>(
      container,
      "order",
      ["status", "display_id", "created_at", "items.id"],
      { id: input.order_id },
    )
    const lineIds = order?.items?.map((item) => item.id) ?? []
    if (order?.status !== "canceled" || !lineIds.length) {
      return new StepResponse(output)
    }
    output.order_number = formatOrderNumber(
      Number(order.display_id),
      order.created_at,
    )
    // By order line, not by link: an item whose link failed is canceled too.
    const procurement =
      container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
    const read = () =>
      procurement.listProcurementItems(
        { line_item_id: lineIds },
        { take: null },
      )
    output.canceled_ids = await procurement.cancelItems(
      (await read()).map((item) => item.id),
      new Date(),
    )
    // Read from what stays stored, so a redelivery reports it again.
    output.goods_coming = (await read()).filter(
      (item) =>
        item.status === "canceled" && item.purchase_id && !item.received_at,
    ).length
    return new StepResponse(output)
  },
)

/**
 * Cancels the items not received of a canceled order (procurement item state
 * machine). Running it again cancels nothing.
 */
export const cancelProcurementItemsWorkflow = createWorkflow(
  "cancel-procurement-items",
  (input: { order_id: string }) => {
    const key = transform(
      { input },
      ({ input }) => `procurement:${input.order_id}`,
    )
    acquireLockStep({ key, timeout: 30, ttl: 60 })
    const canceled = cancelOrderItemsStep(input)
    const events = transform({ canceled }, ({ canceled }) =>
      canceled.canceled_ids.map((id) => ({ id })),
    )
    emitEventStep({ eventName: "procurement-item.canceled", data: events })
    releaseLockStep({ key })
    const result = transform(
      { canceled },
      ({ canceled }): CancelProcurementItemsResult => ({
        order_number: canceled.order_number,
        goods_coming: canceled.goods_coming,
      }),
    )
    return new WorkflowResponse(result)
  },
)
