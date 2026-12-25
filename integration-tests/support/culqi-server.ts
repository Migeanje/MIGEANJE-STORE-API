/**
 * A simulated Culqi API for tests.
 *
 * It follows Culqi's documentation (apiculqi.yaml), NOT observed behavior of
 * the real API. Undocumented choices (how a denied charge looks, `paging` on
 * the last page, error bodies) are guesses until the sandbox spikes run.
 */
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"

// biome-ignore lint/suspicious/noExplicitAny: loose JSON that tests reshape at will.
type Json = Record<string, any>

export type Operation =
  | "createCharge"
  | "getCharge"
  | "listCharges"
  | "createRefund"
  | "getRefund"
  | "listRefunds"

/** The next answer of one operation. Without one, the request succeeds. */
export type Action =
  | "approve"
  | "review"
  /** The work is done, then the connection is cut without an answer. */
  | "drop"
  | { delayMs: number }
  /** `undocumented` lists the denied charge in a shape nothing documents. */
  | { decline: string; undocumented?: boolean }
  /** An error object. `stored` does the work first, as a late 5xx would. */
  | { status: number; stored?: boolean }
  | { rawBody: string; status?: number }
  | { refund: "Completa" | "Pendiente" | "Rechazado" }

export type Stored = { at: number; body: Json }

export type RecordedRequest = {
  method: string
  path: string
  query: Record<string, string>
  body?: Json
}

export type CulqiSimulator = Awaited<ReturnType<typeof startCulqiServer>>

const ERROR_TYPES: Record<number, string> = {
  400: "invalid_request_error",
  401: "authentication_error",
  402: "card_error",
  404: "resource_error",
  422: "parameter_error",
  429: "limit_api_error",
}

const failure = (status: number, extra: Json = {}) => ({
  status,
  body: {
    object: "error",
    type: ERROR_TYPES[status] ?? "api_error",
    merchant_message: "Simulated error",
    ...extra,
  },
})

const within = (value: unknown, min: number, max: number) =>
  typeof value === "string" && value.length >= min && value.length <= max

function invalidCharge(input: Json): string | undefined {
  const { amount, metadata = {} } = input
  if (!Number.isInteger(amount) || amount < 100 || amount > 9_999_900) {
    return "amount"
  }
  if (!["PEN", "USD"].includes(input.currency_code)) return "currency_code"
  if (!within(input.email, 5, 50)) return "email"
  if (!/^(tkn|ype|crd)_(test|live)_\w{16}$/.test(input.source_id)) {
    return "source_id"
  }
  if (input.description !== undefined && !within(input.description, 5, 80)) {
    return "description"
  }
  const entries = Object.entries(metadata)
  const fits = ([key, value]: [string, unknown]) =>
    key.length <= 30 && String(value).length <= 200
  return entries.length <= 20 && entries.every(fits) ? undefined : "metadata"
}

/** `port` fixes the address, for a server configured before it starts. */
export async function startCulqiServer({ port = 0 } = {}) {
  const secretKey = "sk_test_simulated"
  const charges: Stored[] = []
  const refunds: Stored[] = []
  const requests: RecordedRequest[] = []
  const scripts = new Map<Operation, Action[]>()
  const usedTokens = new Set<string>()
  const awaiting3DS = new Set<string>()
  const timers = new Set<NodeJS.Timeout>()
  let sequence = 0

  const nextId = (prefix: string) =>
    `${prefix}_test_${String(++sequence).padStart(16, "0")}`

  const add = (list: Stored[], body: Json, at = Date.now()) => {
    list.unshift({ at, body })
    list.sort((a, b) => b.at - a.at)
    return body
  }

  const render = ({ at, body }: Stored): Json => ({
    creation_date: simulator.dates === "seconds" ? Math.floor(at / 1000) : at,
    ...body,
  })

  /** Seeds a charge without a request. `at` is its creation time in ms. */
  const addCharge = ({ at, ...over }: Json = {}) =>
    add(
      charges,
      {
        object: "charge",
        id: nextId("chr"),
        amount: 10000,
        amount_refunded: 0,
        currency_code: "PEN",
        email: "ana@example.com",
        capture: true,
        outcome: { type: "venta_exitosa", code: "AUT0000" },
        metadata: {},
        paid: false,
        duplicated: false,
        ...over,
      },
      at,
    )

  const addRefund = ({ at, ...over }: Json) => {
    const refund = add(
      refunds,
      {
        object: "refund",
        id: nextId("ref"),
        status: "Completa",
        ...over,
      },
      at,
    )
    const charge = charges.find((c) => c.body.id === refund.charge_id)
    if (charge && refund.status === "Completa") {
      charge.body.amount_refunded += refund.amount
    }
    return refund
  }

  function page(list: Stored[], query: Record<string, string>, omit: string[]) {
    const limit = Number(query.limit ?? 50)
    const cursors = [query.before, query.after].filter((c) => c !== undefined)
    if (!(limit >= 1 && limit <= 100)) return failure(422, { param: "limit" })
    if (cursors.some((cursor) => cursor.length !== 25)) {
      return failure(422, { param: "after" })
    }
    const index = (id: string) => list.findIndex((item) => item.body.id === id)
    const matching = query.before
      ? list.slice(0, Math.max(index(query.before), 0))
      : list.slice(query.after ? index(query.after) + 1 : 0)
    const data = matching.slice(0, limit).map((stored) => {
      const body = render(stored)
      for (const field of omit) delete body[field]
      return body
    })
    const last = data.at(-1)?.id
    return {
      status: 200,
      body: {
        data,
        paging: {
          cursors: { before: data[0]?.id, after: last },
          ...(matching.length > limit && {
            next: `${baseUrl}?limit=${limit}&after=${last}`,
          }),
        },
      },
    }
  }

  function createCharge(input: Json, action: Action | undefined) {
    const param = invalidCharge(input)
    if (param) return failure(422, { param })
    const token: string = input.source_id
    if (usedTokens.has(token)) return failure(422, { param: "source_id" })
    const needs3DS = action === "review" || awaiting3DS.has(token)
    if (needs3DS && !input.authentication_3DS) {
      awaiting3DS.add(token)
      return { status: 200, body: { action_code: "REVIEW" } }
    }
    usedTokens.add(token)
    const fields = {
      amount: input.amount,
      currency_code: input.currency_code,
      email: input.email,
      metadata: input.metadata,
    }
    if (typeof action === "object" && "decline" in action) {
      const charge = addCharge({
        ...fields,
        capture: false,
        outcome: action.undocumented
          ? { type: "venta_denegada", code: "DEN0001" }
          : {
              type: "card_error",
              code: "card_declined",
              decline_code: action.decline,
            },
      })
      return failure(402, {
        charge_id: charge.id,
        code: "card_declined",
        decline_code: action.decline,
      })
    }
    return { status: 201, body: addCharge(fields) }
  }

  function createRefund(input: Json, action: Action | undefined) {
    const charge = charges.find((c) => c.body.id === input.charge_id)
    if (!charge) return failure(404)
    const taken = refunds
      .filter((r) => r.body.charge_id === input.charge_id)
      .filter((r) => r.body.status !== "Rechazado")
      .reduce((sum, r) => sum + r.body.amount, 0)
    const reasons = ["duplicado", "fraudulento", "solicitud_comprador"]
    const { amount } = input
    if (!Number.isInteger(amount) || amount < 1) return failure(422)
    if (
      amount > charge.body.amount - taken ||
      !reasons.includes(input.reason)
    ) {
      return failure(422)
    }
    const status =
      typeof action === "object" && "refund" in action
        ? action.refund
        : "Completa"
    return { status: 201, body: addRefund({ ...input, status }) }
  }

  function handle(
    operation: Operation,
    { query, body = {} }: RecordedRequest,
    id: string,
    action: Action | undefined,
  ): { status: number; body: unknown } {
    if (operation === "createCharge") return createCharge(body, action)
    if (operation === "createRefund") return createRefund(body, action)
    if (operation === "listRefunds") return page(refunds, query, [])
    if (operation === "listCharges") {
      const mine = charges.filter(
        (c) => !query.email || c.body.email === query.email,
      )
      return page(mine, query, simulator.listOmits)
    }
    const list = operation === "getCharge" ? charges : refunds
    const found = list.find((item) => item.body.id === id)
    return found ? { status: 200, body: render(found) } : failure(404)
  }

  function route(method: string, resource: string, id: string): Operation {
    const noun = resource === "refunds" ? "Refund" : "Charge"
    if (method === "POST") return `create${noun}`
    return id ? `get${noun}` : `list${noun}s`
  }

  async function readBody(request: IncomingMessage) {
    let text = ""
    for await (const chunk of request) text += chunk
    return text ? (JSON.parse(text) as Json) : undefined
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost")
    const recorded: RecordedRequest = {
      method: request.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: await readBody(request),
    }
    requests.push(recorded)

    const send = (status: number, body: string) => {
      response.writeHead(status, { "Content-Type": "application/json" })
      response.end(body)
    }
    const reply = (answer: { status: number; body: unknown }) =>
      send(answer.status, JSON.stringify(answer.body))
    if (request.headers.authorization !== `Bearer ${secretKey}`) {
      return reply(failure(401))
    }
    const match = /^\/v2\/(charges|refunds)(?:\/([^/]+))?$/.exec(url.pathname)
    if (!match) return reply(failure(404))
    const [, resource, id = ""] = match
    const operation = route(recorded.method, resource, id)
    const action = scripts.get(operation)?.shift()

    if (typeof action === "object" && "rawBody" in action) {
      handle(operation, recorded, id, undefined)
      return send(action.status ?? 201, action.rawBody)
    }
    if (typeof action === "object" && "status" in action) {
      if (action.stored) handle(operation, recorded, id, undefined)
      return reply(failure(action.status))
    }
    const answer = handle(operation, recorded, id, action)
    if (action === "drop") return request.socket.destroy()
    if (typeof action === "object" && "delayMs" in action) {
      timers.add(setTimeout(() => reply(answer), action.delayMs))
      return
    }
    reply(answer)
  })
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const simulator = {
    baseUrl,
    secretKey,
    /** Newest first. Tests may edit `body` to shape what Culqi returns. */
    charges,
    refunds,
    requests,
    /** The unit of charge and refund dates. */
    dates: "milliseconds" as "seconds" | "milliseconds",
    /** Fields the charge list leaves out, while GET by id keeps them. */
    listOmits: [] as string[],
    addCharge,
    addRefund,
    newToken: () => nextId("tkn"),
    script(operation: Operation, ...actions: Action[]) {
      scripts.set(operation, [...(scripts.get(operation) ?? []), ...actions])
    },
    chargePosts: () =>
      requests.filter((r) => r.method === "POST" && r.path === "/v2/charges")
        .length,
    /** Forgets every charge, refund, request and script, but not the ids. */
    reset() {
      for (const timer of timers) clearTimeout(timer)
      for (const list of [charges, refunds, requests]) list.length = 0
      for (const set of [timers, usedTokens, awaiting3DS]) set.clear()
      scripts.clear()
    },
    close() {
      for (const timer of timers) clearTimeout(timer)
      server.closeAllConnections()
      return new Promise<void>((done) => server.close(() => done()))
    },
  }
  return simulator
}
