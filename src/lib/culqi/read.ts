/** Defensive readers for Culqi JSON: the documentation is not uniform. */

export type JsonObject = Record<string, unknown>

export const asObject = (value: unknown): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined

export const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined

/** A non-negative integer, also when Culqi sends it as a string. */
export function asInteger(value: unknown): number | undefined {
  const number =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value
  return Number.isSafeInteger(number) && (number as number) >= 0
    ? (number as number)
    : undefined
}

/**
 * A Culqi date in epoch milliseconds. The documentation shows both seconds and
 * milliseconds. Anything before 2001 is unreadable rather than "old": an old
 * date ends a lookup, so a nonsense one must not look old.
 */
export function asEpochMs(value: unknown): number | undefined {
  const number = asInteger(value)
  if (number === undefined || number < 1e9) return undefined
  return number < 1e11 ? number * 1000 : number
}
