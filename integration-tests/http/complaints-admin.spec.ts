/**
 * The admin API of the Libro de Reclamaciones (ADR 0006 decisions 5 and 6).
 * Alerts are captured in process and emails stay on the local provider.
 */
import { randomUUID } from "node:crypto"
import { Modules } from "@medusajs/framework/utils"
import { createUserAccountWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { limaDate } from "../../src/lib/lima-date"
import { quitRedisClient } from "../../src/lib/redis-client"
import { COMPLAINTS_MODULE } from "../../src/modules/complaints"
import { sheet } from "../../src/modules/complaints/__tests__/fixtures"
import type { ComplaintSheet } from "../../src/modules/complaints/domain/sheet"
import type ComplaintsModuleService from "../../src/modules/complaints/service"

const mockAlert = jest.fn()
jest.mock("../../src/lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockAlert(...args),
  alertOncePerHour: () => {},
}))

/** Counts the emails; `down` makes them fail before the provider, `delay` slow. */
const mockEmail = {
  down: false,
  delay: 0,
  sent: [] as Record<string, unknown>[],
}
jest.mock("../../src/workflows/complaints/deliver-email", () => {
  const actual = jest.requireActual(
    "../../src/workflows/complaints/deliver-email",
  )
  return {
    deliverComplaintEmail: async (
      container: unknown,
      message: Record<string, unknown>,
    ) => {
      await new Promise((done) => setTimeout(done, mockEmail.delay))
      if (mockEmail.down) throw new Error("The complaints email was not sent")
      const delivered = await actual.deliverComplaintEmail(container, message)
      mockEmail.sent.push(message)
      return delivered
    },
  }
})

jest.setTimeout(240 * 1000)

const DAY_MS = 24 * 60 * 60 * 1000

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("Complaints admin API (ADR 0006 decisions 5 and 6)", () => {
      let token: string
      const config = () => ({
        headers: { authorization: `Bearer ${token}` },
        validateStatus: () => true,
      })
      const get = (url: string) => api.get(url, config())
      const post = (url: string, body: unknown = {}) =>
        api.post(url, body, config())

      beforeAll(async () => {
        const credentials = {
          email: "admin@example.com",
          password: "admin-test-password",
        }
        const registered = await api.post(
          "/auth/user/emailpass/register",
          credentials,
        )
        const claims = JSON.parse(
          Buffer.from(
            registered.data.token.split(".")[1],
            "base64url",
          ).toString(),
        )
        await createUserAccountWorkflow(getContainer()).run({
          input: {
            authIdentityId: claims.auth_identity_id,
            userData: { email: credentials.email },
          },
        })
        const login = await api.post("/auth/user/emailpass", credentials)
        token = login.data.token
      })

      beforeEach(() => {
        mockAlert.mockReset().mockResolvedValue(undefined)
        mockEmail.down = false
        mockEmail.delay = 0
        mockEmail.sent = []
      })

      afterAll(async () => {
        await quitRedisClient()
      })

      /** Files a sheet as if `daysAgo` days back. */
      const file = async (over: Partial<ComplaintSheet> = {}, daysAgo = 0) => {
        const service =
          getContainer().resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
        const internal = service as unknown as { clock_: () => Date }
        const clock = internal.clock_
        internal.clock_ = () => new Date(Date.now() - daysAgo * DAY_MS)
        try {
          const { complaint } = await service.file(
            { ...sheet, ...over },
            { submission_id: randomUUID(), submission_hash: "a".repeat(64) },
          )
          return complaint
        } finally {
          internal.clock_ = clock
        }
      }

      const answer = (id: string, body: object) =>
        post(`/admin/complaints/${id}/answers`, body)
      const retry = (id: string, answerId: string) =>
        post(`/admin/complaints/${id}/answers/${answerId}/send`)
      const today = () => limaDate(new Date())
      const daysFromNow = (days: number) =>
        limaDate(new Date(Date.now() + days * DAY_MS))
      const numbers = (response: { data: { complaints: object[] } }) =>
        response.data.complaints.map(
          (complaint) => (complaint as { number: string }).number,
        )

      it("refuses a request without a user", async () => {
        const { id } = await file()
        const anonymous = { validateStatus: () => true }

        for (const url of ["/admin/complaints", `/admin/complaints/${id}`]) {
          expect((await api.get(url, anonymous)).status).toBe(401)
        }
        for (const url of [
          `/admin/complaints/${id}/answers`,
          `/admin/complaints/${id}/copy`,
          `/admin/complaints/${id}/answers/cmplans_1/send`,
        ]) {
          expect((await api.post(url, {}, anonymous)).status).toBe(401)
        }
      })

      it("sends one copy for two resends at once, and another one later", async () => {
        const { id } = await file()
        mockEmail.delay = 600

        const first = post(`/admin/complaints/${id}/copy`)
        await new Promise((done) => setTimeout(done, 300))
        const both = await Promise.all([
          first,
          post(`/admin/complaints/${id}/copy`),
        ])

        expect(both.map(({ data }) => data)).toEqual([
          { copy: "sent" },
          { copy: "sent" },
        ])
        expect(mockEmail.sent).toHaveLength(1)
        await post(`/admin/complaints/${id}/copy`)
        expect(mockEmail.sent).toHaveLength(2)
      })

      it("keeps and sends one answer for a double click", async () => {
        const { id } = await file()

        const both = await Promise.all(
          [1, 2].map(() => answer(id, { body: "Atendido" })),
        )

        expect(both.map(({ status }) => status)).toEqual([201, 201])
        const { data } = await get(`/admin/complaints/${id}`)
        expect(data.complaint.answers).toHaveLength(1)
        expect(mockEmail.sent).toHaveLength(1)
        await answer(id, { body: "Atendido, con más detalle" })
        expect(mockEmail.sent).toHaveLength(2)
      })

      it("lists open sheets by due date, then answered ones, with filters and pages", async () => {
        const recent = await file()
        const late = await file({ kind: "queja" }, 60)
        const older = await file({ response_channel: "carta" }, 10)
        const done = await file({ response_channel: "carta" }, 3)
        await answer(done.id, { body: "Atendido", delivered_on: today() })

        const all = await get("/admin/complaints")

        expect(all.status).toBe(200)
        expect(all.data).toMatchObject({ count: 4, limit: 20, offset: 0 })
        expect(numbers(all)).toEqual([
          late.number,
          older.number,
          recent.number,
          done.number,
        ])
        expect(all.data.complaints[0]).toEqual({
          id: late.id,
          number: late.number,
          kind: "queja",
          filed_at: late.filed_at.toISOString(),
          response_due_date: late.response_due_date,
          business_days_left: expect.any(Number),
          consumer_name: "Ana Quispe",
          response_channel: "email",
          state: "filed",
          conditions: ["copy_pending", "overdue"],
          copy_sent_at: null,
          answered_at: null,
        })
        expect(all.data.complaints[0].business_days_left).toBeLessThan(0)
        expect(all.data.complaints[3].business_days_left).toBeNull()

        const list = async (query: string) =>
          numbers(await get(`/admin/complaints?${query}`))
        expect(await list("state=answered")).toEqual([done.number])
        expect(await list("state=filed&overdue=false")).toEqual([
          older.number,
          recent.number,
        ])
        expect(await list("overdue=true")).toEqual([late.number])
        expect(await list(`q=${older.number}`)).toEqual([older.number])
        expect(await list(`year=${recent.year}&q=${recent.number}`)).toEqual([
          recent.number,
        ])
        expect(await list("year=1999")).toEqual([])
        const page = await get("/admin/complaints?limit=2&offset=1")
        expect(page.data).toMatchObject({ count: 4, limit: 2, offset: 1 })
        expect(numbers(page)).toEqual([older.number, recent.number])
      })

      it("answers 400 to a bad query", async () => {
        for (const query of [
          "limit=0",
          "limit=101",
          "offset=-1",
          "state=open",
          "overdue=yes",
          "year=26",
          "q=abc",
          "q=000000000000000",
          "color=red",
        ]) {
          const response = await get(`/admin/complaints?${query}`)

          expect({ query, status: response.status }).toEqual({
            query,
            status: 400,
          })
          expect(response.data.type).toBe("invalid_data")
        }
      })

      it("shows a sheet without its secrets, and 404 for an unknown id", async () => {
        const filed = await file()

        const response = await get(`/admin/complaints/${filed.id}`)

        expect(response.status).toBe(200)
        expect(response.data.complaint).toMatchObject({
          number: filed.number,
          provider: { trade_name: "Migeanje Store" },
          consumer: { first_name: "Ana", guardian: null },
          goods: { claimed_amount: 129.9, currency_code: "pen" },
          claim: { kind: "reclamo", detail: "No encienden" },
          copy_attempts: 0,
          answers: [],
        })
        expect(JSON.stringify(response.data)).not.toContain(filed.access_token)
        expect(JSON.stringify(response.data)).not.toContain(filed.submission_id)
        expect(JSON.stringify(response.data)).not.toContain("a".repeat(64))
        expect((await get("/admin/complaints/cmpl_missing")).status).toBe(404)
        expect((await answer("cmpl_missing", { body: "Hola" })).status).toBe(
          404,
        )
        expect((await post("/admin/complaints/cmpl_missing/copy")).status).toBe(
          404,
        )
      })

      it("answers by email and keeps the proof", async () => {
        const filed = await file({}, 60)

        const response = await answer(filed.id, { body: "Lo cambiaremos" })

        expect(response.status).toBe(201)
        const [sent] = response.data.complaint.answers
        expect(sent).toMatchObject({
          body: "Lo cambiaremos",
          channel: "email",
          delivery_attempts: 1,
          communicated_at: expect.any(String),
          recorded_by: expect.stringContaining("user_"),
        })
        expect(response.data.complaint).toMatchObject({
          state: "answered",
          business_days_left: null,
          conditions: ["copy_pending", "answered_late"],
          answered_at: sent.communicated_at,
        })
        const [stored] = await getContainer()
          .resolve(Modules.NOTIFICATION)
          .listNotifications({ resource_id: filed.id } as object)
        expect(stored).toMatchObject({
          status: "success",
          to: "ana@example.com",
          data: {
            answer_id: sent.id,
            subject: `Respuesta a tu Hoja de Reclamación ${filed.number}`,
            text: expect.stringContaining("Lo cambiaremos"),
          },
        })
        expect((await retry(filed.id, sent.id)).data.type).toBe("not_allowed")
        expect(mockEmail.sent).toHaveLength(1)
        expect(mockAlert).not.toHaveBeenCalled()
      })

      it("keeps a failed answer, alerts the owner and sends it once on retry", async () => {
        const filed = await file()
        mockEmail.down = true

        const response = await answer(filed.id, { body: "Lo cambiaremos" })

        expect(response.status).toBe(201)
        expect(response.data.complaint).toMatchObject({
          state: "filed",
          answered_at: null,
          conditions: ["copy_pending", "answer_delivery_pending"],
        })
        const [pending] = response.data.complaint.answers
        expect(pending).toMatchObject({
          communicated_at: null,
          delivery_attempts: 1,
        })
        expect(mockAlert).toHaveBeenCalledTimes(1)
        expect(mockAlert.mock.calls[0][1].text).toContain(filed.number)
        expect(mockAlert.mock.calls[0][1].text).not.toContain("Ana")

        const failedAgain = await retry(filed.id, pending.id)
        expect(failedAgain.status).toBe(200)
        expect(failedAgain.data.complaint.answers[0]).toMatchObject({
          communicated_at: null,
          delivery_attempts: 2,
        })

        mockEmail.down = false
        const clicks = await Promise.all([
          retry(filed.id, pending.id),
          retry(filed.id, pending.id),
        ])

        expect(clicks.map(({ status }) => status).sort()).toEqual([200, 400])
        expect(mockEmail.sent).toHaveLength(1)
        const after = await get(`/admin/complaints/${filed.id}`)
        expect(after.data.complaint.state).toBe("answered")
        expect(after.data.complaint.answers[0]).toMatchObject({
          communicated_at: expect.any(String),
          delivery_attempts: 3,
        })
      })

      it("refuses an answer that breaks a rule", async () => {
        const email = await file()
        const letter = await file({ response_channel: "carta" })

        const refused = [
          await answer(email.id, { body: "Hola", delivered_on: today() }),
          await answer(email.id, { body: "  " }),
          await answer(email.id, { body: "Hola", channel: "carta" }),
          await answer(email.id, {}),
          await answer(letter.id, { body: "Hola" }),
          await answer(letter.id, {
            body: "Hola",
            delivered_on: daysFromNow(-1),
          }),
          await answer(letter.id, {
            body: "Hola",
            delivered_on: daysFromNow(1),
          }),
          await answer(letter.id, { body: "Hola", delivered_on: "ayer" }),
        ]

        for (const response of refused) {
          expect(response.status).toBe(400)
          expect(response.data.type).toBe("invalid_data")
        }
        expect((await get("/admin/complaints?state=answered")).data.count).toBe(
          0,
        )
        expect(mockEmail.sent).toHaveLength(0)
      })

      it("records a letter with its date and sends no email", async () => {
        const filed = await file({ response_channel: "carta" })

        const response = await answer(filed.id, {
          body: "Entregada en mano",
          delivered_on: today(),
        })

        expect(response.status).toBe(201)
        expect(response.data.complaint).toMatchObject({
          state: "answered",
          answered_at: `${today()}T05:00:00.000Z`,
        })
        const [letter] = response.data.complaint.answers
        expect(letter).toMatchObject({
          channel: "carta",
          delivery_attempts: 0,
        })
        expect((await retry(filed.id, letter.id)).status).toBe(400)
        expect(mockEmail.sent).toHaveLength(0)
      })

      it("answers 404 for an answer of another sheet", async () => {
        const first = await file()
        const second = await file()
        mockEmail.down = true
        const response = await answer(first.id, { body: "Hola" })
        const [pending] = response.data.complaint.answers
        mockEmail.down = false

        expect((await retry(second.id, pending.id)).status).toBe(404)
        expect((await retry(first.id, "cmplans_missing")).status).toBe(404)
        expect(mockEmail.sent).toHaveLength(0)
      })

      it("sends the copy again on request", async () => {
        const filed = await file()
        const copy = () => post(`/admin/complaints/${filed.id}/copy`)

        mockEmail.down = true
        expect((await copy()).data).toEqual({ copy: "pending" })

        mockEmail.down = false
        const sent = await copy()
        expect(sent.status).toBe(200)
        expect(sent.data).toEqual({ copy: "sent" })
        expect((await copy()).data).toEqual({ copy: "sent" })
        expect(mockEmail.sent).toHaveLength(2)
        const after = await get(`/admin/complaints/${filed.id}`)
        expect(after.data.complaint).toMatchObject({
          copy_attempts: 3,
          copy_sent_at: expect.any(String),
          conditions: [],
        })
      })
    })
  },
})
