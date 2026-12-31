/** What the settlement reads in the store. It writes nothing. */
import type { RemoteQueryFunction } from "@medusajs/framework/types"
import { type OwnedData, ownedData } from "../../modules/culqi-payment/session"

export type Query = Pick<RemoteQueryFunction, "graph">

const CULQI_PROVIDER_ID = "pp_culqi_culqi"
/**
 * `authorize` leaves an unknown session in `error`, but a later update of its
 * client data puts it back in `pending` and keeps `charge_status`.
 */
const UNSETTLED_STATUSES = ["pending", "error", "requires_more"]
const PAGE = 100

type SessionRow = {
  id: string
  payment_collection_id: string
  updated_at: string | Date
  data?: Record<string, unknown> | null
}

export type UnknownPayment = {
  sessionId: string
  cartId: string
  /** The cart's address: the only one that is written to. */
  email?: string
  /** What the charge request would have carried. */
  chargeEmail?: string
  updatedAt: number
  data: OwnedData
}

const SESSION_FIELDS = ["id", "payment_collection_id", "updated_at", "data"]

const isUnknown = (row: SessionRow) => row.data?.charge_status === "unknown"

/** Ids first: a settlement would shift the pages of a later read. */
export async function readUnknownSessionIds(
  query: Query,
  since: Date,
): Promise<string[]> {
  const ids: string[] = []
  for (let skip = 0; ; skip += PAGE) {
    const { data } = await query.graph({
      entity: "payment_session",
      fields: SESSION_FIELDS,
      filters: {
        provider_id: CULQI_PROVIDER_ID,
        status: UNSETTLED_STATUSES,
        created_at: { $gte: since },
      } as Record<string, unknown>,
      pagination: { skip, take: PAGE, order: { created_at: "ASC" } },
    })
    const rows = data as unknown as SessionRow[]
    ids.push(...rows.filter(isUnknown).map((row) => row.id))
    if (rows.length < PAGE) return ids
  }
}

const first = async <T>(
  query: Query,
  entity: string,
  fields: string[],
  filters: Record<string, unknown>,
): Promise<T | undefined> => {
  const { data } = await query.graph({ entity, fields, filters })
  return data[0] as T | undefined
}

/**
 * The session as it is now; `undefined` unless it is still unknown and its cart
 * has no order, which is the only case anything may be done about it.
 */
export async function readUnknownPayment(
  query: Query,
  sessionId: string,
): Promise<UnknownPayment | undefined> {
  const session = await first<SessionRow>(
    query,
    "payment_session",
    SESSION_FIELDS,
    { id: sessionId },
  )
  if (!session || !isUnknown(session)) return undefined
  const collection = { payment_collection_id: session.payment_collection_id }

  const link = await first<{ cart_id?: string }>(
    query,
    "cart_payment_collection",
    ["cart_id"],
    collection,
  )
  if (!link?.cart_id) return undefined
  const cart = await first<{
    id: string
    email?: string | null
    completed_at?: string | Date | null
  }>(query, "cart", ["id", "email", "completed_at"], { id: link.cart_id })
  if (!cart || cart.completed_at) return undefined
  const order =
    (await first(query, "order_cart", ["order_id"], { cart_id: cart.id })) ??
    (await first(query, "order_payment_collection", ["order_id"], collection))
  if (order) return undefined

  const client = session.data?.client as { email?: unknown } | undefined
  return {
    sessionId,
    cartId: cart.id,
    email: cart.email ?? undefined,
    chargeEmail: typeof client?.email === "string" ? client.email : undefined,
    updatedAt: new Date(session.updated_at).getTime(),
    data: ownedData(session.data ?? {}),
  }
}
