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
  releaseLockStep,
} from "@medusajs/medusa/core-flows"
import { graphRows } from "../../lib/graph-rows"
import { formatOrderNumber } from "../../lib/order-number"
import { UBIGEO_SHIPPING_MODULE } from "../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"
import {
  longestLeadTime,
  missingHolidayYears,
  readOptionTransit,
} from "./delivery-quote"

type OrderRow = {
  status: string
  display_id: number
  created_at: string | Date
  shipping_methods?: ({ shipping_option_id?: string | null } | null)[] | null
  procurement_items?:
    | ({ lead_time_min_days: number; lead_time_max_days: number } | null)[]
    | null
  delivery_estimate?: { id: string } | null
}

export type FreezeDeliveryEstimateResult = {
  order_number: string | null
  /** Delivery years without holidays: nothing was written. */
  missing_holiday_years: string[]
}

type StepOutput = FreezeDeliveryEstimateResult & {
  order_id: string
  /** The row just written, still to be linked to the order. */
  estimate_id: string | null
}

export const createOrderDeliveryEstimateStep = createStep(
  "create-order-delivery-estimate",
  async (input: { order_id: string }, { container }) => {
    const output: StepOutput = {
      order_id: input.order_id,
      order_number: null,
      missing_holiday_years: [],
      estimate_id: null,
    }
    const [order] = await graphRows<OrderRow>(
      container,
      "order",
      [
        "status",
        "display_id",
        "created_at",
        "shipping_methods.shipping_option_id",
        "procurement_items.lead_time_min_days",
        "procurement_items.lead_time_max_days",
        "delivery_estimate.id",
      ],
      { id: input.order_id },
    )
    if (!order || order.status === "canceled" || order.delivery_estimate) {
      return new StepResponse(output, null as string | null)
    }
    output.order_number = formatOrderNumber(
      Number(order.display_id),
      order.created_at,
    )
    const option = await readOptionTransit(
      container,
      order.shipping_methods?.[0]?.shipping_option_id,
    )
    if (!option) return new StepResponse(output, null as string | null)

    const ubigeo = container.resolve<UbigeoShippingModuleService>(
      UBIGEO_SHIPPING_MODULE,
    )
    const quote = await ubigeo.estimateDelivery({
      placedAt: order.created_at,
      transit: option.days,
      leadTimeDays: longestLeadTime(
        (order.procurement_items ?? []).flatMap((item) =>
          item
            ? [{ min: item.lead_time_min_days, max: item.lead_time_max_days }]
            : [],
        ),
      ),
    })
    output.missing_holiday_years = await missingHolidayYears(ubigeo, [
      quote.from,
      quote.to,
    ])
    if (output.missing_holiday_years.length)
      return new StepResponse(output, null as string | null)

    const estimate = await ubigeo.createDeliveryEstimates({
      zone: option.zone,
      transit_min_days: quote.transitDays.min,
      transit_max_days: quote.transitDays.max,
      lead_time_min_days: quote.leadTimeDays?.min ?? null,
      lead_time_max_days: quote.leadTimeDays?.max ?? null,
      delivery_from: quote.from,
      delivery_to: quote.to,
    })
    output.estimate_id = estimate.id
    return new StepResponse(output, estimate.id)
  },
  // A row whose link failed would be an orphan: nothing reads it.
  async (estimateId: string | null | undefined, { container }) => {
    if (!estimateId) return
    await container
      .resolve<UbigeoShippingModuleService>(UBIGEO_SHIPPING_MODULE)
      .deleteDeliveryEstimates(estimateId)
  },
)

/**
 * Freezes what the store promised for a placed order, once: a later run finds
 * the estimate and writes nothing. The lock keeps two deliveries of one order
 * from overlapping.
 */
export const freezeDeliveryEstimateWorkflow = createWorkflow(
  "freeze-delivery-estimate",
  (input: { order_id: string }) => {
    const key = transform(
      { input },
      ({ input }) => `delivery-estimate:${input.order_id}`,
    )
    acquireLockStep({ key, timeout: 30, ttl: 60 })
    const created = createOrderDeliveryEstimateStep(input)
    const links = transform({ created }, ({ created }) =>
      created.estimate_id
        ? [
            {
              [Modules.ORDER]: { order_id: created.order_id },
              [UBIGEO_SHIPPING_MODULE]: {
                delivery_estimate_id: created.estimate_id,
              },
            },
          ]
        : [],
    )
    createRemoteLinkStep(links)
    releaseLockStep({ key })
    const result = transform(
      { created },
      ({ created }): FreezeDeliveryEstimateResult => ({
        order_number: created.order_number,
        missing_holiday_years: created.missing_holiday_years,
      }),
    )
    return new WorkflowResponse(result)
  },
)
