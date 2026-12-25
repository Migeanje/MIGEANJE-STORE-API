/** The key guards (ADR 0005 decision 3, M11), shared with `src/config/culqi.ts`. */
import { MedusaError } from "@medusajs/framework/utils"

export type CulqiProviderOptions = {
  secretKey: string
  /** Only `true` allows an `sk_live_` key. */
  liveEnabled?: boolean
  /** A simulated Culqi on this machine. Never set it against the real API. */
  baseUrl?: string
  /** No configuration turns this on (M23). */
  yapeEnabled?: boolean
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

const isLocal = (address: string) => {
  try {
    const { protocol, hostname } = new URL(address)
    return /^https?:$/.test(protocol) && LOCAL_HOSTS.has(hostname)
  } catch {
    return false
  }
}

const refuse = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

/** The messages name variables and never echo a value. */
export function assertCulqiOptions(
  { secretKey, liveEnabled, baseUrl }: Partial<CulqiProviderOptions>,
  nodeEnv: string | undefined,
): void {
  const live = secretKey?.startsWith("sk_live_")
  if (!live && !secretKey?.startsWith("sk_test_")) {
    refuse("CULQI_SECRET_KEY must be an sk_test_ or sk_live_ key")
  }
  if (live && liveEnabled !== true) {
    refuse("CULQI_SECRET_KEY is a live key: it needs CULQI_LIVE_ENABLED=true")
  }
  if (baseUrl === undefined) return
  if (!isLocal(baseUrl)) refuse("CULQI_API_URL must be a localhost address")
  if (live) refuse("CULQI_API_URL cannot be combined with a live key")
  if (nodeEnv === "production") {
    refuse("CULQI_API_URL is refused in production")
  }
}
