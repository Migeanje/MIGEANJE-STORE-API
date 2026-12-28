/** A person's (10) or a company's (20) RUC: 11 digits. */
export const RUC_PATTERN = "^(10|20)[0-9]{9}$"

const WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]

/** An 11-digit RUC of a person or company with its check digit. */
export const isValidRuc = (ruc: string): boolean => {
  if (!new RegExp(RUC_PATTERN).test(ruc)) return false
  const sum = WEIGHTS.reduce(
    (total, weight, index) => total + weight * Number(ruc[index]),
    0,
  )
  // Modulo 11: a remainder of 10 stands for 0 and one of 11 for 1.
  const check = (11 - (sum % 11)) % 10
  return check === Number(ruc[10])
}
