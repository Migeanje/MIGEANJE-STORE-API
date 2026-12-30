import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { alertOncePerHour, sendAdminAlert } from "../lib/admin-alert"
import {
  writeEstimateFailedAlert,
  writeMissingHolidaysAlert,
  writeNoEstimateAlert,
  writeNoOfferAlert,
  writePlacedFailedAlert,
} from "../lib/procurement-alerts/message"
import { orderName } from "../lib/procurement-alerts/order-name"
import { allowAgainIn, oncePerHour } from "../lib/throttle"
import { createProcurementItemsWorkflow } from "../workflows/procurement/create-procurement-items"
import { freezeDeliveryEstimateWorkflow } from "../workflows/shipping/freeze-delivery-estimate"

/**
 * Freezes the delivery estimate (docs/data-model/ubigeo-shipping.md). A year
 * without holidays is only reported: a redelivery would not fix it.
 */
const freezeEstimate = async (
  container: SubscriberArgs["container"],
  orderId: string,
) => {
  try {
    const { result } = await freezeDeliveryEstimateWorkflow(container).run({
      input: { order_id: orderId },
    })
    if (result.order_number && result.missing_holiday_years.length) {
      alertOncePerHour(
        container,
        `delivery-estimate-holidays:${orderId}`,
        writeNoEstimateAlert(result.order_number, result.missing_holiday_years),
      )
    }
  } catch (error) {
    alertOncePerHour(
      container,
      `delivery-estimate-failed:${orderId}`,
      writeEstimateFailedAlert(await orderName(container, orderId)),
    )
    throw error
  }
}

/** Tells the owner once, although a later failure delivers the event again. */
const alertUnservedLines = async (
  container: SubscriberArgs["container"],
  orderId: string,
  text: string,
) => {
  const key = `procurement-no-offer:${orderId}`
  if (!oncePerHour(key)) return
  try {
    await sendAdminAlert(container, { text })
  } catch (error) {
    allowAgainIn(key, 0)
    throw error
  }
}

/**
 * Creates the procurement items of a placed order (ADR 0009 M38), then freezes
 * its delivery estimate, whose lead time comes from those items. An alert that
 * cannot be delivered does not hold the estimate back. A failure
 * throws, so the Redis event bus delivers the event again (3 attempts). After
 * the last one nothing retries, and a subscriber cannot tell which attempt it
 * is on, so the first failure already alerts the owner.
 */
export default async function procurementOrderPlacedHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  let itemsStored = false
  let alertError: unknown
  try {
    const { result } = await createProcurementItemsWorkflow(container).run({
      input: { order_id: data.id },
    })
    itemsStored = true
    if (result.missing_holiday_years.length) {
      alertOncePerHour(
        container,
        `procurement-holidays:${result.missing_holiday_years.join(",")}`,
        writeMissingHolidaysAlert(result.missing_holiday_years),
      )
    }
    if (result.unserved_lines && result.order_number) {
      await alertUnservedLines(
        container,
        data.id,
        writeNoOfferAlert(result.order_number, result.unserved_lines),
      )
    }
  } catch (error) {
    alertOncePerHour(
      container,
      `procurement-placed:${data.id}`,
      writePlacedFailedAlert(await orderName(container, data.id)),
    )
    if (!itemsStored) throw error
    alertError = error
  }
  await freezeEstimate(container, data.id)
  if (alertError) throw alertError
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
