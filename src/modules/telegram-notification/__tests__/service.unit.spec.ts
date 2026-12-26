import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import TelegramNotificationService from "../service"

// A simulated Telegram on this machine. Nothing here reaches the real API: the
// few tests that keep the default base URL replace `fetch`.
const TOKEN = "123456:TEST-secret-token"
const CHAT = "-1000000000001"

type Answer = { status: number; body: unknown }

const OK: Answer = { status: 200, body: { ok: true, result: {} } }

const flood = (retryAfter: number): Answer => ({
  status: 429,
  body: {
    ok: false,
    error_code: 429,
    description: `Too Many Requests: retry after ${retryAfter}`,
    parameters: { retry_after: retryAfter },
  },
})

let server: Server
let baseUrl: string
let answers: Answer[] = []
let requests: {
  method?: string
  url?: string
  type?: string
  body: { chat_id: string; text: string }
}[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => {
      raw += chunk
    })
    req.on("end", () => {
      requests.push({
        method: req.method,
        url: req.url,
        type: req.headers["content-type"],
        body: JSON.parse(raw),
      })
      const { status, body } = answers.shift() ?? OK
      res.writeHead(status, { "content-type": "application/json" })
      res.end(typeof body === "string" ? body : JSON.stringify(body))
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
})

const realFetch = global.fetch

beforeEach(() => {
  answers = []
  requests = []
})

afterEach(() => {
  global.fetch = realFetch
  jest.restoreAllMocks()
})

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }

const service = (api_url: string | undefined = baseUrl) =>
  new TelegramNotificationService(
    { logger },
    {
      bot_token: TOKEN,
      chat_id: CHAT,
      api_url,
    },
  )

const message = (text: string) =>
  ({
    to: "owner",
    channel: "admin-alert",
    content: { text },
  }) as never

const failure = async (text = "Hola") =>
  (await service()
    .send(message(text))
    .then(
      () => undefined,
      (error) => error,
    )) as Error

const everythingAbout = (error: Error) =>
  [
    error.message,
    error.stack,
    String((error as { cause?: unknown }).cause),
    JSON.stringify(error),
    JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls)),
  ].join("\n")

describe("TelegramNotificationService", () => {
  it("posts the text to sendMessage as plain JSON", async () => {
    await service().send(message("Hola *dueño* <b>"))

    expect(requests).toEqual([
      {
        method: "POST",
        url: `/bot${TOKEN}/sendMessage`,
        type: "application/json",
        body: { chat_id: CHAT, text: "Hola *dueño* <b>" },
      },
    ])
  })

  it("uses the Telegram API when no base URL is given", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(OK.body)))
    global.fetch = fetchMock

    await new TelegramNotificationService(
      { logger },
      {
        bot_token: TOKEN,
        chat_id: CHAT,
      },
    ).send(message("Hola"))

    expect(fetchMock.mock.calls[0][0]).toEqual(
      `https://api.telegram.org/bot${TOKEN}/sendMessage`,
    )
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it("splits a long message at line breaks and sends the parts in order", async () => {
    const lines = ["a", "b", "c"].map((letter) => letter.repeat(2000))

    await service().send(message(lines.join("\n")))

    expect(requests.map((request) => request.body.text)).toEqual([
      `${lines[0]}\n${lines[1]}`,
      lines[2],
    ])
  })

  it("keeps a message of exactly 4096 characters whole", async () => {
    const text = `${"a".repeat(2000)}\n${"b".repeat(2095)}`

    await service().send(message(text))

    expect(requests.map((request) => request.body.text)).toEqual([text])
  })

  it("cuts a single line that is longer than the limit, keeping characters whole", async () => {
    const line = `${"a".repeat(4095)}😀${"b".repeat(10)}`

    await service().send(message(line))

    const parts = requests.map((request) => request.body.text)
    expect(parts.join("")).toEqual(line)
    expect(parts.map((part) => part.length)).toEqual([4095, 12])
  })

  it("stops at the first part that fails", async () => {
    answers = [{ status: 400, body: { ok: false } }]

    const error = await failure(`${"a".repeat(3000)}\n${"b".repeat(3000)}`)

    expect(error.message).toContain("part 1 of 2")
    expect(requests).toHaveLength(1)
  })

  it.each([
    ["a non-200 status", { status: 500, body: { ok: true } }],
    ["ok: false", { status: 200, body: { ok: false } }],
    ["a body that is not JSON", { status: 200, body: "<html>" }],
  ])("throws on %s, without retrying", async (_case, answer) => {
    answers = [answer]

    const error = await failure()

    expect(error.message).toContain(`Telegram answered ${answer.status}`)
    expect(requests).toHaveLength(1)
  })

  it("reports Telegram's description, never the token", async () => {
    answers = [
      {
        status: 400,
        body: { ok: false, description: "Bad Request: chat not found" },
      },
    ]
    const error = await failure()
    expect(error.message).toContain("chat not found")

    answers = [
      { status: 404, body: { ok: false, description: `no bot${TOKEN}` } },
    ]
    expect(everythingAbout(await failure())).not.toContain(TOKEN)
  })

  it("follows one short retry_after on 429", async () => {
    answers = [flood(1), OK]
    const started = Date.now()

    await service().send(message("Hola"))

    expect(requests).toHaveLength(2)
    expect(Date.now() - started).toBeGreaterThanOrEqual(950)
  })

  it("retries only once", async () => {
    answers = [flood(0), flood(0), OK]

    const error = await failure()

    expect(error.message).toContain("429")
    expect(requests).toHaveLength(2)
  })

  it("does not wait for a long retry_after", async () => {
    answers = [flood(60), OK]

    const error = await failure()

    expect(error.message).toContain("429")
    expect(requests).toHaveLength(1)
  })

  it("gives up once the total time is spent", async () => {
    let now = 1_000_000
    jest.spyOn(Date, "now").mockImplementation(() => now)
    const fetchMock = jest.fn().mockImplementation(async () => {
      now += 31_000
      return new Response(JSON.stringify(OK.body))
    })
    global.fetch = fetchMock

    const error = await failure(`${"a".repeat(3000)}\n${"b".repeat(3000)}`)

    expect(error.message).toContain("part 2 of 2")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    new DOMException(`timeout ${TOKEN}`, "TimeoutError"),
    Object.assign(
      new TypeError(
        `Failed to parse URL from https://api.telegram.org/bot${TOKEN}/sendMessage`,
      ),
      { cause: new Error(`https://api.telegram.org/bot${TOKEN}`) },
    ),
  ])("never retries or leaks when fetch raises %p", async (raised) => {
    const fetchMock = jest.fn().mockRejectedValue(raised)
    global.fetch = fetchMock

    const error = await failure()

    expect(error.message).toContain(raised.name)
    expect(everythingAbout(error)).not.toContain(TOKEN)
    expect(everythingAbout(error)).not.toContain("api.telegram.org")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("rejects a notification without text", async () => {
    await expect(service().send(message("  \n "))).rejects.toThrow(/text/)
    expect(requests).toHaveLength(0)
  })

  it("validates its options", () => {
    const validate = (options: Record<string, unknown>) => () =>
      TelegramNotificationService.validateOptions(options)

    expect(validate({})).toThrow(/bot_token/)
    expect(validate({ bot_token: TOKEN })).toThrow(/chat_id/)
    expect(
      validate({
        bot_token: TOKEN,
        chat_id: CHAT,
        api_url: "https://evil.example",
      }),
    ).toThrow(/localhost/)
    expect(validate({ bot_token: TOKEN, chat_id: CHAT })).not.toThrow()
  })
})
