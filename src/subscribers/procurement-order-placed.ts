import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { alertOncePerHour, sendAdminAlert } from "../lib/admin-alert"
import {
  writeMissingHolidaysAlert,
  writeNoOfferAlert,
  writePlacedFailedAlert,
} from "../lib/procurement-alerts/message"
import { orderName } from "../lib/procurement-alerts/order-name"
import { createProcurementItemsWorkflow } from "../workflows/procurement/create-procurement-items"

/**
 * Creates the procurement items of a placed order (ADR 0009 M38). A failure
 * throws, so the Redis event bus delivers the event again (3 attempts). After
 * the last one nothing retries, and a subscriber cannot tell which attempt it
 * is on, so the first failure already alerts the owner.
 */
export default async function procurementOrderPlacedHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  try {
    const { result } = await createProcurementItemsWorkflow(container).run({
      input: { order_id: data.id },
    })
    if (result.missing_holiday_years.length) {
      alertOncePerHour(
        container,
        `procurement-holidays:${result.missing_holiday_years.join(",")}`,
        writeMissingHolidaysAlert(result.missing_holiday_years),
      )
    }
    if (result.unserved_lines && result.order_number) {
      await sendAdminAlert(container, {
        text: writeNoOfferAlert(result.order_number, result.unserved_lines),
      })
    }
  } catch (error) {
    alertOncePerHour(
      container,
      `procurement-placed:${data.id}`,
      writePlacedFailedAlert(await orderName(container, data.id)),
    )
    throw error
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
