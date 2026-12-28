import { createHash } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import { getRedisClient } from "./redis-client"

/** A fixed-window counter: `limit` hits per `windowSeconds` under `key`. */
export type ThrottleRule = {
  key: string
  limit: number
  windowSeconds: number
}

/** Redis could not answer. Callers fail closed (or open, where a spec says so). */
export class ThrottleUnavailableError extends Error {
  readonly cause: unknown

  constructor(cause?: unknown) {
    super("Throttle store unavailable")
    this.name = "ThrottleUnavailableError"
    this.cause = cause
  }
}

/**
 * `INCR`, and `EXPIRE` on the first hit. It also sets the expiry on a counter
 * that has none, so a crash between the two steps cannot leave a key forever.
 * A Lua script runs atomically in Redis.
 */
const HIT_SCRIPT = `
local hits = redis.call("INCR", KEYS[1])
if hits == 1 or redis.call("TTL", KEYS[1]) < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return hits
`

/**
 * `throttle:<name>:<sha256>`. Parts are trimmed and lowercased (emails, IPs,
 * ids) and hashed, so Redis never holds the raw email and a part cannot
 * collide through separators.
 */
export const throttleKey = (name: string, ...parts: string[]): string => {
  const subject = parts.map((part) => part.trim().toLowerCase()).join("\n")
  return `throttle:${name}:${createHash("sha256").update(subject).digest("hex")}`
}

/**
 * Reserves one slot on every rule, or none. KEYS are the counters, ARGV the
 * limits then the windows. If any counter already holds its limit, nothing is
 * incremented and the script answers 0; otherwise it increments them all (and
 * sets the expiry like HIT_SCRIPT) and answers 1. The answer then lists each
 * counter. One Lua script runs atomically, so concurrent callers cannot all
 * read the same count (check-then-count race).
 */
const RESERVE_SCRIPT = `-- reserve
local n = #KEYS
local counts = {}
local full = false
for i = 1, n do
  counts[i] = tonumber(redis.call("GET", KEYS[i])) or 0
  if counts[i] >= tonumber(ARGV[i]) then
    full = true
  end
end
if full then
  return { 0, unpack(counts) }
end
for i = 1, n do
  counts[i] = redis.call("INCR", KEYS[i])
  if counts[i] == 1 or redis.call("TTL", KEYS[i]) < 0 then
    redis.call("EXPIRE", KEYS[i], tonumber(ARGV[n + i]))
  end
end
return { 1, unpack(counts) }
`

/** Gives one slot back on every counter that holds one, never below 0. DECR keeps the TTL. */
const RELEASE_SCRIPT = `-- release
for i = 1, #KEYS do
  if (tonumber(redis.call("GET", KEYS[i])) or 0) > 0 then
    redis.call("DECR", KEYS[i])
  end
end
return 1
`

const run = async <T>(
  operation: (redis: ReturnType<typeof getRedisClient>) => Promise<T>,
): Promise<T> => {
  try {
    return await operation(getRedisClient())
  } catch (error) {
    throw new ThrottleUnavailableError(error)
  }
}

const toCount = (value: unknown): number => {
  if (value === null || value === undefined) {
    return 0
  }
  const parsed = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(parsed)) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `Unexpected counter value: ${String(value)}`,
    )
  }
  return parsed
}

/**
 * Resolves when Redis takes a write like the throttles' own, on a key no guard
 * reads; throws `ThrottleUnavailableError` otherwise. `PING` is not enough: a
 * Redis out of memory, or a read-only replica, answers it and refuses writes.
 */
export const probeStore = async (): Promise<void> => {
  await run((redis) => redis.eval(HIT_SCRIPT, 1, throttleKey("probe"), 60))
}

/** Current hits for each rule, in order. Missing or expired keys count 0. */
export const count = async (rules: ThrottleRule[]): Promise<number[]> => {
  if (rules.length === 0) {
    return []
  }
  return run(async (redis) => {
    const values = await redis.mget(...rules.map((rule) => rule.key))
    return values.map(toCount)
  })
}

/** Counts and the over-limit flag in one Redis call. Over means hits >= limit. */
export const check = async (
  rules: ThrottleRule[],
): Promise<{ counts: number[]; overLimit: boolean }> => {
  const counts = await count(rules)
  return {
    counts,
    overLimit: rules.some((rule, index) => counts[index] >= rule.limit),
  }
}

/** True when any rule has reached its limit. */
export const isOverLimit = async (rules: ThrottleRule[]): Promise<boolean> =>
  (await check(rules)).overLimit

/** Records one hit on every rule (atomic per key) and returns the new counts. */
export const recordHit = async (rules: ThrottleRule[]): Promise<number[]> => {
  if (rules.length === 0) {
    return []
  }
  return run((redis) =>
    Promise.all(
      rules.map(async (rule) =>
        toCount(await redis.eval(HIT_SCRIPT, 1, rule.key, rule.windowSeconds)),
      ),
    ),
  )
}

/**
 * Atomically reserves one slot on every rule. `reserved` is false, and no
 * counter changes, when any rule already holds `limit` hits; so at most `limit`
 * callers are ever admitted per window, however many arrive at once. `counts`
 * are the counters after the call. Give the slot back with `release` when the
 * attempt turns out not to count (for example a successful sign-in).
 */
export const reserve = async (
  rules: ThrottleRule[],
): Promise<{ reserved: boolean; counts: number[] }> => {
  if (rules.length === 0) {
    return { reserved: true, counts: [] }
  }
  return run(async (redis) => {
    const [reserved, ...counts] = (await redis.eval(
      RESERVE_SCRIPT,
      rules.length,
      ...rules.map((rule) => rule.key),
      ...rules.map((rule) => rule.limit),
      ...rules.map((rule) => rule.windowSeconds),
    )) as unknown[]
    return { reserved: Number(reserved) === 1, counts: counts.map(toCount) }
  })
}

/**
 * Gives back the slot `reserve` took: decrements each counter that is above 0,
 * keeping its expiry. A counter that expired meanwhile is left alone. If its
 * key was recreated by a newer window, the release takes one hit off that
 * window instead: the fixed window makes the error at most one hit.
 */
export const release = async (rules: ThrottleRule[]): Promise<void> => {
  if (rules.length === 0) {
    return
  }
  await run((redis) =>
    redis.eval(RELEASE_SCRIPT, rules.length, ...rules.map((rule) => rule.key)),
  )
}

/** Deletes the counters, for example after a completed password reset. */
export const clear = async (keys: string[]): Promise<void> => {
  if (keys.length === 0) {
    return
  }
  await run((redis) => redis.del(...keys))
}

const ONE_HOUR_MS = 60 * 60 * 1000
const lastAdmitted = new Map<string, number>()

/**
 * True at most once per hour per `key`. The memory is per process and resets on
 * restart.
 */
export const oncePerHour = (key: string, now: number = Date.now()): boolean => {
  const previous = lastAdmitted.get(key)
  if (previous !== undefined && now - previous < ONE_HOUR_MS) {
    return false
  }
  lastAdmitted.set(key, now)
  return true
}

/** Lets `key` through again after `waitMs` instead of the rest of its hour. */
export const allowAgainIn = (
  key: string,
  waitMs: number,
  now: number = Date.now(),
): void => {
  lastAdmitted.set(key, now - ONE_HOUR_MS + waitMs)
}

/**
 * Logs `message` at most once per hour per `key` (ADR 0004 point 8: storefront
 * defect alert). Returns whether it logged.
 */
export const warnOncePerHour = (
  key: string,
  message: string,
  logger: { warn(message: string): void },
  now: number = Date.now(),
): boolean => {
  if (!oncePerHour(key, now)) {
    return false
  }
  logger.warn(message)
  return true
}
