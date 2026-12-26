/**
 * Reads Culqi and the store, writes the daily payment report and sends it. It
 * writes nothing at either (ADR 0009, M20).
 */
import type { Logger, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { culqiClientOptions } from "../../config/culqi"
import { sendAdminAlert } from "../../lib/admin-alert"
import { type CulqiClient, createCulqiClient } from "../../lib/culqi/client"
import { classify } from "../../lib/payment-report/classify"
import {
  readChargesById,
  readPaidCharges,
  readRecentCharges,
  readRefunds,
} from "../../lib/payment-report/culqi-reads"
import {
  type CanceledCharge,
  CHARGE_WINDOW_MS,
  type Checkout,
  type Facts,
  HISTORY_MS,
  type Problem,
  type ReportCharge,
} from "../../lib/payment-report/facts"
import { writeFailure, writeReport } from "../../lib/payment-report/message"
import {
  type Query,
  readCanceled,
  readCheckouts,
  readPayments,
  type StorePayment,
} from "./medusa-reads"

async function collect(
  client: CulqiClient,
  query: Query,
  logger: Pick<Logger, "error">,
  now: number,
): Promise<Facts> {
  const recent = await readRecentCharges(client, now)
  const refunds = await readRefunds(client, now)
  const problems: Problem[] = [...recent.problems, ...refunds.problems]

  const unreadStore = (error: unknown) => {
    logger.error(
      `payment_report_store_read_failed: ${(error as Error).message}`,
    )
    problems.push({ code: "orders_unread" })
  }

  let canceled: CanceledCharge[] = []
  try {
    const found = await readCanceled(query, new Date(now - HISTORY_MS))
    canceled = found.canceled
    if (found.truncated) problems.push({ code: "orders_limit" })
  } catch (error) {
    unreadStore(error)
  }

  // The reverse check: every charge the store was paid with must exist at
  // Culqi. An empty list from a wrong account would otherwise look fine.
  const sinceMs = now - CHARGE_WINDOW_MS
  let payments: StorePayment[] = []
  try {
    const found = await readPayments(query, new Date(sinceMs))
    payments = found.payments
    if (found.truncated) problems.push({ code: "payments_limit" })
  } catch (error) {
    logger.error(
      `payment_report_store_read_failed: ${(error as Error).message}`,
    )
    problems.push({ code: "payments_unread" })
  }

  const paid = new Map(payments.map((payment) => [payment.chargeId, payment]))
  const listed = new Set(
    [...recent.charges, ...recent.unmarked].map((charge) => charge.id),
  )
  const byId = await readPaidCharges(
    client,
    [...paid.keys()].filter((id) => !listed.has(id)),
  )
  problems.push(...byId.problems)

  // Without metadata, the payment that holds a charge says whose it is.
  const unmarked = recent.unmarked.filter((charge) => !paid.has(charge.id))
  const noMetadata = [...recent.unmarked, ...byId.charges].filter(
    (charge) =>
      paid.has(charge.id) && !charge.sessionId && !charge.collectionId,
  )
  const claimed = (charge: ReportCharge): ReportCharge =>
    noMetadata.includes(charge)
      ? { ...charge, collectionId: paid.get(charge.id)?.collectionId }
      : charge
  const window = [
    ...recent.charges,
    ...recent.unmarked.filter((charge) => paid.has(charge.id)).map(claimed),
    ...byId.charges.filter((c) => c.createdAt >= sinceMs).map(claimed),
  ]
  const olderPaid = byId.charges
    .filter((charge) => charge.createdAt < sinceMs)
    .map(claimed)

  // What a canceled order or an open refund names, not read yet.
  const read = new Set([
    ...[...window, ...olderPaid].map((charge) => charge.id),
    ...byId.absent,
    ...byId.problems.map((problem) => problem.id),
  ])
  const named = [
    ...canceled.map((entry) => entry.chargeId),
    ...refunds.refunds
      .filter((refund) => refund.status !== "completa")
      .map((refund) => refund.chargeId),
  ]
  const older = await readChargesById(
    client,
    [...new Set(named)].filter((id) => !read.has(id)),
  )
  problems.push(...older.problems)
  const olderCharges = [...olderPaid, ...older.charges]

  const missing = byId.absent.flatMap((id) => paid.get(id) ?? [])
  let checkouts = new Map<string, Checkout>()
  // A missing charge is looked up by its payment, for the order number.
  const sought = [
    ...window,
    ...olderCharges,
    ...missing.map(({ chargeId, collectionId }) => ({
      id: chargeId,
      collectionId,
    })),
  ]
  try {
    if (sought.length) checkouts = await readCheckouts(query, sought)
  } catch (error) {
    unreadStore(error)
  }

  return {
    now,
    charges: window,
    olderCharges,
    unmarked: unmarked.length,
    refunds: refunds.refunds,
    checkouts,
    canceled,
    missing,
    noMetadata: noMetadata.length,
    problems,
  }
}

/** Does nothing without a Culqi provider. */
export async function runPaymentReport(
  container: MedusaContainer,
  { now = Date.now() }: { now?: number } = {},
): Promise<void> {
  const options = culqiClientOptions(process.env)
  if (!options) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  let text: string
  try {
    const facts = await collect(
      createCulqiClient(options),
      container.resolve(ContainerRegistrationKeys.QUERY),
      logger,
      now,
    )
    text = writeReport(classify(facts), now)
  } catch (error) {
    logger.error(`payment_report_failed: ${(error as Error).message}`)
    text = writeFailure(now)
  }

  try {
    await sendAdminAlert(container, { text })
  } catch (error) {
    logger.error(
      "payment_report_not_sent: check the Culqi charges in the CulqiPanel",
    )
    throw error
  }
}
