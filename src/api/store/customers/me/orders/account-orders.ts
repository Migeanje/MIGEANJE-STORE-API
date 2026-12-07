import { MedusaError } from "@medusajs/framework/utils"

export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 50

const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message)

const integerParam = (value: unknown, name: string): number | undefined => {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw invalid(`${name} must be a non-negative integer`)
  }
  return Number(value)
}

/**
 * `limit` (1 to 50, default 20) and `offset` (default 0) of the account list.
 * The contract map defines no pagination for it, so this is the writer's
 * default; anything else answers 400.
 */
export const parsePage = (
  query: Record<string, unknown>,
): { limit: number; offset: number } => {
  const limit = integerParam(query.limit, "limit") ?? DEFAULT_PAGE_SIZE
  const offset = integerParam(query.offset, "offset") ?? 0
  if (limit < 1 || limit > MAX_PAGE_SIZE) {
    throw invalid(`limit must be between 1 and ${MAX_PAGE_SIZE}`)
  }
  return { limit, offset }
}

/**
 * The email as an `$ilike` pattern that matches only itself, ignoring case:
 * `\`, `%` and `_` are escaped so a `_` in the address is not a wildcard.
 */
export const buildEmailPattern = (email: string): string =>
  email.replace(/[\\%_]/g, (char) => `\\${char}`)
