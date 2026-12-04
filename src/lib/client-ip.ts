import { createHash, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"

/** Header carrying the storefront server's credential. */
export const STOREFRONT_SECRET_HEADER = "x-storefront-secret"
/**
 * Header carrying the end customer's IP, set by the storefront server (owner
 * decision D9, contract map C5). It is trusted only with the secret above.
 */
export const FORWARDED_FOR_HEADER = "x-forwarded-for"

export type ClientKey = {
  /** The IP to key per-IP throttles on, or `null` when none can be trusted. */
  ip: string | null
  /** True when the storefront sent its credential without a usable client IP. */
  storefrontDefect: boolean
}

type Headers = Record<string, string | string[] | undefined>

const digest = (value: string): Buffer =>
  createHash("sha256").update(value).digest()

// Hashing first gives equal-length buffers, so `timingSafeEqual` never throws
// and the comparison does not leak the secret's length.
const secretMatches = (provided: unknown, expected: string | undefined) => {
  if (!expected || typeof provided !== "string" || provided === "") {
    return false
  }
  return timingSafeEqual(digest(provided), digest(expected))
}

/**
 * The leftmost entry of `X-Forwarded-For`. The storefront server writes it;
 * every proxy after it appends to the right, so the left end is the customer.
 */
const leftmostEntry = (value: string | string[] | undefined) =>
  typeof value === "string" ? value.split(",")[0].trim() : undefined

/** A valid IP in canonical form (IPv4-mapped IPv6 becomes IPv4), else `null`. */
const normalizeIp = (raw: string | undefined): string | null => {
  if (!raw) {
    return null
  }
  const withoutZone = raw.trim().split("%")[0].toLowerCase()
  if (!isIP(withoutZone)) {
    return null
  }
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(withoutZone)
  if (dotted && isIP(dotted[1]) === 4) {
    return dotted[1]
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(withoutZone)
  if (hex) {
    const high = Number.parseInt(hex[1], 16)
    const low = Number.parseInt(hex[2], 16)
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
  }
  return withoutZone
}

/**
 * Resolves the key per-IP throttles use (ADR 0004 point 8, contract map C5/D9).
 *
 * `X-Forwarded-For` is trusted only on requests that carry the storefront
 * secret, and then its leftmost IP is the customer's. Any other caller is
 * keyed by its socket address and its `X-Forwarded-For` is ignored. `req.ip` is never
 * used: Medusa sets `trust proxy` to 1, so it follows a spoofable header.
 */
export const resolveClientKey = (input: {
  headers: Headers
  remoteAddress: string | undefined
  secret?: string | undefined
}): ClientKey => {
  const secret =
    "secret" in input ? input.secret : process.env.STOREFRONT_SERVER_SECRET

  if (secretMatches(input.headers[STOREFRONT_SECRET_HEADER], secret)) {
    const forwarded = normalizeIp(
      leftmostEntry(input.headers[FORWARDED_FOR_HEADER]),
    )
    return forwarded
      ? { ip: forwarded, storefrontDefect: false }
      : { ip: null, storefrontDefect: true }
  }
  return { ip: normalizeIp(input.remoteAddress), storefrontDefect: false }
}
