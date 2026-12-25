import {
  asEpochMs,
  asInteger,
  asObject,
  asString,
  type JsonObject,
} from "./read"

/** What the provider may keep from a Culqi charge. No email, token or card. */
export type CulqiCharge = {
  id: string
  createdAt?: number
  amount?: number
  /** Uppercase ISO code. */
  currency?: string
  amountRefunded?: number
  /** Absent when Culqi sent none or an empty object. */
  metadata?: Record<string, unknown>
}

/** An empty object is no metadata. */
export function readMetadata(body: unknown): JsonObject | undefined {
  const metadata = asObject(asObject(body)?.metadata)
  return metadata && Object.keys(metadata).length > 0 ? metadata : undefined
}

export function readCharge(body: unknown): CulqiCharge | undefined {
  const charge = asObject(body)
  const id = asString(charge?.id)
  if (charge?.object !== "charge" || !id?.startsWith("chr_")) return undefined
  return {
    id,
    createdAt: asEpochMs(charge.creation_date),
    amount: asInteger(charge.amount),
    currency: asString(charge.currency_code)?.toUpperCase(),
    amountRefunded: asInteger(charge.amount_refunded),
    metadata: readMetadata(charge),
  }
}

/** D-d: an approved, captured sale. `paid` is ignored. */
export function isApprovedCharge(body: unknown): boolean {
  const charge = asObject(body)
  return (
    readCharge(body) !== undefined &&
    charge?.capture === true &&
    asObject(charge.outcome)?.type === "venta_exitosa"
  )
}

/** Only an explicit denial counts: anything unclear may hold the money. */
export function isDeniedCharge(body: unknown): boolean {
  const item = asObject(body)
  const outcome = asObject(item?.outcome)
  if (outcome?.type === "venta_exitosa") return false
  return (
    outcome?.code === "card_declined" ||
    (item?.object === "error" && item.type === "card_error")
  )
}
