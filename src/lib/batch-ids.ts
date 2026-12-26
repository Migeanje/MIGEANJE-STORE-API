import { MedusaError } from "@medusajs/framework/utils"

export const MAX_BATCH_IDS = 200

const reject = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

/**
 * The ids of a batch store route. Express parses `x[]=a`, repeated `x=a` and a
 * single `x=a` into an array or a string; its `arrayLimit` (1000) is above
 * `MAX_BATCH_IDS`, and a longer list arrives as an object, which is rejected.
 */
export const parseBatchIds = (
  query: Record<string, unknown>,
  name: string,
): string[] => {
  const raw = query[name]
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw === undefined
      ? []
      : [raw]
  // PostgreSQL text cannot hold a NUL byte: the query would answer 500.
  const isId = (id: unknown): id is string =>
    typeof id === "string" && id.trim() !== "" && !id.includes("\u0000")
  if (list.length === 0 || !list.every(isId)) {
    return reject(`${name} must hold one or more ids`)
  }
  const ids = [...new Set(list as string[])]
  if (ids.length > MAX_BATCH_IDS) {
    return reject(`${name} accepts at most ${MAX_BATCH_IDS} ids`)
  }
  return ids
}
