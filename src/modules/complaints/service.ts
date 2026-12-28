import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  generateEntityId,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"
import { limaDate } from "../../lib/lima-date"
import {
  alertDaysLeft,
  dueDateFor,
  letterDeliveryInstant,
} from "./domain/deadline"
import { ComplaintRuleError } from "./domain/errors"
import {
  COMPLAINT_NUMBER_PATTERN,
  formatComplaintNumber,
} from "./domain/number"
import {
  answerBody,
  assertSubmission,
  type ComplaintKind,
  type ComplaintProvider,
  type ComplaintSheet,
  type ComplaintSubmission,
  type ResponseChannel,
  recordedBy,
  type ValidSheet,
  validateSheet,
} from "./domain/sheet"
import type { ComplaintState } from "./domain/state"
import Complaint from "./models/complaint"
import ComplaintAnswer from "./models/complaint-answer"
import ComplaintCounter from "./models/complaint-counter"

export type ComplaintsOptions = {
  provider?: ComplaintProvider
  /** Tests replace the clock. */
  clock?: () => Date
}

export type ComplaintRow = ValidSheet & {
  id: string
  number: string
  year: number
  sequence: number
  submission_id: string
  submission_hash: string
  access_token: string
  filed_at: Date
  response_due_date: string
  currency_code: string | null
  copy_sent_at: Date | null
  copy_attempts: number
  answered_at: Date | null
  provider_trade_name: string
  provider_legal_name: string | null
  provider_ruc: string | null
  provider_address: string | null
}

export type ComplaintAnswerRow = {
  id: string
  complaint_id: string
  body: string
  channel: ResponseChannel
  communicated_at: Date | null
  delivery_attempts: number
  notification_id: string | null
  recorded_by: string
  created_at: Date
}

export type ComplaintWithAnswers = ComplaintRow & {
  answers: ComplaintAnswerRow[]
}

export type AnswerInput = { body: string; delivered_on?: string | null }

export type AdminComplaintFilters = {
  state?: ComplaintState
  overdue?: boolean
  year?: number
  /** Part of a number. */
  q?: string
  limit: number
  offset: number
}

export type ComplaintAlert = {
  number: string
  kind: ComplaintKind
  response_due_date: string
  business_days_left: number
}

type StoredRow = Record<string, unknown> & {
  id: string
  answers?: ComplaintAnswerRow[]
}

/** The module's own writes: the generated service methods are blocked. */
type InternalService = {
  list(filters: object, config: object, context: Context): Promise<StoredRow[]>
  create(data: object, context: Context): Promise<{ id: string }>
}

/** What `MedusaService` provides and its types leave out. */
type Repository = {
  serialize<T>(data: unknown): Promise<T>
  getFreshManager(): Context["manager"]
  transaction<T>(task: (manager: Context["manager"]) => Promise<T>): Promise<T>
}

type SqlManager = {
  execute<T>(query: string, params: unknown[]): Promise<T[]>
}

const CONSTANCIA_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_PROVIDER: ComplaintProvider = {
  trade_name: "Migeanje Store",
  legal_name: null,
  ruc: null,
  address: null,
}

/** The year turned while the filing waited for the counter's lock. */
class YearTurned extends Error {}

const sql = (context: Context): SqlManager =>
  (context.transactionManager ?? context.manager) as unknown as SqlManager

/**
 * Runs a rule or a write. A database error quotes the statement and its
 * values, so only the constraint name leaves the module.
 */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ComplaintRuleError) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, error.message)
    }
    if (
      error instanceof YearTurned ||
      (error as MedusaError).type === MedusaError.Types.NOT_FOUND
    ) {
      throw error
    }
    const { constraint } = error as { constraint?: string }
    throw new MedusaError(
      MedusaError.Types.DB_ERROR,
      `The complaints book could not be written${constraint ? ` (${constraint})` : ""}`,
    )
  }
}

const transactional = (manager: Context["manager"]) => ({
  manager,
  transactionManager: manager,
})

const notFound = () =>
  new MedusaError(MedusaError.Types.NOT_FOUND, "Complaint not found")

/** Compares digests, so neither length nor content shows in the timing. */
const sameToken = (given: unknown, stored: string): boolean => {
  const digest = (value: string) => createHash("sha256").update(value).digest()
  return timingSafeEqual(
    digest(typeof given === "string" ? given : ""),
    digest(stored),
  )
}

const toAnswer = (row: ComplaintAnswerRow): ComplaintAnswerRow => ({
  id: row.id,
  complaint_id: row.complaint_id,
  body: row.body,
  channel: row.channel,
  communicated_at: row.communicated_at,
  delivery_attempts: row.delivery_attempts,
  notification_id: row.notification_id,
  recorded_by: row.recorded_by,
  created_at: row.created_at,
})

const toComplaint = (row: StoredRow): ComplaintRow => {
  const {
    raw_claimed_amount,
    answers,
    created_at,
    updated_at,
    deleted_at,
    claimed_amount,
    ...sheet
  } = row
  return {
    ...sheet,
    claimed_amount: claimed_amount === null ? null : Number(claimed_amount),
  } as unknown as ComplaintRow
}

const withAnswers = (row: StoredRow): ComplaintWithAnswers => ({
  ...toComplaint(row),
  answers: (row.answers ?? [])
    .map(toAnswer)
    .sort(
      (a, b) =>
        a.created_at.getTime() - b.created_at.getTime() ||
        a.id.localeCompare(b.id),
    ),
})

class ComplaintsModuleService extends MedusaService({
  Complaint,
  ComplaintAnswer,
  ComplaintCounter,
}) {
  declare protected readonly baseRepository_: Repository
  protected readonly provider_: ComplaintProvider
  protected readonly clock_: () => Date
  protected readonly sheets_: InternalService
  protected readonly answers_: InternalService

  // Medusa passes the module options as the second argument.
  constructor(...args: [container: object, options?: ComplaintsOptions]) {
    super(...args)
    const container = args[0] as {
      complaintService: InternalService
      complaintAnswerService: InternalService
    }
    this.sheets_ = container.complaintService
    this.answers_ = container.complaintAnswerService
    this.provider_ = args[1]?.provider ?? DEFAULT_PROVIDER
    this.clock_ = args[1]?.clock ?? (() => new Date())
  }

  /*
   * The managers `@InjectManager` and `@InjectTransactionManager` would
   * inject, taken from the repository: Biome cannot parse the parameter
   * decorators they need.
   */
  protected reader_() {
    return { manager: this.baseRepository_.getFreshManager() }
  }

  /** Commits what `run` writes, or none of it. */
  protected transaction_<T>(
    run: (context: ReturnType<typeof transactional>) => Promise<T>,
  ): Promise<T> {
    return this.baseRepository_.transaction((manager) =>
      run(transactional(manager)),
    )
  }

  /**
   * Numbers and stores a sheet. A known submission returns its sheet; the
   * same id with another hash is a conflict (409).
   */
  async file(
    sheet: ComplaintSheet,
    submission: ComplaintSubmission,
  ): Promise<{ complaint: ComplaintRow; created: boolean }> {
    const [valid, known] = await guarded(
      async () => [validateSheet(sheet), assertSubmission(submission)] as const,
    )
    const existing = await this.findBySubmission_(known)
    if (existing) return { complaint: existing, created: false }

    for (let attempt = 1; ; attempt++) {
      const year = Number(limaDate(this.clock_()).slice(0, 4))
      try {
        await guarded(() => this.file_(valid, known, year))
      } catch (error) {
        if (error instanceof YearTurned && attempt === 1) continue
        // A concurrent post of this submission committed first; the failed
        // transaction gave its number back.
        const winner = await this.findBySubmission_(known)
        if (winner) return { complaint: winner, created: false }
        throw error
      }
      const stored = await this.findBySubmission_(known)
      return { complaint: stored as ComplaintRow, created: true }
    }
  }

  protected async file_(
    sheet: ValidSheet,
    submission: ComplaintSubmission,
    year: number,
  ): Promise<void> {
    return this.transaction_(async (context) => {
      // The update locks the year's row until commit, so filings queue here.
      const [{ last_sequence }] = await sql(context).execute<{
        last_sequence: number
      }>(
        `insert into complaint_counter (id, year, last_sequence, created_at, updated_at)
       values (?, ?, 1, now(), now())
       on conflict (year) where deleted_at is null
       do update set last_sequence = complaint_counter.last_sequence + 1, updated_at = now()
       returning last_sequence`,
        [generateEntityId(undefined, "cmplctr"), year],
      )
      const filedAt = this.clock_()
      if (Number(limaDate(filedAt).slice(0, 4)) !== year) {
        throw new YearTurned("The year turned while filing")
      }
      await this.sheets_.create(
        {
          ...sheet,
          ...submission,
          currency_code: sheet.claimed_amount === null ? null : "pen",
          year,
          sequence: last_sequence,
          number: formatComplaintNumber(year, last_sequence),
          access_token: randomUUID(),
          filed_at: filedAt,
          response_due_date: dueDateFor(filedAt),
          provider_trade_name: this.provider_.trade_name,
          provider_legal_name: this.provider_.legal_name,
          provider_ruc: this.provider_.ruc,
          provider_address: this.provider_.address,
        },
        context,
      )
    })
  }

  protected async findBySubmission_({
    submission_id,
    submission_hash,
  }: ComplaintSubmission): Promise<ComplaintRow | null> {
    const [row] = await this.sheets_.list({ submission_id }, {}, this.reader_())
    if (!row) return null
    if (row.submission_hash !== submission_hash) {
      // The only type the error handler answers with 409.
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        "The submission was already used for another sheet",
      )
    }
    return toComplaint(await this.baseRepository_.serialize<StoredRow>(row))
  }

  /**
   * The sheet during the first hour after filing. Every refusal is the same
   * not-found error.
   */
  async retrieveForConstancia(
    number: string,
    accessToken: string,
    now?: Date,
  ): Promise<ComplaintRow> {
    const [row] = new RegExp(COMPLAINT_NUMBER_PATTERN).test(number)
      ? await this.sheets_.list({ number }, {}, this.reader_())
      : []
    const matches = sameToken(accessToken, String(row?.access_token))
    if (!row || !matches) throw notFound()
    const complaint = toComplaint(
      await this.baseRepository_.serialize<StoredRow>(row),
    )
    const age = (now ?? this.clock_()).getTime() - complaint.filed_at.getTime()
    if (age >= CONSTANCIA_WINDOW_MS) throw notFound()
    return complaint
  }

  /**
   * Claims a send of a copy not sent yet. Returns the attempt number, or null
   * when another caller claimed it or it is already sent.
   */
  async claimCopyAttempt(
    id: string,
    expectedAttempts: number,
  ): Promise<number | null> {
    return this.claimSheetCopy_(
      id,
      expectedAttempts,
      "and copy_sent_at is null",
    )
  }

  /** Claims a resend the owner asks for, sent or not. */
  async claimCopyResend(
    id: string,
    expectedAttempts: number,
  ): Promise<number | null> {
    return this.claimSheetCopy_(id, expectedAttempts, "")
  }

  protected async claimSheetCopy_(
    id: string,
    expectedAttempts: number,
    unsent: "and copy_sent_at is null" | "",
  ): Promise<number | null> {
    return this.transaction_(async (context) => {
      const [row] = await sql(context).execute<{ copy_attempts: number }>(
        `update complaint set copy_attempts = copy_attempts + 1, updated_at = now()
       where id = ? and copy_attempts = ? and deleted_at is null ${unsent}
       returning copy_attempts`,
        [id, expectedAttempts],
      )
      return row?.copy_attempts ?? null
    })
  }

  /** Sets `copy_sent_at` once; false when it was already set. */
  async markCopySent(id: string, at: Date): Promise<boolean> {
    return this.transaction_(async (context) => {
      const rows = await sql(context).execute(
        `update complaint set copy_sent_at = ?, updated_at = now()
       where id = ? and copy_sent_at is null and deleted_at is null
       returning id`,
        [at, id],
      )
      return rows.length === 1
    })
  }

  /**
   * Appends an answer on the channel the consumer chose. A letter is already
   * delivered, so it answers the sheet; an email does once it is sent. The same
   * text again (and delivery date, for a letter) returns the answer it has.
   */
  async appendAnswer(
    complaintId: string,
    input: AnswerInput,
    actorId: string,
    now?: Date,
  ): Promise<ComplaintAnswerRow> {
    const id = await guarded(() =>
      this.appendAnswer_(complaintId, input, actorId, now ?? this.clock_()),
    )
    const [row] = await this.listComplaintAnswers({ id })
    return toAnswer(row as unknown as ComplaintAnswerRow)
  }

  protected async appendAnswer_(
    complaintId: string,
    input: AnswerInput,
    actorId: string,
    now: Date,
  ): Promise<string> {
    return this.transaction_(async (context) => {
      const body = answerBody(input.body)
      const recorded_by = recordedBy(actorId)
      const [sheet] = await sql(context).execute<{
        response_channel: ResponseChannel
        filed_at: Date
      }>(
        `select response_channel, filed_at from complaint
       where id = ? and deleted_at is null for update`,
        [complaintId],
      )
      if (!sheet) throw notFound()
      const channel = sheet.response_channel
      const deliveredOn = input.delivered_on ?? null
      if ((channel === "carta") !== (deliveredOn !== null)) {
        throw new ComplaintRuleError(
          "delivered_on is required for a letter and refused for email",
        )
      }
      const communicatedAt =
        deliveredOn === null
          ? null
          : letterDeliveryInstant(deliveredOn, new Date(sheet.filed_at), now)
      // Answers can never be removed, so a double click must not leave two.
      // The lock on the sheet makes the second one wait and find the first.
      const [same] = await sql(context).execute<{ id: string }>(
        `select id from complaint_answer
       where complaint_id = ? and body = ?
         and communicated_at is not distinct from
           case when channel = 'carta' then ?::timestamptz else communicated_at end
         and deleted_at is null
       order by created_at limit 1`,
        [complaintId, body, communicatedAt],
      )
      if (same) return same.id
      const answer = await this.answers_.create(
        {
          complaint_id: complaintId,
          body,
          channel,
          communicated_at: communicatedAt,
          recorded_by,
        },
        context,
      )
      if (communicatedAt) {
        await sql(context).execute(
          `update complaint set answered_at = ?, updated_at = now()
         where id = ? and answered_at is null`,
          [communicatedAt, complaintId],
        )
      }
      return answer.id
    })
  }

  /** Claims an email send of an answer not communicated yet. */
  async claimAnswerDelivery(
    answerId: string,
    expectedAttempts: number,
  ): Promise<number | null> {
    return this.transaction_(async (context) => {
      const [row] = await sql(context).execute<{
        delivery_attempts: number
      }>(
        `update complaint_answer
       set delivery_attempts = delivery_attempts + 1, updated_at = now()
       where id = ? and delivery_attempts = ? and channel = 'email'
         and communicated_at is null and deleted_at is null
       returning delivery_attempts`,
        [answerId, expectedAttempts],
      )
      return row?.delivery_attempts ?? null
    })
  }

  /**
   * Records a sent email answer once, and answers the sheet the first time.
   * False when the answer was already communicated.
   */
  async markAnswerCommunicated(
    answerId: string,
    at: Date,
    notificationId: string,
  ): Promise<boolean> {
    return this.markAnswerCommunicated_(answerId, at, notificationId)
  }

  protected async markAnswerCommunicated_(
    answerId: string,
    at: Date,
    notificationId: string,
  ): Promise<boolean> {
    return this.transaction_(async (context) => {
      const [row] = await sql(context).execute<{ complaint_id: string }>(
        `update complaint_answer
       set communicated_at = ?, notification_id = ?, updated_at = now()
       where id = ? and channel = 'email' and communicated_at is null
         and deleted_at is null
       returning complaint_id`,
        [at, notificationId, answerId],
      )
      if (!row) return false
      await sql(context).execute(
        `update complaint set answered_at = ?, updated_at = now()
       where id = ? and answered_at is null`,
        [at, row.complaint_id],
      )
      return true
    })
  }

  /**
   * Open sheets by due date, then answered ones, the latest answered first.
   * `today` is the Lima date the overdue filter reads.
   */
  async listForAdmin(
    filters: AdminComplaintFilters,
    today: string,
  ): Promise<{ complaints: ComplaintWithAnswers[]; count: number }> {
    const context = this.reader_()
    const where = ["deleted_at is null"]
    const params: unknown[] = []
    if (filters.state) {
      where.push(
        `answered_at is ${filters.state === "filed" ? "" : "not "}null`,
      )
    }
    if (filters.overdue !== undefined) {
      const overdue = "(answered_at is null and response_due_date < ?)"
      where.push(filters.overdue ? overdue : `not ${overdue}`)
      params.push(today)
    }
    if (filters.year !== undefined) {
      where.push("year = ?")
      params.push(filters.year)
    }
    if (filters.q) {
      where.push("strpos(number, ?) > 0")
      params.push(filters.q)
    }
    const condition = where.join(" and ")
    const [{ count }] = await sql(context).execute<{ count: string }>(
      `select count(*) as count from complaint where ${condition}`,
      params,
    )
    const page = await sql(context).execute<{ id: string }>(
      `select id from complaint where ${condition}
       order by (answered_at is not null),
         case when answered_at is null then response_due_date end,
         answered_at desc, number
       limit ? offset ?`,
      [...params, filters.limit, filters.offset],
    )
    const ids = page.map(({ id }) => id)
    const rows = ids.length
      ? await this.sheets_.list(
          { id: ids },
          { relations: ["answers"] },
          context,
        )
      : []
    const serialized = await this.baseRepository_.serialize<StoredRow[]>(rows)
    const byId = new Map(serialized.map((row) => [row.id, withAnswers(row)]))
    return {
      complaints: ids.map((id) => byId.get(id) as ComplaintWithAnswers),
      count: Number(count),
    }
  }

  /** The sheet with its answers, oldest first. */
  async getForAdmin(id: string): Promise<ComplaintWithAnswers> {
    const [row] = await this.sheets_.list(
      { id },
      { relations: ["answers"] },
      this.reader_(),
    )
    if (!row) throw notFound()
    return withAnswers(await this.baseRepository_.serialize<StoredRow>(row))
  }

  /** The open sheets the daily alert names, by due date. */
  async dueForAlerts(today: string): Promise<ComplaintAlert[]> {
    const rows = await this.sheets_.list(
      { answered_at: null },
      { order: { response_due_date: "ASC", number: "ASC" } },
      this.reader_(),
    )
    return (rows as unknown as ComplaintRow[]).flatMap((row) => {
      const left = alertDaysLeft(today, row.response_due_date)
      return left === null
        ? []
        : [
            {
              number: row.number,
              kind: row.kind,
              response_due_date: row.response_due_date,
              business_days_left: left,
            },
          ]
    })
  }
}

// Sheets are kept at least 2 years and never change (ADR 0006 decision 7):
// every generated write of the three models refuses.
for (const verb of ["create", "update", "delete", "softDelete", "restore"]) {
  for (const model of ["Complaints", "ComplaintAnswers", "ComplaintCounters"]) {
    Object.defineProperty(
      ComplaintsModuleService.prototype,
      `${verb}${model}`,
      {
        value: async () => {
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            `${verb}${model} is blocked: the complaints book is append-only`,
          )
        },
      },
    )
  }
}

export default ComplaintsModuleService
