import type { CulqiAnswer } from "./answers"
import { asObject, asString, type JsonObject } from "./read"

export const PAGE_SIZE = 50
/** The documented maximum, for the charge list. */
export const CHARGE_PAGE_SIZE = 100
export const MAX_PAGES = 5

// Two items of the same second may look swapped if one is dated in seconds.
const ORDER_TOLERANCE_MS = 1000

export type VisitResult = { createdAt?: number } | { failed: string }

/**
 * Walks a Culqi list, newest first, with `after`, until it ends or reaches
 * items older than `sinceMs`. Returns why it could not finish, or nothing when
 * every item since then was visited.
 *
 * The documentation contradicts itself on what `after` means, so a repeated or
 * out-of-order item fails the walk instead of ending it early.
 */
export async function walkNewestFirst(options: {
  list: (after: string | undefined) => Promise<CulqiAnswer>
  visit: (item: JsonObject) => Promise<VisitResult>
  sinceMs?: number
  maxPages?: number
  /** The `limit` that `list` asks for. */
  pageSize?: number
}): Promise<string | undefined> {
  const { list, visit, sinceMs } = options
  const { maxPages = MAX_PAGES, pageSize = PAGE_SIZE } = options
  const seen = new Set<string>()
  let newest = Number.POSITIVE_INFINITY
  let after: string | undefined

  for (let page = 0; page < maxPages; page++) {
    const answer = await list(after)
    const body =
      answer.kind === "response" && answer.status === 200
        ? asObject(answer.body)
        : undefined
    const data = body?.data
    if (!Array.isArray(data)) return "list_unavailable"
    if (data.length === 0) return undefined

    let reachedOld = false
    for (const raw of data) {
      const item = asObject(raw)
      const id = asString(item?.id)
      if (!item || !id) return "unreadable_item"
      if (seen.has(id)) return "repeated_item"
      seen.add(id)
      after = id

      const result = await visit(item)
      if ("failed" in result) return result.failed
      const { createdAt } = result
      if (createdAt === undefined) continue
      if (createdAt > newest + ORDER_TOLERANCE_MS) return "unordered_list"
      newest = createdAt
      if (sinceMs !== undefined && createdAt < sinceMs) reachedOld = true
    }
    const hasNext = Boolean(asObject(body?.paging)?.next)
    if (reachedOld || (!hasNext && data.length < pageSize)) return undefined
  }
  return "page_limit"
}
