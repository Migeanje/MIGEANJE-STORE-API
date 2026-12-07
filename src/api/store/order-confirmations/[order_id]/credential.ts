import { createHash, timingSafeEqual } from "node:crypto"

/**
 * The guest credential of the order confirmation (contract map, cookies):
 * the `mg_order` cookie holds `<number>.<order id>` and works for one hour
 * after the order's `created_at`.
 */
export const CONFIRMATION_COOKIE = "mg_order"
export const CONFIRMATION_WINDOW_MS = 60 * 60 * 1000

const digest = (value: string) => createHash("sha256").update(value).digest()

/**
 * True only when the cookie is exactly `<number>.<order id>` for this order.
 * Both sides are hashed first, so the comparison is constant-time whatever the
 * length of what the caller sent.
 */
export const isConfirmationCredential = (
  cookie: unknown,
  number: string,
  orderId: string,
): boolean =>
  typeof cookie === "string" &&
  timingSafeEqual(digest(cookie), digest(`${number}.${orderId}`))

/** True while `now - created_at` is at most one hour. Invalid dates are out. */
export const isWithinConfirmationWindow = (
  createdAt: Date | string,
  now: Date = new Date(),
): boolean => {
  const created = (
    createdAt instanceof Date ? createdAt : new Date(createdAt)
  ).getTime()
  if (Number.isNaN(created)) {
    return false
  }
  return now.getTime() - created <= CONFIRMATION_WINDOW_MS
}
