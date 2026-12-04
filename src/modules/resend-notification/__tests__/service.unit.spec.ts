import ResendNotificationService from "../service"

const KEY = "re_secret_key"
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
const options = { api_key: KEY, from: "Migeanje <no-reply@example.com>" }

const notification = {
  id: "noti_01TEST",
  to: "ana@example.com",
  channel: "email",
  template: "customer-verification",
  content: { subject: "Asunto", html: "<p>Hola</p>", text: "Hola" },
} as never

const respond = (status: number, body: unknown) =>
  jest.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  )

describe("ResendNotificationService", () => {
  const realFetch = global.fetch

  afterEach(() => {
    global.fetch = realFetch
    jest.clearAllMocks()
  })

  it("posts the email to Resend with the key, a User-Agent and an idempotency key from the notification id", async () => {
    const fetchMock = respond(200, { id: "re_abc" })
    global.fetch = fetchMock
    const service = new ResendNotificationService({ logger } as never, options)

    const result = await service.send(notification)

    expect(result).toEqual({ id: "re_abc" })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toEqual("https://api.resend.com/emails")
    expect(init.method).toEqual("POST")
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "notification/noti_01TEST",
    })
    expect(init.headers["User-Agent"]).toEqual(expect.any(String))
    expect(JSON.parse(init.body)).toEqual({
      from: "Migeanje <no-reply@example.com>",
      to: ["ana@example.com"],
      subject: "Asunto",
      html: "<p>Hola</p>",
      text: "Hola",
    })
  })

  it("lets the notification override the sender", async () => {
    const fetchMock = respond(200, { id: "re_abc" })
    global.fetch = fetchMock
    const service = new ResendNotificationService({ logger } as never, options)

    await service.send({
      ...(notification as object),
      from: "Otro <o@example.com>",
    } as never)

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).from).toEqual(
      "Otro <o@example.com>",
    )
  })

  it("throws on a non-2xx answer so the event bus retries, without leaking the key or the body", async () => {
    global.fetch = respond(429, {
      name: "rate_limit_exceeded",
      message: "Too many requests",
      statusCode: 429,
    })
    const service = new ResendNotificationService({ logger } as never, options)

    const error = await service.send(notification).catch((e) => e)

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain("429")
    expect(error.message).toContain("rate_limit_exceeded")
    expect(error.message).not.toContain(KEY)
    expect(error.message).not.toContain("Hola")
  })

  it("throws when the request fails at the network level", async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError("fetch failed"))
    const service = new ResendNotificationService({ logger } as never, options)

    await expect(service.send(notification)).rejects.toThrow(/Resend/)
  })

  it("never logs the key or the email contents", async () => {
    global.fetch = respond(500, { name: "application_error", message: "x" })
    const service = new ResendNotificationService({ logger } as never, options)

    await service.send(notification).catch(() => undefined)

    const logged = JSON.stringify(
      Object.values(logger).flatMap((fn) => fn.mock.calls),
    )
    expect(logged).not.toContain(KEY)
    expect(logged).not.toContain("Hola")
  })

  it("rejects a notification without content", async () => {
    const fetchMock = respond(200, { id: "x" })
    global.fetch = fetchMock
    const service = new ResendNotificationService({ logger } as never, options)

    await expect(
      service.send({ ...(notification as object), content: null } as never),
    ).rejects.toThrow(/subject/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("validates its options", () => {
    expect(() => ResendNotificationService.validateOptions({})).toThrow(
      /api_key/,
    )
    expect(() =>
      ResendNotificationService.validateOptions({ api_key: KEY }),
    ).toThrow(/from/)
    expect(() =>
      ResendNotificationService.validateOptions(options),
    ).not.toThrow()
  })
})
