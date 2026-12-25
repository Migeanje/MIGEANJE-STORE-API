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
/** Far longer than Medusa takes to save what a refund returned. */
const RECENT_MS = 10_000
/** A copy read this soon after a refund may predate its record. */
const SAVING_MS = 1_000

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
}

const unconfirmed = () =>
  fail("Culqi refund unconfirmed: check it in the CulqiPanel, then retry")

const rejected = () => fail("Culqi rejected the refund")

const tooMuch = () => fail("The refund is above what is left to refund")

const busy = () =>
  fail("A refund of this charge was just made: retry in a few seconds")

/**
 * One refund at a time per charge, in this process. Medusa hands each request
 * its own copy of the payment data and saves whole copies, so an overlapping
 * request would erase the other's record. The next refund would then take that
 * one for a refund whose answer was lost, and send nothing.
 *
 * An overlapping request waits its turn, then works on its copy plus the
 * refunds made meanwhile. It is never refused for overlapping: Medusa cancels
 * an order even when its refund fails, and the customer would lose the money.
 */
export class RefundGate {
  private readonly turns = new Map<string, Promise<unknown>>()
  private readonly recent = new Map<
    string,
    { at: number; refunds: RecordedRefund[] }
  >()

  async run(
    chargeId: string,
    recorded: RecordedRefund[],
    action: (recorded: RecordedRefund[]) => Promise<Record<string, unknown>>,
    { returnsAll = false } = {},
  ) {
    const arrivedAt = Date.now()
    const previous = this.turns.get(chargeId) ?? Promise.resolve()
    const turn = previous.then(async () => {
      const data = await action(
        this.complete(chargeId, recorded, returnsAll ? 0 : arrivedAt),
      )
      const refunds = ownedData(data).refunds ?? []
      this.recent.set(chargeId, { at: Date.now(), refunds })
      return data
    })
    const settled = turn.catch(() => undefined)
    this.turns.set(chargeId, settled)
    try {
      return await turn
    } finally {
      if (this.turns.get(chargeId) === settled) this.turns.delete(chargeId)
    }
  }

  /** The caller's copy plus the refunds made after it was read. */
  private complete(
    chargeId: string,
    recorded: RecordedRefund[],
    arrivedAt: number,
  ) {
    const now = Date.now()
    for (const [id, { at }] of this.recent) {
      if (now - at > RECENT_MS) this.recent.delete(id)
    }
    const last = this.recent.get(chargeId)
    const known = new Set(recorded.map((refund) => refund.id))
    const missing = last?.refunds.filter((refund) => !known.has(refund.id))
    if (!last || !missing?.length) return recorded
    // A cancel (arrivedAt 0) returns what is left, whatever its copy lacks.
    // Not an overlap: Medusa may have failed to save it. Do not guess.
    if (arrivedAt > last.at + SAVING_MS) return busy()
    return [...recorded, ...missing]
  }
}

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
  gate: RefundGate,
  data: Record<string, unknown>,
  amountCents: number,
) {
  const { charge_id, refunds, amount_cents, canceled_cents } = ownedData(data)
  const recorded = refunds ?? []
  if (amountCents <= 0) return fail("A refund needs a positive amount")
  // A failed completion cancels and then refunds: the cancel already returned
  // this money, so there is nothing to send.
  if (canceled_cents && amountCents <= canceled_cents) {
    return { ...data, canceled_cents: canceled_cents - amountCents }
  }
  // Medusa accepts a céntimo above what is left. Culqi is asked only when a
  // pending refund may have been rejected since.
  const settledAll = recorded.every((refund) => refund.status !== "pendiente")
  if (
    amount_cents &&
    settledAll &&
    amountCents > amount_cents - taken(recorded)
  ) {
    return tooMuch()
  }
  if (!charge_id) return fail("There is no Culqi charge to refund")
  return gate.run(charge_id, recorded, (current) =>
    sendRefund(client, data, charge_id, current, amountCents),
  )
}

async function sendRefund(
  client: CulqiClient,
  data: Record<string, unknown>,
  chargeId: string,
  recorded: RecordedRefund[],
  amountCents: number,
) {
  const state = await readState(client, chargeId, recorded)
  // A refund Culqi holds and we do not is one whose answer was lost.
  const lost = state.unrecorded.find((item) => item.amount === amountCents)
  if (lost) {
    if (lost.status === "unknown") return unconfirmed()
    return settled(data, state.charge, [...state.known, record(lost)])
  }
  if (state.unlisted) return unconfirmed()
  const returned = taken([...state.known, ...state.unrecorded.map(record)])
  if (amountCents > state.charge.amount - returned) return tooMuch()
  const sent = await send(client, chargeId, amountCents, state.seen)
  return settled(data, state.charge, [...state.known, sent])
}

export async function cancel(
  client: CulqiClient,
  gate: RefundGate,
  data: Record<string, unknown>,
) {
  const { charge_id, refunds } = ownedData(data)
  if (!charge_id) return data
  const recorded = refunds ?? []
  return gate.run(
    charge_id,
    recorded,
    (current) => sendCancel(client, data, charge_id, current),
    { returnsAll: true },
  )
}

async function sendCancel(
  client: CulqiClient,
  data: Record<string, unknown>,
  chargeId: string,
  recorded: RecordedRefund[],
) {
  const { canceled_cents } = ownedData(data)
  const state = await readState(client, chargeId, recorded)
  if (state.unlisted) return unconfirmed()
  if (state.unrecorded.some((item) => item.status === "unknown")) {
    return unconfirmed()
  }
  const all = [...state.known, ...state.unrecorded.map(record)]
  const left = state.charge.amount - taken(all)
  if (left > 0) {
    all.push(await send(client, chargeId, left, state.seen))
  }
  // What this cancel returned beyond the refunds already recorded.
  const covered = state.charge.amount - taken(state.known)
  return {
    ...settled(data, state.charge, all),
    canceled_cents: (canceled_cents ?? 0) + covered,
  }
}
