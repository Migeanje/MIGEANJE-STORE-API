/**
 * Settles the payments that stay unknown with no charge at Culqi (ADR 0005, F3c
 * amendment). It never charges and never refunds: all it can do to money is let
 * the customer pay again, so anything unclear stays unknown.
 */
import { setTimeout } from "node:timers/promises"
import type { Logger, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { deletePaymentSessionsWorkflow } from "@medusajs/medusa/core-flows"
import { culqiClientOptions } from "../../config/culqi"
import { storefrontBaseUrl } from "../../config/notification"
import {
  paymentPendingEmail,
  paymentSettledEmail,
} from "../../emails/payment-emails"
import { type CulqiClient, createCulqiClient } from "../../lib/culqi"
import { sendCustomerEmail } from "../../lib/customer-email"
import { alertOncePerSession } from "../../lib/payment-alerts/alerts"
import {
  type AlertedPayment,
  emailFailedAlert,
  foundChargeAlert,
  searchFailingAlert,
} from "../../lib/payment-alerts/message"
import { searchCheckoutCharge } from "../../modules/culqi-payment/charge-search"
import { collectionCreatedAt } from "../../modules/culqi-payment/collection-time"
import {
  type Query,
  readUnknownPayment,
  readUnknownSessionIds,
  type UnknownPayment,
} from "./reads"

export const PENDING_EMAIL_AFTER_MS = 2 * 60_000
/**
 * How long Culqi may take to list a charge is not verified (S5): check this in
 * the sandbox before live keys.
 */
export const SETTLE_AFTER_MS = 15 * 60_000
const SEARCH_ALERT_AFTER_MS = 60 * 60_000
const LOOKBACK_MS = 30 * 24 * 60 * 60_000
// A completion holds the lock: the next run will find out how it ended.
const LOCK_TIMEOUT_SECONDS = 1
/** Core's `acquireLockStep` tries a taken lock again every 300 ms. */
const LET_COMPLETION_IN_MS = 500

/** When each session's search began to fail, in this process. */
const failingSince = new Map<string, number>()

type Deps = {
  container: MedusaContainer
  client: CulqiClient
  query: Query
  logger: Logger
  now: number
}

/** What is left to do once the lock is released. */
type Outcome =
  | { kind: "settled"; payment: UnknownPayment }
  | {
      kind: "kept"
      payment: UnknownPayment
      alert?: "found" | "search_failing"
      chargeId?: string
    }

const alerted = ({ sessionId, data }: UnknownPayment): AlertedPayment => ({
  sessionId,
  amountCents: data.amount_cents,
  chargeId: data.charge_id,
})

const attemptedAt = ({ data, updatedAt }: UnknownPayment) =>
  data.attempted_at ?? data.unknown_since ?? updatedAt

/** Unchanged since the search began: no newer attempt and no charge. */
const sameAttempt = (before: UnknownPayment, after: UnknownPayment) =>
  before.data.attempted_at === after.data.attempted_at &&
  before.data.unknown_since === after.data.unknown_since &&
  before.data.charge_id === after.data.charge_id

const failedSearch = (
  { now }: Pick<Deps, "now">,
  sessionId: string,
): boolean => {
  const since = failingSince.get(sessionId) ?? now
  failingSince.set(sessionId, since)
  return now - since >= SEARCH_ALERT_AFTER_MS
}

/** Runs under the cart lock that `complete` takes. */
async function decide(
  deps: Deps,
  sessionId: string,
): Promise<Outcome | undefined> {
  const { container, client, query, logger, now } = deps
  const payment = await readUnknownPayment(query, sessionId)
  if (!payment) return undefined
  const { data } = payment
  const age = now - attemptedAt(payment)
  if (age < PENDING_EMAIL_AFTER_MS) return undefined
  const kept: Outcome = { kind: "kept", payment }
  if (age < SETTLE_AFTER_MS) return kept

  const amountCents = data.amount_cents
  const currency = data.currency_code
  const paymentCollectionId = data.payment_collection_id
  // Without all of this a search could miss the charge.
  if (
    data.charge_id ||
    !amountCents ||
    !currency ||
    !paymentCollectionId ||
    collectionCreatedAt(paymentCollectionId, Date.now()) === undefined
  ) {
    return { ...kept, alert: "found" }
  }

  const found = await searchCheckoutCharge(client, {
    email: payment.chargeEmail ?? payment.email ?? "",
    sessionId,
    paymentCollectionId,
    amountCents,
    currency,
    unknownSince: data.unknown_since ?? undefined,
    deniedChargeIds: data.denied_charge_ids ?? undefined,
  })
  if (found.kind === "failed") {
    logger.warn(
      `settle_unknown_payment_search_failed ${JSON.stringify({ session_id: sessionId, reason: found.reason })}`,
    )
    return failedSearch(deps, sessionId)
      ? { ...kept, alert: "search_failing" }
      : kept
  }
  failingSince.delete(sessionId)
  if (found.kind !== "none") {
    return {
      ...kept,
      alert: "found",
      chargeId: found.kind === "adopt" ? found.charge.id : undefined,
    }
  }

  // A client data update takes no lock: read once more before deleting.
  const latest = await readUnknownPayment(query, sessionId)
  if (!latest || !sameAttempt(payment, latest)) return undefined
  await deletePaymentSessionsWorkflow(container).run({
    input: { ids: [sessionId] },
  })
  logger.info(
    `payment_session_settled ${JSON.stringify({
      session_id: sessionId,
      cart_id: payment.cartId,
      payment_collection_id: paymentCollectionId,
      amount_cents: amountCents,
      currency_code: currency,
      age_seconds: Math.round(age / 1000),
    })}`,
  )
  return { kind: "settled", payment: latest }
}

/** A failure is logged without its message, which can quote the address. */
async function email(
  { container, logger }: Deps,
  { sessionId, email: to }: UnknownPayment,
  kind: "pending" | "settled",
): Promise<boolean> {
  if (!to) return true
  const template = `payment-${kind}`
  try {
    const content =
      kind === "pending"
        ? await paymentPendingEmail()
        : await paymentSettledEmail({
            baseUrl: storefrontBaseUrl(process.env),
          })
    await sendCustomerEmail(container, {
      to,
      template,
      ...content,
      data: {},
      idempotency_key: `${template}/${sessionId}`,
      resource_id: sessionId,
      resource_type: "payment_session",
    })
    return true
  } catch (error) {
    logger.error(
      `payment_email_not_sent ${JSON.stringify({ session_id: sessionId, template, error: (error as Error).name })}`,
    )
    return false
  }
}

async function report(deps: Deps, outcome: Outcome): Promise<void> {
  const { container } = deps
  const { payment } = outcome
  const { sessionId } = payment
  if (outcome.kind === "settled") {
    if (!(await email(deps, payment, "settled"))) {
      await alertOncePerSession(
        container,
        `payment-settled-email:${sessionId}`,
        emailFailedAlert(alerted(payment)),
      )
    }
    return
  }
  if (outcome.alert) {
    const write =
      outcome.alert === "found" ? foundChargeAlert : searchFailingAlert
    const about = alerted(payment)
    await alertOncePerSession(
      container,
      `payment-unknown:${outcome.alert}:${sessionId}`,
      write({ ...about, chargeId: outcome.chargeId ?? about.chargeId }),
    )
  }
  await email(deps, payment, "pending")
}

/** Runs `work` under the cart's lock; `undefined` when it cannot be taken. */
async function underCartLock<T>(
  { container, logger }: Deps,
  { cartId, sessionId }: UnknownPayment,
  work: () => Promise<T>,
): Promise<T | undefined> {
  let locked = false
  try {
    return await container.resolve(Modules.LOCKING).execute(
      // The key `completeCartWorkflow` locks.
      cartId,
      () => {
        locked = true
        return work()
      },
      { timeout: LOCK_TIMEOUT_SECONDS },
    )
  } catch (error) {
    if (locked) throw error
    logger.warn(
      `settle_unknown_payment_not_locked ${JSON.stringify({ session_id: sessionId, error: (error as Error).message })}`,
    )
    return undefined
  }
}

async function settle(deps: Deps, sessionId: string): Promise<void> {
  // The first read only says which cart to lock.
  const payment = await readUnknownPayment(deps.query, sessionId)
  if (!payment) return
  const outcome = await underCartLock(deps, payment, () =>
    decide(deps, sessionId),
  )
  if (!outcome) return
  if (outcome.kind === "kept") {
    // A completion that waited for the lock may place the order now: let it in
    // first, then tell only of what is still unknown.
    await setTimeout(LET_COMPLETION_IN_MS)
    const still = await underCartLock(deps, payment, () =>
      readUnknownPayment(deps.query, sessionId),
    )
    if (!still) return
  }
  await report(deps, outcome)
}

/** Does nothing without a Culqi provider. */
export async function settleUnknownPayments(
  container: MedusaContainer,
  { now = Date.now() }: { now?: number } = {},
): Promise<void> {
  const options = culqiClientOptions(process.env)
  if (!options) return
  const deps: Deps = {
    container,
    client: createCulqiClient(options),
    query: container.resolve(ContainerRegistrationKeys.QUERY),
    logger: container.resolve(ContainerRegistrationKeys.LOGGER),
    now,
  }
  const ids = await readUnknownSessionIds(
    deps.query,
    new Date(now - LOOKBACK_MS),
  )
  for (const sessionId of ids) {
    try {
      await settle(deps, sessionId)
    } catch (error) {
      deps.logger.error(
        `settle_unknown_payment_failed ${JSON.stringify({ session_id: sessionId, error: (error as Error).message })}`,
      )
      if (failedSearch(deps, sessionId)) {
        await alertOncePerSession(
          container,
          `payment-unknown:search_failing:${sessionId}`,
          searchFailingAlert({ sessionId }),
        )
      }
    }
  }
}
