// A check that yields NULL passes, so nullable columns need no IS NULL branch.
// The patterns avoid `?`, which the migration runner reads as a placeholder.
export const matches = (column: string, pattern: string) =>
  `${column} ~ '${pattern}'`
export const notBlank = (column: string) => `btrim(${column}) <> ''`
export const together = (first: string, second: string) =>
  `(${first} IS NULL) = (${second} IS NULL)`
export const CURRENCY_PATTERN = "^[a-z]{3}$"

export const named = (table: string, checks: Record<string, string>) =>
  Object.entries(checks).map(([name, expression]) => ({
    name: `${table}_${name}`,
    expression,
  }))
