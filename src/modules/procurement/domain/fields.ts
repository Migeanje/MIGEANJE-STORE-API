import { ProcurementRuleError } from "./errors"

/** Text PostgreSQL can store: not blank and without a NUL. Trimmed. */
export const requiredText = (field: string, value: unknown): string => {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text || text.includes("\u0000")) {
    throw new ProcurementRuleError(`${field} must be text`)
  }
  return text
}

export const optionalText = (field: string, value: unknown): string | null =>
  value === null || value === undefined ? null : requiredText(field, value)

export const integerAtLeast = (
  field: string,
  value: unknown,
  min: number,
): number => {
  if (!Number.isSafeInteger(value) || (value as number) < min) {
    throw new ProcurementRuleError(`${field} must be an integer >= ${min}`)
  }
  return value as number
}

/** An optional positive amount and its lowercase currency, set together. */
export const optionalMoney = (
  field: string,
  amount: unknown,
  currency: unknown,
): { amount: number | null; currency: string | null } => {
  const hasAmount = amount !== null && amount !== undefined
  const hasCurrency = currency !== null && currency !== undefined
  if (hasAmount !== hasCurrency) {
    throw new ProcurementRuleError(`${field} and its currency go together`)
  }
  if (!hasAmount) return { amount: null, currency: null }
  if (!Number.isFinite(amount) || (amount as number) <= 0) {
    throw new ProcurementRuleError(`${field} must be greater than 0`)
  }
  if (typeof currency !== "string" || !/^[a-z]{3}$/.test(currency)) {
    throw new ProcurementRuleError(
      `The currency of ${field} must be a lowercase code`,
    )
  }
  return { amount: amount as number, currency }
}
