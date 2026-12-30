import { formatOrderNumber } from "../../../../lib/order-number"
import {
  ORDER_VIEW_FIELDS,
  type OrderViewRecord,
} from "../../../../lib/order-view"
import {
  isConfirmationCredential,
  isWithinConfirmationWindow,
} from "./credential"

/** The minimal Query surface the lookup needs, so a test can inject a fake. */
export type ConfirmationQuery = {
  graph: (args: {
    entity: "order"
    fields: string[]
    filters: { id: string }
  }) => Promise<{ data: unknown[] }>
}

/** The only fields the credential check reads. */
export const CREDENTIAL_FIELDS = [
  "id",
  "display_id",
  "created_at",
  "is_draft_order",
]

/**
 * Finds the order a confirmation cookie opens, or `undefined` for every
 * failure (the route turns them all into the same 404). The cheap checks run
 * first: a missing cookie or one whose id part is not `:order_id` costs no
 * database read. A light read (`CREDENTIAL_FIELDS`) then verifies the exact
 * `<number>.<id>` credential and the one-hour window, and only after that
 * passes are the caller's `fields` loaded.
 */
export const findConfirmedOrder = async (
  query: ConfirmationQuery,
  orderId: string,
  cookie: unknown,
  now: Date = new Date(),
  fields: string[] = ORDER_VIEW_FIELDS,
): Promise<OrderViewRecord | undefined> => {
  if (typeof cookie !== "string" || !cookie.endsWith(`.${orderId}`)) {
    return undefined
  }

  const {
    data: [light],
  } = await query.graph({
    entity: "order",
    fields: CREDENTIAL_FIELDS,
    filters: { id: orderId },
  })
  const candidate = light as
    | Pick<
        OrderViewRecord,
        "id" | "display_id" | "created_at" | "is_draft_order"
      >
    | undefined
  if (
    !candidate ||
    candidate.is_draft_order ||
    !isConfirmationCredential(
      cookie,
      formatOrderNumber(Number(candidate.display_id), candidate.created_at),
      candidate.id,
    ) ||
    !isWithinConfirmationWindow(candidate.created_at, now)
  ) {
    return undefined
  }

  const {
    data: [full],
  } = await query.graph({
    entity: "order",
    fields,
    filters: { id: orderId },
  })
  return full as unknown as OrderViewRecord | undefined
}
