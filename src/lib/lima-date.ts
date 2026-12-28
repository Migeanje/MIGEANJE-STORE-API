import { MedusaError } from "@medusajs/framework/utils"

export const LIMA_TIME_ZONE = "America/Lima"

const limaDateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: LIMA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/** The calendar date in Lima of an instant, e.g. "2026-10-03". */
export function limaDate(instant: Date): string {
  if (Number.isNaN(instant.getTime())) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Expected a valid instant",
    )
  }
  const parts: Record<string, string> = {}
  for (const { type, value } of limaDateFormat.formatToParts(instant)) {
    parts[type] = value
  }
  return `${parts.year}-${parts.month}-${parts.day}`
}
