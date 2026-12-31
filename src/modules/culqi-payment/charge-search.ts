/**
 * The search for a checkout's charge, shared by `authorize` and the job that
 * settles unknown payments, so both look equally far back.
 */
import {
  type CulqiClient,
  type LookupInput,
  type LookupResult,
  lookupCharge,
} from "../../lib/culqi"
import { collectionCreatedAt } from "./collection-time"

/** Culqi dates charges with its own clock. */
const CLOCK_MARGIN_MS = 5 * 60_000

const earliest = (...times: (number | undefined)[]) => {
  const known = times.filter((time) => time !== undefined)
  return known.length ? Math.min(...known) : undefined
}

export type CheckoutChargeSearch = Omit<LookupInput, "now" | "since"> & {
  /** The earliest time an unknown attempt may have charged (D-e). */
  unknownSince?: number
}

export function searchCheckoutCharge(
  client: CulqiClient,
  { unknownSince, ...input }: CheckoutChargeSearch,
): Promise<LookupResult> {
  // Survives a replaced session and a process that died before saving.
  const from = earliest(
    collectionCreatedAt(input.paymentCollectionId, Date.now()),
    unknownSince,
  )
  return lookupCharge(client, {
    ...input,
    now: new Date(),
    since: from === undefined ? undefined : new Date(from - CLOCK_MARGIN_MS),
  })
}
