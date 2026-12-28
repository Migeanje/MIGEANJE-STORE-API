/**
 * The availability and quantity checks of the cart `validate` hooks (ADR 0007,
 * decisions 5 and 7). The storefront maps each `code` to its copy. Messages
 * name the variant and never a stock figure.
 */
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  findLimitViolation,
  hasBackorderOverride,
  type LimitViolation,
  type QuantityLine,
  toPositiveInteger,
  totalsByVariant,
} from "../../lib/cart-quantities"
import { graphRows } from "../../lib/graph-rows"
import { listVariantAvailability } from "../catalog/list-variant-availability"
import { cartHasOrder } from "./cart-order"

export type IncomingItem = {
  variant_id?: string | null
  quantity?: unknown
  allow_backorder?: unknown
}

type CartRow = {
  sales_channel_id?: string | null
  items?: ({
    id: string
    variant_id?: string | null
    quantity: unknown
  } | null)[]
}

const MESSAGES: Record<LimitViolation["code"], string> = {
  variant_unavailable: "is not available",
  quantity_limit: "is above its quantity limit",
}

const readCart = async (container: MedusaContainer, cartId: string) => {
  const [cart] = await graphRows<CartRow>(
    container,
    "cart",
    ["sales_channel_id", "items.id", "items.variant_id", "items.quantity"],
    { id: cartId },
  )
  return {
    salesChannelId: cart?.sales_channel_id,
    lines: (cart?.items ?? []).flatMap((line) => line ?? []),
  }
}

const assertNoBackorderOverride = (items: IncomingItem[]) => {
  if (hasBackorderOverride(items)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Cart items cannot set allow_backorder",
      "backorder_override_not_allowed",
    )
  }
}

const assertWithinLimits = async (
  container: MedusaContainer,
  lines: QuantityLine[],
  salesChannelId: string | null | undefined,
) => {
  const totals = totalsByVariant(lines)
  if (!totals) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Quantities must be positive integers",
    )
  }
  if (totals.size === 0) return
  const rows = await listVariantAvailability(
    container,
    [...totals.keys()],
    salesChannelId ? [salesChannelId] : [],
  )
  const violation = findLimitViolation(
    totals,
    new Map(rows.map((row) => [row.variant_id, row])),
  )
  if (violation) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `Variant ${violation.variant_id} ${MESSAGES[violation.code]}`,
      violation.code,
    )
  }
}

/** A new cart holds only the incoming items. */
export const checkNewCartItems = async (
  container: MedusaContainer,
  items: IncomingItem[],
  salesChannelId: string | null | undefined,
) => {
  if (items.length === 0) return
  assertNoBackorderOverride(items)
  await assertWithinLimits(
    container,
    items.map(({ variant_id, quantity }) => ({ variant_id, quantity })),
    salesChannelId,
  )
}

/** Each incoming variant: what the cart holds of it plus every incoming item. */
export const checkAddedItems = async (
  container: MedusaContainer,
  cartId: string,
  items: IncomingItem[],
) => {
  assertNoBackorderOverride(items)
  const cart = await readCart(container, cartId)
  const added = new Set(items.map((item) => item.variant_id))
  await assertWithinLimits(
    container,
    [
      ...items.map(({ variant_id, quantity }) => ({ variant_id, quantity })),
      ...cart.lines.filter(
        (line) => line.variant_id && added.has(line.variant_id),
      ),
    ],
    cart.salesChannelId,
  )
}

/**
 * The new quantity of one line plus the other lines of its variant. Removing a
 * line, or an update that keeps its quantity, is always allowed.
 */
export const checkLineUpdate = async (
  container: MedusaContainer,
  cartId: string,
  lineId: string,
  quantity: unknown,
) => {
  if (quantity === undefined || quantity === null) return
  // Core removes the line at 0, in any of the forms a quantity takes.
  if (Number(quantity) === 0) return
  const cart = await readCart(container, cartId)
  const line = cart.lines.find((candidate) => candidate.id === lineId)
  if (!line) return
  const next = toPositiveInteger(quantity)
  if (next !== null && next === toPositiveInteger(line.quantity)) return
  await assertWithinLimits(
    container,
    [
      { variant_id: line.variant_id, quantity },
      ...cart.lines.filter(
        (other) =>
          other.id !== lineId &&
          line.variant_id &&
          other.variant_id === line.variant_id,
      ),
    ],
    cart.salesChannelId,
  )
}

/** Every line, before any charge. */
export const checkCartAvailability = async (
  container: MedusaContainer,
  cartId: string,
) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  if (await cartHasOrder(cartId, query)) return
  const cart = await readCart(container, cartId)
  await assertWithinLimits(container, cart.lines, cart.salesChannelId)
}
