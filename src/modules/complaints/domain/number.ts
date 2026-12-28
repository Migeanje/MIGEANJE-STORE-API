/** `000000012-2026`: the yearly correlative, then the Lima year. */
export const formatComplaintNumber = (year: number, sequence: number): string =>
  `${String(sequence).padStart(9, "0")}-${year}`

export const COMPLAINT_NUMBER_PATTERN = "^[0-9]{9}-[0-9]{4}$"
