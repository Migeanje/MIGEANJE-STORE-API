/**
 * Refund and cancel (ADR 0005 decisions 11 and 12, design D-f). Both read
 * Culqi before sending, so money already returned is never returned again.
 */
import { MedusaError } from "@medusajs/framework/utils"
import {
  type CulqiCharge,
  type CulqiClient,
  type CulqiRefund,
  classifyRefundAnswer,
  findRefunds,
  readCharge,
} from "../../lib/culqi"
import { ownedData, type RecordedRefund } from "./session"

const BUDGET_MS = 15_000

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
}

const unconfirmed = () =>
  fail("Culqi refund unconfirmed: check it in the CulqiPanel, then retry")

const rejected = () => fail("Culqi rejected the refund")

const sum = (refunds: { amount_cents: number }[]) =>
  refunds.reduce((total, refund) => total + refund.amount_cents, 0)

/** Every refund that moved, or may still move, money. */
const taken = (refunds: RecordedRefund[]) =>
  sum(refunds.filter((refund) => refund.status !== "rechazado"))

const record = ({ id, amount, status }: CulqiRefund): RecordedRefund => ({
  id,
  amount_cents: amount,
  status,
})

async function readState(
  client: CulqiClient,
  chargeId: string,
  recorded: RecordedRefund[],
) {
  const signal = AbortSignal.timeout(BUDGET_MS)
  const answer = await client.getCharge(chargeId, { signal })
  const charge =
    answer.kind === "response" && answer.status === 200
      ? readCharge(answer.body)
      : undefined
  if (charge?.id !== chargeId || charge.amount === undefined) {
    return fail("Culqi charge unreadable: no refund was sent")
  }
  const search = await findRefunds(client, {
    chargeId,
    sinceMs: charge.createdAt,
    signal,
  })
  if (search.kind === "failed") {
    return fail("Culqi refunds unreadable: no refund was sent")
  }
  const listed = new Map(search.refunds.map((refund) => [refund.id, refund]))
  // Culqi's status is newer than ours.
  const known = recorded.map((refund) => {
    const current = listed.get(refund.id)
    return current ? record(current) : refund
  })
  const ids = new Set(recorded.map((refund) => refund.id))
  const unrecorded = search.refunds.filter(
    (refund) => !ids.has(refund.id) && refund.status !== "rechazado",
  )
  const onCharge = charge.amountRefunded ?? 0
  const onList = taken([...known, ...unrecorded.map(record)])
  return {
    charge: charge as CulqiCharge & { amount: number },
    known,
    unrecorded,
    // The charge shows more than the list: something is not listed yet.
    unlisted: onCharge > onList,
    seen: new Set([...ids, ...listed.keys()]),
  }
}

/** One `POST /v2/refunds`, confirmed by at most one more read. */
async function send(
  client: CulqiClient,
  chargeId: string,
  amountCents: number,
  seen: Set<string>,
): Promise<RecordedRefund> {
  const outcome = classifyRefundAnswer(
    await client.createRefund({
      chargeId,
      amountCents,
      reason: "solicitud_comprador",
    }),
  )
  if (outcome.kind === "rejected") return rejected()

  let refund: CulqiRefund | undefined
  if (outcome.kind === "refund") {
    refund = outcome.refund
    if (refund.status === "unknown") {
      const again = classifyRefundAnswer(await client.getRefund(refund.id))
      refund = again.kind === "refund" ? again.refund : undefined
    }
  } else {
    const search = await findRefunds(client, {
      chargeId,
      signal: AbortSignal.timeout(BUDGET_MS),
      sinceMs: Date.now() - BUDGET_MS,
    })
    if (search.kind === "found") {
      refund = search.refunds.find(
        (item) => !seen.has(item.id) && item.amount === amountCents,
      )
    }
  }
  if (refund?.status === "rechazado") return rejected()
  if (!refund || refund.status === "unknown") return unconfirmed()
  return record(refund)
}

/** `charge_id` is cleared once completed refunds cover the charge. */
const settled = (
  data: Record<string, unknown>,
  charge: { amount: number },
  refunds: RecordedRefund[],
) => {
  const completed = sum(
    refunds.filter((refund) => refund.status === "completa"),
  )
  return {
    ...data,
    refunds,
    charge_id: completed >= charge.amount ? null : data.charge_id,
  }
}

export async function refund(
  client: CulqiClient,
  data: Record<string, unknown>,
  amountCents: number,
) {
  const { charge_id, refunds, amount_cents } = ownedData(data)
  const recorded = refunds ?? []
  // Already returned in full, by a cancel: nothing to send.
  const returned = !!amount_cents && taken(recorded) >= amount_cents
  if (returned) return data
  if (!charge_id) return fail("There is no Culqi charge to refund")
  if (amountCents <= 0) return fail("A refund needs a positive amount")

  const state = await readState(client, charge_id, recorded)
  // A refund Culqi holds and we do not is one whose answer was lost.
  const lost = state.unrecorded.find((item) => item.amount === amountCents)
  if (lost) {
    if (lost.status === "unknown") return unconfirmed()
    return settled(data, state.charge, [...state.known, record(lost)])
  }
  if (state.unlisted) return unconfirmed()
  const sent = await send(client, charge_id, amountCents, state.seen)
  return settled(data, state.charge, [...state.known, sent])
}

export async function cancel(
  client: CulqiClient,
  data: Record<string, unknown>,
) {
  const { charge_id, refunds } = ownedData(data)
  if (!charge_id) return data

  const state = await readState(client, charge_id, refunds ?? [])
  if (state.unlisted) return unconfirmed()
  if (state.unrecorded.some((item) => item.status === "unknown")) {
    return unconfirmed()
  }
  const all = [...state.known, ...state.unrecorded.map(record)]
  const left = state.charge.amount - taken(all)
  if (left > 0) {
    all.push(await send(client, charge_id, left, state.seen))
  }
  return settled(data, state.charge, all)
}
