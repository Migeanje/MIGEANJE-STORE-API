import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { formatOrderNumber } from "../../../../lib/order-number"
import {
  buildOrderView,
  ORDER_VIEW_FIELDS,
  type OrderViewRecord,
} from "../../../../lib/order-view"
import { ORDER_NOT_FOUND_MESSAGE } from "../../../middleware-routes/order-guards"
import {
  CONFIRMATION_COOKIE,
  isConfirmationCredential,
  isWithinConfirmationWindow,
} from "./credential"

/**
 * Order confirmation for the browser that paid (contract map). The credential
 * is the `mg_order` cookie (`<number>.<order id>`), valid for the first hour
 * after `created_at`. A wrong or missing cookie, an expired window, a draft
 * and an unknown id are the same 404, so the route never says which one it was.
 * The view carries no email or address.
 */
export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  const notFound = () =>
    new MedusaError(MedusaError.Types.NOT_FOUND, ORDER_NOT_FOUND_MESSAGE)

  const cookie = (req.cookies as Record<string, unknown> | undefined)?.[
    CONFIRMATION_COOKIE
  ]
  if (typeof cookie !== "string") {
    throw notFound()
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    fields: ORDER_VIEW_FIELDS,
    filters: { id: req.params.order_id },
  })
  const record = order as unknown as OrderViewRecord | undefined
  if (
    !record ||
    !isConfirmationCredential(
      cookie,
      formatOrderNumber(Number(record.display_id), record.created_at),
      record.id,
    ) ||
    !isWithinConfirmationWindow(record.created_at)
  ) {
    throw notFound()
  }

  const view = buildOrderView(record)
  if (!view) {
    throw notFound()
  }
  res.status(200).json({ order: view })
}
