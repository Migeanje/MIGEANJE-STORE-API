import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { summarizeOrder } from "../../../../../lib/order-summary"
import {
  ORDER_VIEW_FIELDS,
  type OrderViewRecord,
} from "../../../../../lib/order-view"
import { buildEmailPattern, parsePage } from "./account-orders"

/**
 * The signed-in customer's orders (ADR 0004, decision 6; contract map): the
 * orders with their `customer_id` plus the guest orders placed with their
 * email. Sign-in requires a verified email (ADR 0004, decision 5), so the
 * session's email is a verified one. It comes from the customer record of the
 * session, never from the request. Drafts are excluded (ADR 0003, decision 8).
 * Newest first, paginated by `limit` (default 20, at most 50) and `offset`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const { limit, offset } = parsePage(req.query as Record<string, unknown>)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const customerId = req.auth_context.actor_id
  const {
    data: [customer],
  } = await query.graph({
    entity: "customer",
    fields: ["id", "email"],
    filters: { id: customerId },
  })
  if (!customer) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Unauthorized")
  }

  const email = typeof customer.email === "string" ? customer.email : ""
  const owners: Array<Record<string, unknown>> = [{ customer_id: customer.id }]
  if (email !== "") {
    owners.push({ email: { $ilike: buildEmailPattern(email) } })
  }

  const { data, metadata } = await query.graph({
    entity: "order",
    fields: ORDER_VIEW_FIELDS,
    filters: { is_draft_order: false, $or: owners },
    pagination: {
      skip: offset,
      take: limit,
      order: { created_at: "DESC", id: "DESC" },
    },
  })

  const orders = (data as unknown as OrderViewRecord[])
    .map(summarizeOrder)
    .filter((summary) => summary !== null)

  res.status(200).json({
    orders,
    count: metadata?.count ?? orders.length,
    limit,
    offset,
  })
}
