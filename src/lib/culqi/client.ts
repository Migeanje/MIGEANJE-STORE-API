/**
 * The Culqi HTTP API on `fetch`. No call throws or retries, and nothing here
 * logs: a POST that got no answer may still have moved money.
 */
import type { CulqiAnswer } from "./answers"

export type ChargeRequest = {
  amountCents: number
  /** Medusa's lowercase code is fine: it is sent uppercased. */
  currency: string
  email: string
  sourceId: string
  sessionId: string
  paymentCollectionId: string
  deviceFingerPrintId?: string
  authentication3DS?: object
}

export type RefundReason = "duplicado" | "fraudulento" | "solicitud_comprador"

export type CallOptions = { signal?: AbortSignal }

export type CulqiClientOptions = {
  secretKey: string
  baseUrl?: string
  timeoutMs?: number
  fetch?: typeof fetch
}

export type CulqiClient = ReturnType<typeof createCulqiClient>

/** The keys a charge is found by (design D-a). */
export const SESSION_KEY = "medusa_session_id"
export const COLLECTION_KEY = "medusa_payment_collection_id"

type Query = { limit?: number; after?: string }

export function createCulqiClient({
  secretKey,
  baseUrl = "https://api.culqi.com",
  timeoutMs = 15_000,
  fetch: send = fetch,
}: CulqiClientOptions) {
  async function call(
    path: string,
    { signal, body }: CallOptions & { body?: object } = {},
  ): Promise<CulqiAnswer> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const either = signal ? AbortSignal.any([signal, timeout]) : timeout
    let status: number
    let text: string
    try {
      const response = await send(`${baseUrl}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/json",
        },
        body: body && JSON.stringify(body),
        // A redirect would carry the key somewhere else.
        redirect: "error",
        signal: either,
      })
      status = response.status
      text = await response.text()
    } catch {
      // The error is dropped on purpose: it may quote the URL and the email.
      return {
        kind: "no_answer",
        reason: either.aborted ? "timeout" : "network",
      }
    }
    try {
      return { kind: "response", status, body: JSON.parse(text) }
    } catch {
      return { kind: "no_answer", reason: "unparseable" }
    }
  }

  const search = (query: object): string => {
    const params = new URLSearchParams()
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) params.set(name, String(value))
    }
    return params.size ? `?${params}` : ""
  }
  const byId = (resource: string, id: string, options?: CallOptions) =>
    call(`/v2/${resource}/${encodeURIComponent(id)}`, options)

  return {
    createCharge: (charge: ChargeRequest, options?: CallOptions) =>
      call("/v2/charges", {
        ...options,
        body: {
          amount: charge.amountCents,
          currency_code: charge.currency.toUpperCase(),
          email: charge.email,
          source_id: charge.sourceId,
          capture: true,
          description: "Compra en Migeanje Store",
          metadata: {
            [SESSION_KEY]: charge.sessionId,
            [COLLECTION_KEY]: charge.paymentCollectionId,
          },
          antifraud_details: charge.deviceFingerPrintId
            ? { device_finger_print_id: charge.deviceFingerPrintId }
            : undefined,
          authentication_3DS: charge.authentication3DS,
        },
      }),
    getCharge: (id: string, options?: CallOptions) =>
      byId("charges", id, options),
    listCharges: (query: Query = {}, options?: CallOptions) =>
      call(`/v2/charges${search(query)}`, options),
    createRefund: (
      refund: {
        chargeId: string
        amountCents: number
        reason: RefundReason
      },
      options?: CallOptions,
    ) =>
      call("/v2/refunds", {
        ...options,
        body: {
          charge_id: refund.chargeId,
          amount: refund.amountCents,
          reason: refund.reason,
        },
      }),
    getRefund: (id: string, options?: CallOptions) =>
      byId("refunds", id, options),
    listRefunds: (query: Query = {}, options?: CallOptions) =>
      call(`/v2/refunds${search(query)}`, options),
  }
}
