import type { ComplaintRow } from "../../../modules/complaints/service"
import { sendComplaintCopy } from "../send-complaint-copy"

const sheet = {
  id: "cmpl_1",
  number: "000000012-2026",
  kind: "reclamo",
  response_channel: "email",
  filed_at: new Date("2026-11-04T15:20:00.000Z"),
  response_due_date: "2026-11-25",
  currency_code: null,
  claimed_amount: null,
  copy_sent_at: null,
  copy_attempts: 0,
  consumer_first_name: "Ana",
  consumer_last_name: "Quispe",
  consumer_document_type: "dni",
  consumer_document_number: "12345678",
  consumer_email: "ana@example.com",
  consumer_address_line: "Av. Arequipa 100",
  consumer_distrito_code: "150122",
  consumer_departamento_name: "Lima",
  consumer_provincia_name: "Lima",
  consumer_distrito_name: "Miraflores",
  goods_type: "producto",
  claim_detail: "No encienden",
  provider_trade_name: "Migeanje Store",
} as unknown as ComplaintRow

type Setup = {
  row?: Partial<ComplaintRow>
  claim?: number | null
  status?: "success" | "failure"
  alertFails?: boolean
  markFails?: boolean
}

const setup = (options: Setup = {}) => {
  const row = { ...sheet, ...options.row }
  const claim = options.claim === undefined ? 1 : options.claim
  const complaints = {
    getForAdmin: jest.fn(async () => row),
    claimCopyAttempt: jest.fn(async () => claim),
    claimCopyResend: jest.fn(async () => claim),
    markCopySent: jest.fn(async () => {
      if (options.markFails) throw new Error("database down")
      return true
    }),
  }
  const sent: { channel: string; [key: string]: unknown }[] = []
  const notifications = {
    createNotifications: jest.fn(async (input: { channel: string }) => {
      sent.push(input)
      if (input.channel === "admin-alert" && options.alertFails) {
        throw new Error("Telegram down")
      }
      if (input.channel === "email" && options.status === "failure") {
        throw new Error("Resend answered 500 for ana@example.com")
      }
    }),
    listNotifications: jest.fn(async () => [
      { id: "noti_1", status: "success" },
    ]),
  }
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() }
  const container = {
    resolve: (name: string) =>
      name === "complaints"
        ? complaints
        : name === "logger"
          ? logger
          : name === "locking"
            ? { execute: (_key: string, job: () => unknown) => job() }
            : notifications,
  } as never
  return { container, complaints, sent, logger }
}

const flush = () => new Promise((done) => setImmediate(done))

const alerts = (sent: ReturnType<typeof setup>["sent"]) =>
  sent.filter(({ channel }) => channel === "admin-alert")

const logged = (logger: ReturnType<typeof setup>["logger"]) =>
  logger.error.mock.calls.flat().join("\n")

describe("sendComplaintCopy", () => {
  it("claims, sends with the attempt's key and marks the copy sent", async () => {
    const fake = setup()

    await expect(
      sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" }),
    ).resolves.toEqual({ copy: "sent" })

    expect(fake.complaints.claimCopyAttempt).toHaveBeenCalledWith("cmpl_1", 0)
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]).toMatchObject({
      to: "ana@example.com",
      channel: "email",
      template: "complaint-copy",
      idempotency_key: "complaint-copy:cmpl_1:1",
      resource_id: "cmpl_1",
      data: { number: "000000012-2026" },
    })
    expect(fake.complaints.markCopySent).toHaveBeenCalledWith(
      "cmpl_1",
      expect.any(Date),
    )
  })

  it("answers sent without sending when the copy already went out", async () => {
    const fake = setup({ row: { copy_sent_at: new Date() } })

    await expect(
      sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" }),
    ).resolves.toEqual({ copy: "sent" })
    expect(fake.complaints.claimCopyAttempt).not.toHaveBeenCalled()
    expect(fake.sent).toHaveLength(0)
  })

  it("resends a sent copy when asked", async () => {
    const fake = setup({
      row: { copy_sent_at: new Date(), copy_attempts: 1 },
      claim: 2,
    })

    await expect(
      sendComplaintCopy(fake.container, {
        complaint_id: "cmpl_1",
        resend: true,
      }),
    ).resolves.toEqual({ copy: "sent" })
    expect(fake.complaints.claimCopyResend).toHaveBeenCalledWith("cmpl_1", 1)
    expect(fake.sent[0]).toMatchObject({
      idempotency_key: "complaint-copy:cmpl_1:2",
    })
  })

  it("sends nothing when the claim is lost", async () => {
    const fake = setup({ claim: null })

    await expect(
      sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" }),
    ).resolves.toEqual({ copy: "pending" })
    expect(fake.sent).toHaveLength(0)
    expect(fake.complaints.markCopySent).not.toHaveBeenCalled()
  })

  it("answers pending, logs and alerts without personal data on failure", async () => {
    const fake = setup({ status: "failure" })

    await expect(
      sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" }),
    ).resolves.toEqual({ copy: "pending" })
    await flush()

    expect(fake.complaints.markCopySent).not.toHaveBeenCalled()
    expect(alerts(fake.sent)).toEqual([
      expect.objectContaining({
        content: {
          text: "Migeanje Store: no se pudo enviar por correo la copia del reclamo 000000012-2026. Reenvíala desde el panel.",
        },
      }),
    ])
    expect(logged(fake.logger)).toContain("000000012-2026")
    expect(logged(fake.logger)).not.toContain("ana@")
  })

  it("names a queja in the alert", async () => {
    const fake = setup({ status: "failure", row: { kind: "queja" } })
    await sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" })
    await flush()

    expect(alerts(fake.sent)[0]).toMatchObject({
      content: { text: expect.stringContaining("copia de la queja") },
    })
  })

  it("still answers pending when the alert fails, and logs it", async () => {
    const fake = setup({ status: "failure", alertFails: true })

    await expect(
      sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" }),
    ).resolves.toEqual({ copy: "pending" })
    await flush()

    expect(logged(fake.logger)).toContain("alert was not delivered")
  })

  it("answers sent when the email went out and marking it failed", async () => {
    const fake = setup({ markFails: true })

    await expect(
      sendComplaintCopy(fake.container, { complaint_id: "cmpl_1" }),
    ).resolves.toEqual({ copy: "sent" })
    expect(logged(fake.logger)).toContain("000000012-2026")
  })
})
