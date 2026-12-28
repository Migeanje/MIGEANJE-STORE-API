export type ShortfallLine = {
  line_item_id: string
  variant_id: string
  quantity: number
}

/**
 * Shares each variant's shortfall out across its lines (ADR 0007, point 8):
 * `min(line quantity, remaining)`, by line item id so a redelivered event
 * splits it the same way. Lines with nothing to buy are left out.
 */
export function shareShortfall<T extends ShortfallLine>(
  lines: readonly T[],
  shortfallByVariant: Readonly<Record<string, number>>,
): T[] {
  const remaining = new Map(Object.entries(shortfallByVariant))
  return [...lines]
    .sort((a, b) => (a.line_item_id < b.line_item_id ? -1 : 1))
    .flatMap((line) => {
      const left = remaining.get(line.variant_id) ?? 0
      const quantity = Math.min(line.quantity, left)
      if (quantity <= 0) return []
      remaining.set(line.variant_id, left - quantity)
      return [{ ...line, quantity }]
    })
}
