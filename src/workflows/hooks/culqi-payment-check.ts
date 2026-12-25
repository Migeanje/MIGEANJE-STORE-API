import type { Logger, RemoteQueryFunction } from "@medusajs/framework/types"
import {
  BigNumber,
  MathBN,
  MedusaError,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"

/**
 * The payment check of `completeCartWorkflow` (ADR 0009 M14, L42 D-g). The
 * workflow authorizes the session's own amount without comparing it to the
 * cart, so a Culqi session must match the cart before the order exists.
 *
 * The session `data` it reads, written by the provider and by the storefront's
 * client-data update: `amount_cents` (integer), `currency_code` (lowercase),
 * `payment_collection_id`, `client.email`.
 */

const CULQI_PROVIDER_ID = "pp_culqi_culqi"

/** Minor units per major unit. A currency not listed here never matches. */
const MINOR_UNITS: Record<string, number> = { pen: 100 }

// The statuses core's `validateCartPaymentsStep` processes. It authorizes the
// first session that has one of them.
const PROCESSABLE: string[] = [
  PaymentSessionStatus.PENDING,
  PaymentSessionStatus.REQUIRES_MORE,
  PaymentSessionStatus.AUTHORIZED,
  PaymentSessionStatus.CAPTURED,
  PaymentSessionStatus.PENDING_AUTHORIZATION,
]

const AUTHORIZED: string[] = [
  PaymentSessionStatus.AUTHORIZED,
  PaymentSessionStatus.CAPTURED,
]

type Session = {
  provider_id?: string
  status?: string
  data?: Record<string, unknown> | null
}

/** The fields of the hook's `cart` (core's `completeCartFields`) read here. */
export type CheckedCart = {
  id?: string
  email?: string | null
  currency_code?: string
  total?: unknown
  payment_collection?: {
    id?: string
    payment_sessions?: Array<Session | null | undefined> | null
  } | null
}

const culqiSessionOf = (cart: CheckedCart): Session | null => {
  const active = cart.payment_collection?.payment_sessions?.find((session) =>
    PROCESSABLE.includes(session?.status as string),
  )
  return active?.provider_id === CULQI_PROVIDER_ID ? active : null
}

const normalizeEmail = (value: unknown): string =>
  typeof value === "string" ? value.trim().toLowerCase() : ""

const amountMatches = (cart: CheckedCart, cents: unknown): boolean => {
  const factor = MINOR_UNITS[cart.currency_code ?? ""]
  if (!factor || cart.total === null || cart.total === undefined) {
    return false
  }
  if (typeof cents !== "number" || !Number.isSafeInteger(cents)) {
    return false
  }
  // Medusa's 20-digit decimal form, the one it persists for amounts.
  const total = new BigNumber(cart.total as BigNumber).raw?.value as string
  return MathBN.eq(MathBN.mult(total, factor), cents)
}

/** Throws unless the cart's active Culqi session matches the cart. */
export const assertCulqiSessionMatchesCart = (cart: CheckedCart): void => {
  const session = culqiSessionOf(cart)
  if (!session) {
    return
  }
  const data = session.data ?? {}
  const collectionId = cart.payment_collection?.id
  const email = normalizeEmail(cart.email)
  const client = data.client as { email?: unknown } | null | undefined
  const matches =
    amountMatches(cart, data.amount_cents) &&
    data.currency_code === cart.currency_code &&
    !!collectionId &&
    data.payment_collection_id === collectionId &&
    email !== "" &&
    normalizeEmail(client?.email) === email
  if (!matches) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "The payment session does not match the cart",
    )
  }
}

const throwUnderReview = (): never => {
  throw new MedusaError(
    MedusaError.Types.NOT_ALLOWED,
    "The payment of this cart is under review",
  )
}

/**
 * An authorized session without an order means an earlier completion failed
 * after the charge, and its refund did not confirm either. Core would place an
 * order on that payment without asking Culqi, and the money may already be
 * back with the customer.
 *
 * Also runs when a completed cart is completed again. A paid order passes, so
 * core returns that same order; an order without a payment (a crash between
 * the order and the authorization) is refused instead of reported as success.
 */
export const checkCulqiPayment = async (
  cart: CheckedCart,
  query: Pick<RemoteQueryFunction, "graph">,
  logger?: Pick<Logger, "error">,
): Promise<void> => {
  const session = culqiSessionOf(cart)
  if (!session) {
    return
  }
  const {
    data: [link],
  } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cart.id },
  })
  if (!link?.order_id) {
    if (AUTHORIZED.includes(session.status as string)) {
      // The owner settles it by hand: say which payment.
      logger?.error(
        `culqi_payment_under_review ${JSON.stringify({
          cart_id: cart.id,
          payment_collection_id: cart.payment_collection?.id,
        })}`,
      )
      throwUnderReview()
    }
    assertCulqiSessionMatchesCart(cart)
    return
  }
  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "payment_collections.payments.id",
      "payment_collections.payments.canceled_at",
    ],
    filters: { id: link.order_id },
  })
  // A payment record exists only once it was authorized or captured.
  const paid = (
    order as {
      payment_collections?: Array<{
        payments?: Array<{ canceled_at?: unknown } | null> | null
      } | null>
    }
  )?.payment_collections?.some((collection) =>
    collection?.payments?.some((payment) => payment && !payment.canceled_at),
  )
  if (!paid) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "The order of this cart has no authorized or captured payment",
    )
  }
}
