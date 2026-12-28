import type { ItemStatus } from "../../modules/procurement/domain/item"

type InventoryLevel = {
  location_id: string
  stocked_quantity: unknown
  reserved_quantity: unknown
}

/** A variant's inventory item with its stock, as Query returns it. */
export type VariantInventoryItem = {
  inventory_item_id?: string
  required_quantity: number
  inventory?: { location_levels?: (InventoryLevel | null)[] | null } | null
}

/**
 * Units of a variant still to buy (ADR 0007, point 8): reserved − stocked at
 * the store's locations, minus the open procurement quantity, never below 0.
 * Levels count inventory units, so each item's gap is divided by the quantity
 * one variant unit takes; a kit is as short as its shortest item.
 */
export const shortfallUnits = (
  inventoryItems: readonly VariantInventoryItem[],
  locationIds: ReadonlySet<string>,
  openQuantity: number,
): number => {
  const short = inventoryItems.map(({ required_quantity, inventory }) => {
    const gap = (inventory?.location_levels ?? []).reduce(
      (sum, level) =>
        level && locationIds.has(level.location_id)
          ? sum +
            Number(level.reserved_quantity) -
            Number(level.stocked_quantity)
          : sum,
      0,
    )
    return Math.ceil(gap / required_quantity)
  })
  return Math.max(0, Math.max(0, ...short) - openQuantity)
}

export type OpenItem = {
  status: ItemStatus
  line_item_id: string
  quantity: number
}

/**
 * Units of a variant already covered by its open items. An item not bought yet
 * counts only as far as its order line still waits for stock: once the owner
 * serves that order from stock added by hand, nothing will be bought for it, and
 * counting it would hide what a later order needs. Goods already bought count
 * whatever became of their order, because they are coming.
 */
export const openUnits = (
  items: readonly OpenItem[],
  reservedByLine: ReadonlyMap<string, number>,
): number =>
  items.reduce(
    (sum, { status, line_item_id, quantity }) =>
      sum +
      (status === "pending"
        ? Math.min(quantity, reservedByLine.get(line_item_id) ?? 0)
        : quantity),
    0,
  )
