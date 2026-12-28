import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createApiKeysWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import Redis from "ioredis"
import { setRedisClient } from "../../src/lib/redis-client"
import { UBIGEO_SHIPPING_MODULE } from "../../src/modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../src/modules/ubigeo-shipping/service"

jest.setTimeout(180 * 1000)

// medusa-config is loaded before the runner applies its `env` option, so the
// variables are set here. Jest gives each test file its own copy of process.env.
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
process.env.STOREFRONT_SERVER_SECRET = "complaints-test-secret"
process.env.RESEND_API_KEY = "re_test_key_not_real"
process.env.RESEND_FROM = "Tienda <tienda@example.com>"

type SentEmail = {
  to: string[]
  subject: string
  html: string
  text: string
  idempotencyKey: string
}

// The real Resend provider runs; only its HTTP call is answered here.
const sent: SentEmail[] = []
let resendStatus = 200
const realFetch = global.fetch
global.fetch = (async (input: unknown, init?: RequestInit) => {
  if (String(input) !== "https://api.resend.com/emails") {
    return realFetch(input as never, init)
  }
  if (resendStatus !== 200) {
    return new Response("{}", { status: resendStatus })
  }
  const headers = init?.headers as Record<string, string>
  sent.push({
    ...JSON.parse(String(init?.body)),
    idempotencyKey: headers["Idempotency-Key"],
  })
  return new Response(JSON.stringify({ id: `re_${sent.length}` }), {
    status: 200,
  })
}) as typeof fetch

const THROTTLED =
  "Recibimos varias Hojas de Reclamación desde tu conexión en poco tiempo. Espera unos minutos y vuelve a intentarlo."

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

const form = (n = 1) => ({
  submission_id: uuid(n),
  response_channel: "email",
  declaration_accepted: true,
  consumer: {
    first_name: "Ana",
    last_name: "Quispe",
    document_type: "dni",
    document_number: "12345678",
    email: "ana@example.com",
    phone: "987654321",
    address_line: "Av. Arequipa 100",
    distrito_code: "150122",
    guardian: null,
  },
  goods: {
    type: "producto",
    order_number: "MG-2026-000001",
    description: "Audífonos",
    claimed_amount: 129.9,
  },
  claim: { kind: "reclamo", detail: "No encienden", request: "Cambio" },
})

const year = () =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Lima",
    year: "numeric",
  }).format(new Date())

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("complaints book, store routes (S2.2 to S2.5)", () => {
      let publishableKey: string
      const filed: { id: string }[] = []
      // The app outlives each test, so the listener is added once.
      let listening = false

      beforeEach(async () => {
        sent.length = 0
        resendStatus = 200
        filed.length = 0

        const {
          result: [apiKey],
        } = await createApiKeysWorkflow(getContainer()).run({
          input: {
            api_keys: [{ title: "Test", type: "publishable", created_by: "" }],
          },
        })
        publishableKey = apiKey.token

        const ubigeo = getContainer().resolve<UbigeoShippingModuleService>(
          UBIGEO_SHIPPING_MODULE,
        )
        const departamento = await ubigeo.createUbigeoDepartamentos({
          code: "15",
          name: "Lima",
          iso_3166_2: "pe-lim",
        })
        const provincia = await ubigeo.createUbigeoProvincias({
          code: "1501",
          name: "Lima",
          departamento_id: departamento.id,
        })
        await ubigeo.createUbigeoDistritos({
          code: "150122",
          name: "Miraflores",
          provincia_id: provincia.id,
        })

        if (!listening) {
          listening = true
          getContainer()
            .resolve(Modules.EVENT_BUS)
            .subscribe("complaint.filed", async (event) => {
              filed.push(event.data as { id: string })
            })
        }
      })

      const store = (headers: Record<string, string> = {}) => ({
        headers: { "x-publishable-api-key": publishableKey, ...headers },
        validateStatus: () => true,
      })
      const file = (body: unknown, headers?: Record<string, string>) =>
        api.post("/store/complaints", body, store(headers))
      const read = (number: string, token?: string) =>
        api.get(
          `/store/complaints/${number}`,
          store(token ? { "x-complaint-access-token": token } : {}),
        )
      const number = (sequence: number) => `00000000${sequence}-${year()}`

      const copyAlerts = async () => {
        const notifications = await getContainer()
          .resolve(Modules.NOTIFICATION)
          .listNotifications({ channel: "admin-alert" })
        return notifications
          .map((notification) => String(notification.data?.text))
          .filter((text) => text.includes("copia"))
      }

      const settle = () => new Promise((done) => setTimeout(done, 500))

      it("files a sheet, answers 201 and emails the copy", async () => {
        const response = await file(form())

        expect(response.status).toBe(201)
        expect(response.headers["cache-control"]).toBe("no-store")
        expect(response.data).toEqual({
          complaint: {
            number: number(1),
            filed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.+Z$/),
            response_due_date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
            access_token: expect.stringMatching(/^[0-9a-f-]{36}$/),
            copy: "sent",
          },
        })
        expect(sent).toHaveLength(1)
        expect(sent[0].to).toEqual(["ana@example.com"])
        expect(sent[0].subject).toBe(
          `Copia de tu Hoja de Reclamación ${number(1)}`,
        )
        expect(sent[0].text).toContain("Miraflores")
        expect(sent[0].text).toContain("No encienden")

        await settle()
        expect(filed).toHaveLength(1)
        expect(filed[0].id).toEqual(expect.any(String))

        const next = await file(form(2))
        expect(next.data.complaint.number).toBe(number(2))
      })

      it("answers 200 with the same sheet for the same submission, once", async () => {
        const first = await file(form())
        const again = await file({
          ...form(),
          consumer: { ...form().consumer, email: " ANA@example.com " },
        })

        expect(again.status).toBe(200)
        expect(again.data).toEqual(first.data)
        expect(sent).toHaveLength(1)
        await settle()
        expect(filed).toHaveLength(1)
      })

      it("files two concurrent posts of one submission once", async () => {
        const [a, b] = await Promise.all([file(form()), file(form())])

        expect([a.status, b.status].sort()).toEqual([200, 201])
        expect(a.data.complaint.number).toBe(number(1))
        expect(b.data.complaint.number).toBe(number(1))
        expect(sent).toHaveLength(1)
        await settle()
        expect(filed).toHaveLength(1)

        const next = await file(form(2))
        expect(next.data.complaint.number).toBe(number(2))
      })

      it("answers 409 for the same submission with another body", async () => {
        await file(form())
        const response = await file({
          ...form(),
          claim: { ...form().claim, detail: "secreto distinto" },
        })

        expect(response.status).toBe(409)
        expect(JSON.stringify(response.data)).not.toContain("secreto")
        expect(sent).toHaveLength(1)
      })

      it("refuses every invalid group with 400, echoing nothing", async () => {
        const base = form()
        const invalid: unknown[] = [
          { ...base, secreto: "secreto" },
          { ...base, declaration_accepted: false },
          { ...base, response_channel: "secreto" },
          { ...base, submission_id: "secreto" },
          {
            ...base,
            consumer: { ...base.consumer, email: "secreto@" },
          },
          {
            ...base,
            consumer: { ...base.consumer, document_number: "secreto" },
          },
          {
            ...base,
            consumer: {
              ...base.consumer,
              guardian: { full_name: "Rosa", phone: "secreto" },
            },
          },
          { ...base, goods: { ...base.goods, claimed_amount: 1.234 } },
          { ...base, goods: { ...base.goods, order_number: "secreto" } },
          { ...base, claim: { ...base.claim, detail: " " } },
          {
            ...base,
            claim: { ...base.claim, request: "secreto".repeat(400) },
          },
          {
            ...base,
            consumer: { ...base.consumer, distrito_code: "999999" },
          },
        ]

        for (const body of invalid) {
          const response = await file(body)
          expect([response.status, response.data.type]).toEqual([
            400,
            "invalid_data",
          ])
          expect(JSON.stringify(response.data)).not.toContain("secreto")
        }
        expect(sent).toHaveLength(0)

        // No refusal consumed a number.
        const response = await file(form())
        expect(response.data.complaint.number).toBe(number(1))
      })

      it("answers 201 pending and alerts the owner when the email fails", async () => {
        resendStatus = 500
        const response = await file(form())

        expect(response.status).toBe(201)
        expect(response.data.complaint.copy).toBe("pending")
        await settle()
        expect(await copyAlerts()).toEqual([
          `Migeanje Store: no se pudo enviar por correo la copia del reclamo ${number(1)}. Reenvíala desde el panel.`,
        ])

        resendStatus = 200
        const again = await file(form())
        expect([again.status, again.data.complaint.copy]).toEqual([
          200,
          "pending",
        ])
        expect(sent).toHaveLength(0)
      })

      it("answers 429 to the 31st filing of an hour from one address", async () => {
        const headers = {
          "x-storefront-secret": "complaints-test-secret",
          "x-forwarded-for": "203.0.113.20",
        }
        for (let i = 0; i < 30; i++) {
          expect((await file({}, headers)).status).toBe(400)
        }
        const response = await file(form(), headers)

        expect(response.status).toBe(429)
        expect(response.data).toEqual({
          code: "throttled",
          type: "too_many_requests",
          message: THROTTLED,
        })
        const other = await file(form(), {
          ...headers,
          "x-forwarded-for": "203.0.113.21",
        })
        expect(other.status).toBe(201)
      })

      it("keeps the book open with Redis down", async () => {
        const down = new Redis("redis://127.0.0.1:1", {
          lazyConnect: true,
          maxRetriesPerRequest: 0,
          retryStrategy: () => null,
        })
        down.on("error", () => undefined)
        setRedisClient(down)
        try {
          const response = await file(form())
          expect([response.status, response.data.complaint.copy]).toEqual([
            201,
            "sent",
          ])
        } finally {
          setRedisClient(null)
          down.disconnect()
        }
      })

      it("shows the constancia for one hour, to the token only", async () => {
        const { complaint } = (await file(form())).data

        const response = await read(complaint.number, complaint.access_token)
        expect(response.status).toBe(200)
        expect(response.headers["cache-control"]).toBe("no-store")
        expect(response.data).toEqual({
          complaint: {
            number: complaint.number,
            filed_at: complaint.filed_at,
            response_due_date: complaint.response_due_date,
            response_channel: "email",
            copy_sent_at: expect.any(String),
            provider: {
              trade_name: "Migeanje Store",
              legal_name: response.data.complaint.provider.legal_name,
              ruc: response.data.complaint.provider.ruc,
              address: response.data.complaint.provider.address,
            },
            consumer: {
              ...form().consumer,
              departamento_name: "Lima",
              provincia_name: "Lima",
              distrito_name: "Miraflores",
            },
            goods: { ...form().goods, currency_code: "pen" },
            claim: form().claim,
          },
        })

        const refusals = [
          await read(complaint.number),
          await read(complaint.number, uuid(9)),
          await read(number(2), complaint.access_token),
          await read("secreto", complaint.access_token),
        ]

        await getContainer()
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw(
            "update complaint set filed_at = filed_at - interval '61 minutes' where number = ?",
            [complaint.number],
          )
        refusals.push(await read(complaint.number, complaint.access_token))

        for (const refusal of refusals) {
          expect(refusal.status).toBe(404)
          expect(refusal.data).toEqual(refusals[0].data)
          expect(refusal.headers["cache-control"]).toBe("no-store")
        }
      })
    })
  },
})
