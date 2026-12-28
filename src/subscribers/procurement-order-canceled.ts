import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { alertOncePerHour, sendAdminAlert } from "../lib/admin-alert"
import {
  writeCancelFailedAlert,
  writeGoodsComingAlert,
} from "../lib/procurement-alerts/message"
import { orderName } from "../lib/procurement-alerts/order-name"
import { cancelProcurementItemsWorkflow } from "../workflows/procurement/cancel-procurement-items"

/** Cancels the procurement items of a canceled order (ADR 0003). */
export default async function procurementOrderCanceledHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  try {
    const { result } = await cancelProcurementItemsWorkflow(container).run({
      input: { order_id: data.id },
    })
    if (result.goods_coming && result.order_number) {
      await sendAdminAlert(container, {
        text: writeGoodsComingAlert(result.order_number, result.goods_coming),
      })
    }
  } catch (error) {
    alertOncePerHour(
      container,
      `procurement-canceled:${data.id}`,
      writeCancelFailedAlert(await orderName(container, data.id)),
    )
    throw error
  }
}

export const config: SubscriberConfig = {
  event: "order.canceled",
}
