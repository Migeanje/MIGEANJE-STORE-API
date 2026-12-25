import {
  type CulqiSimulator,
  startCulqiServer,
} from "../../../../integration-tests/support/culqi-server"
import CulqiPaymentProviderService from "../service"

/** Drives the provider the way Medusa 2.22.7 does (not a spec itself). */

export const SESSION_ID = "payses_1"
export const COLLECTION_ID = "pay_col_1"
export const EMAIL = "ana@example.com"
export const START = new Date("2026-12-25T12:00:00Z").getTime()

// biome-ignore lint/suspicious/noExplicitAny: session data is loose JSON.
export type Data = Record<string, any>

const isObject = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Medusa's merge of returned data: omitted keys survive, arrays replace. */
export const merge = (stored: Data, returned: Data): Data => {
  const result = { ...stored }
  for (const [key, value] of Object.entries(returned)) {
    result[key] =
      isObject(value) && isObject(result[key])
        ? merge(result[key], value)
        : value
  }
  return result
}

/** Only `Date` is faked: the simulated server keeps real timers and sockets. */
export const freezeClock = () =>
  jest.useFakeTimers({
    now: START,
    doNotFake: [
      "nextTick",
      "queueMicrotask",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
      "hrtime",
      "performance",
    ],
  })

export const setMinutes = (minutes: number) =>
  jest.setSystemTime(START + minutes * 60_000)

export async function harness(options: Data = {}) {
  const culqi: CulqiSimulator = await startCulqiServer()
  const logs: string[] = []
  const write = (message: unknown) => logs.push(String(message))
  const logger = { info: write, warn: write, error: write, debug: write }
  const provider = new CulqiPaymentProviderService(
    { logger } as never,
    {
      secretKey: culqi.secretKey,
      baseUrl: culqi.baseUrl,
      ...options,
    } as never,
  )

  async function open(
    planted: Data = {},
    amount: number | string = 100,
    { collectionId = COLLECTION_ID, sessionId = SESSION_ID } = {},
  ) {
    const input = { ...planted, payment_collection_id: collectionId }
    const result = await provider.initiatePayment({
      amount,
      currency_code: "pen",
      data: { ...input, session_id: sessionId },
    })
    const session = { data: { ...input, ...result.data } as Data }

    const update = async (client: Data, value: number | string = amount) => {
      const updated = await provider.updatePayment({
        amount: value,
        currency_code: "pen",
        data: { ...session.data, client },
      })
      session.data = merge(session.data, updated.data as Data)
      return updated
    }

    /** A new token from the browser. */
    const pay = async (client: Data = {}) => {
      const token = culqi.newToken()
      await update({ token_id: token, email: EMAIL, ...client })
      return token
    }

    const authorize = async () => {
      const result = await provider.authorizePayment({
        data: session.data,
        context: { idempotency_key: sessionId },
      })
      session.data = merge(session.data, result.data as Data)
      return result as { status: string; data: Data }
    }

    return Object.assign(session, { update, pay, authorize })
  }

  /** A charge of this checkout already at Culqi. */
  const seedCharge = (over: Data = {}) =>
    culqi.addCharge({
      metadata: {
        medusa_session_id: SESSION_ID,
        medusa_payment_collection_id: COLLECTION_ID,
      },
      at: Date.now(),
      ...over,
    })

  return { culqi, provider, logs, open, seedCharge }
}

export type Harness = Awaited<ReturnType<typeof harness>>
