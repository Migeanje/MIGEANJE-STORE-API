import { MedusaError } from "@medusajs/framework/utils"
import {
  moduleIntegrationTestRunner,
  TestDatabaseUtils,
} from "@medusajs/test-utils"
import ComplaintsModule, { COMPLAINTS_MODULE } from ".."
import { conditionsOf } from "../domain/state"
import ComplaintsModuleService from "../service"
import { sheet } from "./fixtures"

jest.setTimeout(120 * 1000)

const provider = {
  trade_name: "Migeanje Store",
  legal_name: "Migeanje SAC",
  ruc: "20131312955",
  address: "Av. Arequipa 100",
}

// Tuesday 2026-12-01, 10:00 in Lima.
const START = "2026-12-01T15:00:00.000Z"

// Instants the module's clock returns first; then `now` for ever.
let queued: string[] = []
let now = START
const clock = () => new Date(queued.shift() ?? now)

const submission = (n: number, hash = "a") => ({
  submission_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  submission_hash: hash.repeat(64),
})

// The module runner connects to its database but never creates it.
const DB_NAME = "medusa-complaints-integration"

beforeAll(async () => {
  await TestDatabaseUtils.dbTestUtilFactory().create(DB_NAME)
})

beforeEach(() => {
  queued = []
  now = START
})

const rejectsWithType = async (promise: Promise<unknown>, type: string) => {
  await expect(promise).rejects.toMatchObject({ type })
}

moduleIntegrationTestRunner<ComplaintsModuleService>({
  moduleName: COMPLAINTS_MODULE,
  dbName: DB_NAME,
  resolve: "./src/modules/complaints",
  moduleOptions: { provider, clock },
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = <T = Record<string, unknown>>(query: string) =>
      MikroOrmWrapper.forkManager().execute(query) as Promise<T[]>

    const counters = () =>
      sql("select year, last_sequence from complaint_counter order by year")

    const file = async (n: number, at = START, input = sheet) => {
      now = at
      return (await service.file(input, submission(n))).complaint
    }

    const carta = { ...sheet, response_channel: "carta" as const }

    describe("file", () => {
      it("exposes its linkable keys", () => {
        expect(Object.keys(ComplaintsModule.linkable).sort()).toEqual([
          "complaint",
          "complaintAnswer",
          "complaintCounter",
        ])
      })

      it("stores the whole sheet with what the server sets", async () => {
        const { complaint, created } = await service.file(sheet, submission(1))
        expect(created).toBe(true)
        expect(complaint).toMatchObject({
          ...sheet,
          ...submission(1),
          currency_code: "pen",
          number: "000000001-2026",
          year: 2026,
          sequence: 1,
          filed_at: new Date(START),
          response_due_date: "2026-12-22",
          provider_trade_name: "Migeanje Store",
          provider_legal_name: "Migeanje SAC",
          provider_ruc: "20131312955",
          provider_address: "Av. Arequipa 100",
          copy_sent_at: null,
          copy_attempts: 0,
          answered_at: null,
        })
        expect(complaint.id).toMatch(/^cmpl_/)
        expect(complaint.access_token).toMatch(/^[0-9a-f-]{36}$/)
      })

      it("stores no currency without an amount", async () => {
        const stored = await file(1, START, { ...sheet, claimed_amount: null })
        expect(stored.claimed_amount).toBeNull()
        expect(stored.currency_code).toBeNull()
      })

      it("numbers 1, 2, 3", async () => {
        const numbers = [await file(1), await file(2), await file(3)]
        expect(numbers.map(({ number }) => number)).toEqual([
          "000000001-2026",
          "000000002-2026",
          "000000003-2026",
        ])
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 3 }])
      })

      it("gives 10 concurrent filings 1 to 10 without gaps", async () => {
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, i) =>
            service.file(sheet, submission(i + 1)),
          ),
        )
        expect(
          results.map((r) => r.complaint.sequence).sort((a, b) => a - b),
        ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 10 }])
      })

      it("restarts at 1 in a new Lima year, due across it", async () => {
        await file(1, "2027-01-01T04:30:00Z")
        const next = await file(2, "2027-01-01T05:00:00Z")
        expect(next.number).toBe("000000001-2027")
        const [first] = await sql(
          "select number, response_due_date from complaint where year = 2026",
        )
        expect(first).toEqual({
          number: "000000001-2026",
          response_due_date: "2027-01-21",
        })
      })

      it("takes the new year when it turns while waiting for the lock", async () => {
        // Read for the year, then after the lock, already in 2027.
        queued = ["2027-01-01T04:59:59.999Z"]
        const stored = await file(1, "2027-01-01T05:00:01Z")
        expect(stored.number).toBe("000000001-2027")
        expect(stored.filed_at).toEqual(new Date("2027-01-01T05:00:01Z"))
        expect(await counters()).toEqual([{ year: 2027, last_sequence: 1 }])
      })

      it("consumes no number when the insert fails, and leaks no data", async () => {
        await file(1)
        // A row already holding number 2, which the counter does not know.
        await sql(`insert into complaint
          select * from jsonb_populate_record(null::complaint, (
            select to_jsonb(c) || '{"id": "cmpl_taken", "sequence": 2,
              "number": "000000002-2026",
              "submission_id": "00000000-0000-4000-8000-000000000099"}'
            from complaint c))`)
        const error = await service
          .file(sheet, submission(2))
          .catch((e: Error) => e)
        expect(error).toMatchObject({ type: MedusaError.Types.DB_ERROR })
        const text = `${(error as Error).message}${(error as Error).stack}`
        for (const value of ["Ana", "Quispe", "12345678", "example.com"]) {
          expect(text).not.toContain(value)
        }
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 1 }])
        await sql("delete from complaint where id = 'cmpl_taken'")
        expect((await file(2)).sequence).toBe(2)
      })

      it("stores no sheet when the counter fails at commit", async () => {
        await sql(
          `create function boom() returns trigger language plpgsql
           as $$ begin raise exception 'boom'; end $$`,
        )
        await sql(
          `create constraint trigger boom after insert or update
           on complaint_counter deferrable initially deferred
           for each row execute function boom()`,
        )
        try {
          await rejectsWithType(
            service.file(sheet, submission(1)),
            MedusaError.Types.DB_ERROR,
          )
          expect(await sql("select number from complaint")).toEqual([])
        } finally {
          await sql("drop function boom() cascade")
        }
      })

      it("returns the stored sheet for the same id and hash", async () => {
        const first = await service.file(sheet, submission(1))
        now = "2026-12-02T15:00:00Z"
        const again = await service.file(sheet, submission(1))
        expect(again.created).toBe(false)
        expect(again.complaint).toEqual(first.complaint)
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 1 }])
      })

      it("refuses the same id with another hash as a conflict", async () => {
        await file(1)
        await rejectsWithType(
          service.file(sheet, submission(1, "b")),
          MedusaError.Types.CONFLICT,
        )
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 1 }])
      })

      it("files one sheet for concurrent posts of one submission", async () => {
        const results = await Promise.all(
          Array.from({ length: 5 }, () => service.file(sheet, submission(1))),
        )
        expect(results.filter((r) => r.created)).toHaveLength(1)
        expect(new Set(results.map((r) => r.complaint.id)).size).toBe(1)
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 1 }])
        expect((await file(2)).sequence).toBe(2)
      })

      it("lets one of two concurrent bodies of one id win", async () => {
        const results = await Promise.allSettled([
          service.file(sheet, submission(1, "a")),
          service.file(sheet, submission(1, "b")),
        ])
        expect(results.map((r) => r.status).sort()).toEqual([
          "fulfilled",
          "rejected",
        ])
        expect(results.find((r) => r.status === "rejected")).toMatchObject({
          reason: { type: MedusaError.Types.CONFLICT },
        })
        expect(await counters()).toEqual([{ year: 2026, last_sequence: 1 }])
      })

      it("refuses an invalid sheet without consuming a number", async () => {
        await rejectsWithType(
          service.file({ ...sheet, claim_detail: " " }, submission(1)),
          MedusaError.Types.INVALID_DATA,
        )
        expect(await counters()).toEqual([])
      })
    })

    describe("database checks", () => {
      it.each([
        "number = '1-2026'",
        "year = 999",
        "sequence = 0",
        "submission_id = 'x'",
        "submission_hash = 'x'",
        "access_token = 'x'",
        "response_due_date = 'soon'",
        "kind = 'other'",
        "response_channel = 'sms'",
        "declaration_accepted = false",
        "copy_attempts = -1",
        "provider_trade_name = ' '",
        "provider_legal_name = ' '",
        "provider_ruc = '123'",
        "provider_address = ''",
        "consumer_first_name = ' '",
        "consumer_first_name = repeat('a', 61)",
        "consumer_last_name = repeat('a', 61)",
        "consumer_document_number = '123'",
        "consumer_document_type = 'ce', consumer_document_number = 'abc'",
        "consumer_email = 'A@x.pe'",
        "consumer_email = ' a@x.pe'",
        "consumer_email = repeat('a', 255)",
        "consumer_phone = '1'",
        "consumer_address_line = repeat('a', 151)",
        "consumer_distrito_code = '1'",
        "consumer_departamento_name = ''",
        "consumer_provincia_name = ''",
        "consumer_distrito_name = ''",
        "guardian_address = 'x'",
        "guardian_phone = '987654321'",
        "guardian_email = 'a@x.pe'",
        "guardian_full_name = repeat('a', 121)",
        "guardian_full_name = 'Rosa', guardian_address = repeat('a', 151)",
        "guardian_full_name = 'Rosa', guardian_phone = 'x'",
        "guardian_full_name = 'Rosa', guardian_email = 'A@x.pe'",
        "goods_type = 'other'",
        "goods_order_number = 'MG-1'",
        "goods_description = repeat('a', 501)",
        "claimed_amount = -1",
        "claimed_amount = null",
        "currency_code = null",
        "currency_code = 'PEN'",
        "claim_detail = repeat('a', 4001)",
        "claim_request = repeat('a', 2001)",
      ])("refuse %s on a sheet", async (change) => {
        await file(1)
        await expect(
          sql(`update complaint set ${change}`),
        ).rejects.toMatchObject({
          code: "23514",
        })
      })

      it.each([
        "body = ' '",
        "body = repeat('a', 4001)",
        "channel = 'sms'",
        "delivery_attempts = -1",
        "delivery_attempts = 1",
        "recorded_by = ' '",
      ])("refuse %s on a carta answer", async (change) => {
        const { id } = await file(1, START, carta)
        await service.appendAnswer(
          id,
          { body: "Hecho", delivered_on: "2026-12-01" },
          "user_1",
        )
        await expect(
          sql(`update complaint_answer set ${change}`),
        ).rejects.toMatchObject({ code: "23514" })
      })

      it.each(["year = 999", "last_sequence = 0"])(
        "refuse %s on a counter",
        async (change) => {
          await file(1)
          await expect(
            sql(`update complaint_counter set ${change}`),
          ).rejects.toMatchObject({ code: "23514" })
        },
      )

      it.each(["number", "sequence", "submission_id"])(
        "keep %s unique",
        async (column) => {
          await file(1)
          await file(2)
          await expect(
            sql(`update complaint set ${column} =
              (select ${column} from complaint where sequence = 1)
              where sequence = 2`),
          ).rejects.toMatchObject({ code: "23505" })
        },
      )
    })

    describe("retrieveForConstancia", () => {
      const notFound = {
        type: MedusaError.Types.NOT_FOUND,
        message: "Complaint not found",
      }

      it("answers during the first hour only", async () => {
        const { number, access_token, id } = await file(1)
        await expect(
          service.retrieveForConstancia(
            number,
            access_token,
            new Date("2026-12-01T15:59:59.999Z"),
          ),
        ).resolves.toMatchObject({ id, number })
        now = "2026-12-01T16:00:00.000Z"
        await expect(
          service.retrieveForConstancia(number, access_token),
        ).rejects.toMatchObject(notFound)
      })

      it("answers the same for a wrong number or token", async () => {
        const { number, access_token } = await file(1)
        for (const [n, token] of [
          ["000000002-2026", access_token],
          ["x\u0000", access_token],
          [number, "00000000-0000-4000-8000-000000000000"],
          [number, "short"],
          [number, ""],
          [number, undefined as unknown as string],
        ]) {
          await expect(
            service.retrieveForConstancia(n, token),
          ).rejects.toMatchObject(notFound)
        }
      })
    })

    describe("copy", () => {
      it("lets one of two concurrent claims win", async () => {
        const { id } = await file(1)
        const claims = await Promise.all([
          service.claimCopyAttempt(id, 0),
          service.claimCopyAttempt(id, 0),
        ])
        expect(claims.sort()).toEqual([1, null])
        expect(await service.claimCopyAttempt(id, 1)).toBe(2)
      })

      it("is marked sent once, after which only a resend claims", async () => {
        const { id } = await file(1)
        const at = new Date("2026-12-01T15:01:00Z")
        expect(await service.markCopySent(id, at)).toBe(true)
        expect(await service.markCopySent(id, new Date())).toBe(false)
        expect(await service.claimCopyAttempt(id, 0)).toBeNull()
        const resends = await Promise.all([
          service.claimCopyResend(id, 0),
          service.claimCopyResend(id, 0),
        ])
        expect(resends.sort()).toEqual([1, null])
        expect((await service.getForAdmin(id)).copy_sent_at).toEqual(at)
      })

      it("claims nothing for an unknown sheet", async () => {
        expect(await service.claimCopyResend("cmpl_x", 0)).toBeNull()
        expect(await service.markCopySent("cmpl_x", new Date())).toBe(false)
      })
    })

    describe("answers", () => {
      it("keeps one answer when the same one is recorded twice", async () => {
        const { id } = await file(1)
        const twice = await Promise.all(
          [1, 2].map(() => service.appendAnswer(id, { body: "Hecho" }, "u_1")),
        )
        expect(twice[0].id).toBe(twice[1].id)
        const letter = (await file(2, START, carta)).id
        for (const delivered_on of ["2026-12-01", "2026-12-01"]) {
          await service.appendAnswer(
            letter,
            { body: "Hecho", delivered_on },
            "u_1",
          )
        }
        expect((await service.getForAdmin(letter)).answers).toHaveLength(1)
        await service.appendAnswer(id, { body: "Hecho del todo" }, "u_1")
        expect((await service.getForAdmin(id)).answers).toHaveLength(2)
      })

      it("records a letter delivered on the filing day, on time", async () => {
        const { id } = await file(1, START, carta)
        const answer = await service.appendAnswer(
          id,
          { body: "  Hecho  ", delivered_on: "2026-12-01" },
          "user_1",
        )
        expect(answer).toMatchObject({
          complaint_id: id,
          body: "Hecho",
          channel: "carta",
          communicated_at: new Date("2026-12-01T05:00:00Z"),
          delivery_attempts: 0,
          notification_id: null,
          recorded_by: "user_1",
        })
        const stored = await service.getForAdmin(id)
        expect(stored.answered_at).toEqual(new Date("2026-12-01T05:00:00Z"))
        expect(conditionsOf(stored, stored.answers, "2027-01-01")).toEqual([
          "copy_pending",
        ])
      })

      it("keeps the first answered_at and the answers in order", async () => {
        const { id } = await file(1, START, carta)
        now = "2026-12-03T15:00:00Z"
        await service.appendAnswer(
          id,
          { body: "Uno", delivered_on: "2026-12-03" },
          "user_1",
        )
        await service.appendAnswer(
          id,
          { body: "Dos", delivered_on: "2026-12-02" },
          "user_1",
          new Date("2026-12-04T15:00:00Z"),
        )
        const stored = await service.getForAdmin(id)
        expect(stored.answered_at).toEqual(new Date("2026-12-03T05:00:00Z"))
        expect(stored.answers.map(({ body }) => body)).toEqual(["Uno", "Dos"])
      })

      it.each([
        ["without a delivery date", undefined],
        ["delivered before filing", "2026-11-30"],
        ["delivered in the future", "2026-12-02"],
      ])("refuses a letter %s", async (_name, delivered_on) => {
        const { id } = await file(1, START, carta)
        await rejectsWithType(
          service.appendAnswer(id, { body: "Hecho", delivered_on }, "user_1"),
          MedusaError.Types.INVALID_DATA,
        )
        expect((await service.getForAdmin(id)).answers).toEqual([])
      })

      it("refuses a delivery date on email, a blank body or actor", async () => {
        const { id } = await file(1)
        for (const run of [
          () =>
            service.appendAnswer(
              id,
              { body: "Hecho", delivered_on: "2026-12-01" },
              "user_1",
            ),
          () => service.appendAnswer(id, { body: " " }, "user_1"),
          () => service.appendAnswer(id, { body: "Hecho" }, " "),
        ]) {
          await rejectsWithType(run(), MedusaError.Types.INVALID_DATA)
        }
        await rejectsWithType(
          service.appendAnswer("cmpl_x", { body: "Hecho" }, "user_1"),
          MedusaError.Types.NOT_FOUND,
        )
      })

      it("answers an email sheet only once the send succeeds", async () => {
        const { id } = await file(1)
        const answer = await service.appendAnswer(
          id,
          { body: "Hecho" },
          "user_1",
        )
        expect(answer).toMatchObject({
          channel: "email",
          communicated_at: null,
        })
        expect((await service.getForAdmin(id)).answered_at).toBeNull()

        const claims = await Promise.all([
          service.claimAnswerDelivery(answer.id, 0),
          service.claimAnswerDelivery(answer.id, 0),
        ])
        expect(claims.sort()).toEqual([1, null])

        const at = new Date("2026-12-02T15:00:00Z")
        expect(
          await service.markAnswerCommunicated(answer.id, at, "noti_1"),
        ).toBe(true)
        expect(
          await service.markAnswerCommunicated(answer.id, new Date(), "noti_2"),
        ).toBe(false)
        expect(await service.claimAnswerDelivery(answer.id, 1)).toBeNull()

        const second = await service.appendAnswer(id, { body: "Más" }, "user_1")
        await service.markAnswerCommunicated(
          second.id,
          new Date("2026-12-03T15:00:00Z"),
          "noti_3",
        )
        const stored = await service.getForAdmin(id)
        expect(stored.answered_at).toEqual(at)
        expect(stored.answers[0]).toMatchObject({
          communicated_at: at,
          notification_id: "noti_1",
          delivery_attempts: 1,
        })
      })

      it("never claims or marks a letter as an email", async () => {
        const { id } = await file(1, START, carta)
        const answer = await service.appendAnswer(
          id,
          { body: "Hecho", delivered_on: "2026-12-01" },
          "user_1",
        )
        expect(await service.claimAnswerDelivery(answer.id, 0)).toBeNull()
        expect(
          await service.markAnswerCommunicated(answer.id, new Date(), "n"),
        ).toBe(false)
      })
    })

    describe("admin reads", () => {
      // Filed in this order; due 12-22, 12-23, 12-24 and 2027-01-21.
      const seed = async () => {
        const late = await file(1, "2026-12-02T15:00:00Z", carta)
        const early = await file(2, "2026-12-01T15:00:00Z", carta)
        const old = await file(3, "2026-12-03T15:00:00Z", carta)
        const next = await file(4, "2027-01-01T05:00:00Z", carta)
        now = "2027-01-02T15:00:00Z"
        const answer = (id: string, delivered_on: string) =>
          service.appendAnswer(id, { body: "Ok", delivered_on }, "user_1")
        return { late, early, old, next, answer }
      }

      const list = async (
        filters: Record<string, unknown>,
        today = "2026-12-23",
      ) => {
        const { complaints, count } = await service.listForAdmin(
          { limit: 20, offset: 0, ...filters },
          today,
        )
        return { ids: complaints.map((c) => c.id), count }
      }

      it("lists open sheets by due date, then answered ones newest first", async () => {
        const { late, early, old, next, answer } = await seed()
        await answer(early.id, "2026-12-10")
        await answer(old.id, "2026-12-11")
        expect(await list({})).toEqual({
          ids: [late.id, next.id, old.id, early.id],
          count: 4,
        })
        expect(await list({ limit: 2, offset: 1 })).toEqual({
          ids: [next.id, old.id],
          count: 4,
        })
        expect(await list({ offset: 9 })).toEqual({ ids: [], count: 4 })
      })

      it("filters by state, overdue, year and number", async () => {
        const { late, early, old, next, answer } = await seed()
        await answer(old.id, "2026-12-11")
        expect((await list({ state: "filed" })).ids).toEqual([
          early.id,
          late.id,
          next.id,
        ])
        expect(await list({ state: "answered" })).toEqual({
          ids: [old.id],
          count: 1,
        })
        // Only `early` (due 12-22) is past its date on the 23rd.
        expect((await list({ overdue: true })).ids).toEqual([early.id])
        expect((await list({ overdue: false })).ids).toEqual([
          late.id,
          next.id,
          old.id,
        ])
        expect((await list({ year: 2027 })).ids).toEqual([next.id])
        expect((await list({ q: late.number })).ids).toEqual([late.id])
        expect((await list({ q: "000000002" })).ids).toEqual([early.id])
        expect((await list({ q: "%" })).count).toBe(0)
      })

      it("returns the sheets with their answers", async () => {
        const { early, answer } = await seed()
        await answer(early.id, "2026-12-10")
        const { complaints } = await service.listForAdmin(
          { state: "answered", limit: 1, offset: 0 },
          "2026-12-23",
        )
        expect(complaints[0]).toMatchObject({
          id: early.id,
          claimed_amount: 129.9,
          answers: [{ body: "Ok" }],
        })
        await rejectsWithType(
          service.getForAdmin("cmpl_x"),
          MedusaError.Types.NOT_FOUND,
        )
      })

      it("reports the open sheets to alert about", async () => {
        const { late, early, old, answer } = await seed()
        await answer(old.id, "2026-12-11")
        // Tuesday 22nd: `early` is due, `late` has 1 day, nothing else close.
        expect(await service.dueForAlerts("2026-12-22")).toEqual([
          {
            number: early.number,
            kind: "reclamo",
            response_due_date: "2026-12-22",
            business_days_left: 0,
          },
        ])
        // Friday 18th: 2 days for `early`, 3 for `late`.
        expect(await service.dueForAlerts("2026-12-18")).toEqual([
          expect.objectContaining({
            number: early.number,
            business_days_left: 2,
          }),
        ])
        expect(await service.dueForAlerts("2026-12-19")).toEqual([])
        // Saturday 26th: both overdue.
        expect(
          (await service.dueForAlerts("2026-12-26")).map((s) => [
            s.number,
            s.business_days_left,
          ]),
        ).toEqual([
          [early.number, -3],
          [late.number, -2],
        ])
      })
    })

    describe("immutability (ADR 0006 decision 7)", () => {
      const BLOCKED = ["create", "update", "delete", "softDelete", "restore"]
        .flatMap((verb) =>
          ["Complaints", "ComplaintAnswers", "ComplaintCounters"].map(
            (model) => `${verb}${model}`,
          ),
        )
        .sort()

      const methodNames = () => {
        const names = new Set<string>()
        let prototype = ComplaintsModuleService.prototype as object
        while (prototype !== Object.prototype) {
          for (const name of Object.getOwnPropertyNames(prototype)) {
            const { value } =
              Object.getOwnPropertyDescriptor(prototype, name) ?? {}
            if (typeof value === "function" && name !== "constructor") {
              names.add(name)
            }
          }
          prototype = Object.getPrototypeOf(prototype)
        }
        return [...names].sort()
      }

      it.each(BLOCKED)("%s throws and changes nothing", async (name) => {
        const stored = await file(1)
        const method = (
          service as unknown as Record<
            string,
            (input: unknown) => Promise<unknown>
          >
        )[name]
        await expect(method.call(service, { id: stored.id })).rejects.toThrow(
          /complaints book/,
        )
        expect(await service.getForAdmin(stored.id)).toEqual({
          ...stored,
          answers: [],
        })
      })

      it("has no other method that writes", () => {
        expect(methodNames()).toEqual(
          [
            ...BLOCKED,
            // Writes of the book.
            "file",
            "file_",
            "claimCopyAttempt",
            "claimCopyResend",
            "claimSheetCopy_",
            "markCopySent",
            "appendAnswer",
            "appendAnswer_",
            "claimAnswerDelivery",
            "markAnswerCommunicated",
            "markAnswerCommunicated_",
            // Reads.
            "retrieveForConstancia",
            "listForAdmin",
            "getForAdmin",
            "dueForAlerts",
            "findBySubmission_",
            "reader_",
            "transaction_",
            "retrieveComplaint",
            "retrieveComplaintAnswer",
            "retrieveComplaintCounter",
            "listComplaints",
            "listComplaintAnswers",
            "listComplaintCounters",
            "listAndCountComplaints",
            "listAndCountComplaintAnswers",
            "listAndCountComplaintCounters",
            // Medusa's event plumbing.
            "aggregatedEvents",
            "emitEvents_",
            "interceptEntityMutationEvents",
            // Added by Module().
            "__joinerConfig",
          ].sort(),
        )
      })
    })
  },
})
