import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { buildOrderView } from "../../../../lib/order-view"
import { ORDER_NOT_FOUND_MESSAGE } from "../../../middleware-routes/order-guards"
import { findConfirmedOrder } from "./confirmation-lookup"
import { CONFIRMATION_COOKIE } from "./credential"

/**
 * Order confirmation for the browser that paid (contract map). The credential
 * is the `mg_order` cookie (`<number>.<order id>`), valid for the first hour
 * after `created_at`. A wrong or missing cookie, an expired window, a draft
 * and an unknown id are the same 404, so the route never says which one it was.
 * The credential is checked before the heavy order query (see
 * `findConfirmedOrder`). The view carries no email or address.
 */
export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  const notFound = () =>
    new MedusaError(MedusaError.Types.NOT_FOUND, ORDER_NOT_FOUND_MESSAGE)

  const cookie = (req.cookies as Record<string, unknown> | undefined)?.[
    CONFIRMATION_COOKIE
  ]
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const record = await findConfirmedOrder(query, req.params.order_id, cookie)
  const view = record ? buildOrderView(record) : null
  if (!view) {
    throw notFound()
  }
  res.status(200).json({ order: view })
}
