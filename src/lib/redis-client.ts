import Redis from "ioredis"

/** Thrown by `getRedisClient` when `REDIS_URL` is not set. Callers fail closed. */
export class RedisNotConfiguredError extends Error {
  constructor() {
    super("REDIS_URL is not set")
    this.name = "RedisNotConfiguredError"
  }
}

// Redis down must never hang a request. `lazyConnect` keeps the import free of
// connections. The default offline queue stays on (the first command is queued
// while the lazy connection opens), so `commandTimeout` bounds every command,
// queued or not, and `maxRetriesPerRequest: 1` flushes the queue with an error
// after the first failed reconnect attempt.
const OPTIONS = {
  lazyConnect: true,
  connectTimeout: 1000,
  commandTimeout: 1000,
  maxRetriesPerRequest: 1,
  retryStrategy: (times: number) => Math.min(times * 200, 2000),
} as const

let client: Redis | null = null

/** The shared client, created on first use from `REDIS_URL`. */
export const getRedisClient = (): Redis => {
  if (client) {
    return client
  }
  const url = process.env.REDIS_URL
  if (!url) {
    throw new RedisNotConfiguredError()
  }
  const created = new Redis(url, OPTIONS)
  // Without a listener ioredis prints every connection error. Commands already
  // reject with the error, and the throttle maps it to a typed error.
  created.on("error", () => undefined)
  client = created
  return created
}

/** Dependency injection for tests. `null` drops the client without closing it. */
export const setRedisClient = (next: Redis | null): void => {
  client = next
}

/** Closes the shared client, for teardown. */
export const quitRedisClient = async (): Promise<void> => {
  const current = client
  client = null
  if (!current) {
    return
  }
  try {
    await current.quit()
  } catch {
    current.disconnect()
  }
}
