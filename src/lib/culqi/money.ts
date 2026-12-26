/**
 * Medusa major units to Culqi integer céntimos (ADR 0001, ADR 0005 decision 5).
 * The decimal string is parsed; an amount is never multiplied as a float.
 */

export class CulqiAmountError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CulqiAmountError"
  }
}

const MIN_CHARGE_CENTIMOS = 100
const MAX_CHARGE_CENTIMOS = 9_999_900

// Trailing zeros past two decimals are exact; anything else is a fraction.
const EXACT_AMOUNT = /^(\d+)(?:\.(\d{1,2})0*)?$/

// Medusa's BigNumber and its raw `{ value }` keep the exact decimal string;
// its `numeric` is a float and is never read.
function decimalString(amount: unknown): string | undefined {
  if (typeof amount === "string") return amount
  if (typeof amount === "number") return String(amount)
  if (typeof amount !== "object" || amount === null) return undefined
  const { raw, value, toFixed } = amount as {
    raw?: { value?: unknown }
    value?: unknown
    toFixed?: unknown
  }
  const exact = raw?.value ?? value
  if (typeof exact === "string") return exact
  // bignumber.js: `toFixed()` never uses exponent notation.
  return typeof toFixed === "function"
    ? String(toFixed.call(amount))
    : undefined
}

/** Strict conversion with no minimum, for refunds. */
export function toCentimos(amount: unknown): number {
  const match = EXACT_AMOUNT.exec(decimalString(amount) ?? "")
  const centimos = match
    ? Number(`${match[1]}${(match[2] ?? "").padEnd(2, "0")}`)
    : Number.NaN
  if (!Number.isSafeInteger(centimos)) {
    throw new CulqiAmountError("Amount is not a whole number of céntimos")
  }
  return centimos
}

/** Strict conversion within the amounts Culqi can charge. */
export function toChargeCentimos(amount: unknown): number {
  const centimos = toCentimos(amount)
  if (centimos < MIN_CHARGE_CENTIMOS || centimos > MAX_CHARGE_CENTIMOS) {
    throw new CulqiAmountError("Amount is outside what Culqi can charge")
  }
  return centimos
}
