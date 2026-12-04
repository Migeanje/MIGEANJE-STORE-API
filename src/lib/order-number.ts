import { MedusaError } from "@medusajs/framework/utils"

/**
 * The order number (ADR 0002): `MG-YYYY-NNNNNN`, derived and never stored.
 * `YYYY` is the year of `created_at` in America/Lima and `NNNNNN` is Medusa's
 * `display_id` padded with zeros. The guest tracking route, the status
 * projection (ADR 0003) and the order emails share these two functions.
 */

export const ORDER_NUMBER_TIME_ZONE = "America/Lima"

/** Largest `display_id` the six-digit format holds (ADR 0002, consequences). */
export const MAX_DISPLAY_ID = 999999

const ORDER_NUMBER_PATTERN = /^MG-(\d{4})-(\d{6})$/

const limaYearFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: ORDER_NUMBER_TIME_ZONE,
  year: "numeric",
})

/** The calendar year of `createdAt` in America/Lima. */
export const limaYearOf = (createdAt: Date | string): number => {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt)
  if (Number.isNaN(date.getTime())) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid order date: ${String(createdAt)}`,
    )
  }
  return Number(limaYearFormat.format(date))
}

/**
 * `MG-YYYY-NNNNNN` for an order. Throws when `display_id` is not a positive
 * integer or does not fit six digits: when `display_id` nears one million, the
 * format and the pattern must widen (ADR 0002).
 */
export const formatOrderNumber = (
  displayId: number,
  createdAt: Date | string,
): string => {
  if (!Number.isInteger(displayId) || displayId < 1) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid display_id: ${String(displayId)}`,
    )
  }
  if (displayId > MAX_DISPLAY_ID) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `display_id ${displayId} does not fit the MG-YYYY-NNNNNN format`,
    )
  }
  return `MG-${limaYearOf(createdAt)}-${String(displayId).padStart(6, "0")}`
}

/**
 * Strict parser: surrounding whitespace is trimmed, the rest must match
 * `MG-YYYY-NNNNNN` exactly. Lenient typing (lowercase, spaces, missing dashes)
 * is the storefront's `normalizeOrderNumber` job, not the backend's. `null`
 * for anything else, including `display_id` 0 (Medusa starts at 1).
 */
export const parseOrderNumber = (
  text: string,
): { year: number; displayId: number } | null => {
  if (typeof text !== "string") {
    return null
  }
  const match = ORDER_NUMBER_PATTERN.exec(text.trim())
  if (!match) {
    return null
  }
  const displayId = Number(match[2])
  if (displayId < 1) {
    return null
  }
  return { year: Number(match[1]), displayId }
}
