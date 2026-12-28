import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { COMPLAINTS_MODULE } from "../../../modules/complaints"
import { deliverAnswer } from "../answer-complaint"

const mockSend = jest.fn()
jest.mock("../../../lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockSend(...args),
}))
const mockDeliver = jest.fn()
jest.mock("../deliver-email", () => ({
  deliverComplaintEmail: (...args: unknown[]) => mockDeliver(...args),
}))

const answer = {
  id: "cmplans_1",
  body: "Cambiaremos el producto",
  channel: "email",
  communicated_at: null as Date | null,
  delivery_attempts: 0,
}
const complaint = {
  id: "cmpl_1",
  number: "000000012-2026",
  kind: "reclamo",
  filed_at: new Date("2026-11-04T15:00:00.000Z"),
  consumer_email: "ana@example.com",
  provider_trade_name: "Migeanje Store",
  provider_legal_name: null,
  provider_ruc: null,
  provider_address: null,
  answers: [answer],
}

const service = {
  getForAdmin: jest.fn(),
  claimAnswerDelivery: jest.fn(),
  markAnswerCommunicated: jest.fn(),
}
const listNotifications = jest.fn()
const execute = jest.fn((_key: string, job: () => unknown) => job())
const logger = { error: jest.fn() }
const container = {
  resolve: (key: string) => {
    if (key === COMPLAINTS_MODULE) return service
    if (key === Modules.NOTIFICATION) return { listNotifications }
    if (key === Modules.LOCKING) return { execute }
    if (key === ContainerRegistrationKeys.LOGGER) return logger
    throw new Error(`unexpected resolve ${key}`)
  },
} as never

const run = (answerId = "cmplans_1") =>
  deliverAnswer(container, { complaint_id: "cmpl_1", answer_id: answerId })

const pending = (over: Partial<typeof answer> = {}) =>
  service.getForAdmin.mockResolvedValue({
    ...complaint,
    answers: [{ ...answer, ...over }],
  })

beforeEach(() => {
  jest.clearAllMocks()
  pending()
  service.claimAnswerDelivery.mockResolvedValue(1)
  service.markAnswerCommunicated.mockResolvedValue(true)
  listNotifications.mockResolvedValue([])
  mockDeliver.mockResolvedValue({ notification_id: "noti_1" })
  mockSend.mockResolvedValue(undefined)
})

describe("delivering an email answer", () => {
  it("claims, sends with the attempt key and records it, under a lock", async () => {
    await expect(run()).resolves.toBe("sent")

    expect(execute.mock.calls[0][0]).toBe("complaint-answer:cmplans_1")
    expect(service.claimAnswerDelivery).toHaveBeenCalledWith("cmplans_1", 0)
    const message = mockDeliver.mock.calls[0][1]
    expect(message).toMatchObject({
      to: "ana@example.com",
      template: "complaint-answer",
      subject: "Respuesta a tu Hoja de Reclamación 000000012-2026",
      idempotency_key: "complaint-answer:cmplans_1:1",
      resource_id: "cmpl_1",
    })
    expect(message.data).toEqual({
      number: "000000012-2026",
      answer_id: "cmplans_1",
      subject: message.subject,
      text: message.text,
      html: message.html,
    })
    expect(service.markAnswerCommunicated).toHaveBeenCalledWith(
      "cmplans_1",
      expect.any(Date),
      "noti_1",
    )
    expect(mockSend).not.toHaveBeenCalled()
  })

  it("keeps a failed send pending and alerts the owner", async () => {
    mockDeliver.mockRejectedValue(new Error("Resend: ana@example.com bounced"))

    await expect(run()).resolves.toBe("failed")

    expect(service.markAnswerCommunicated).not.toHaveBeenCalled()
    expect(mockSend.mock.calls[0][1].text).toContain(
      "No se pudo enviar por correo la respuesta de la Hoja de Reclamación 000000012-2026",
    )
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("ana@")
  })

  it("survives an alert that cannot be delivered", async () => {
    mockDeliver.mockRejectedValue(new Error("down"))
    mockSend.mockRejectedValue(new Error("Telegram down"))

    await expect(run()).resolves.toBe("failed")
  })

  it("sends nothing when another caller claimed the send", async () => {
    service.claimAnswerDelivery.mockResolvedValue(null)

    await expect(run()).resolves.toBe("not_pending")

    expect(mockDeliver).not.toHaveBeenCalled()
  })

  it.each([
    ["already sent", { communicated_at: new Date() }],
    ["a letter", { channel: "carta", communicated_at: new Date() }],
  ])("sends nothing for an answer %s", async (_name, over) => {
    pending(over)

    await expect(run()).resolves.toBe("not_pending")

    expect(service.claimAnswerDelivery).not.toHaveBeenCalled()
    expect(mockDeliver).not.toHaveBeenCalled()
  })

  it("answers not found for another sheet's answer", async () => {
    await expect(run("cmplans_other")).rejects.toMatchObject({
      type: "not_found",
    })
  })

  it("says so when the email went out and recording it failed", async () => {
    service.markAnswerCommunicated.mockRejectedValue(new Error("db down"))

    await expect(run()).resolves.toBe("unrecorded")

    expect(mockSend.mock.calls[0][1].text).toContain(
      "se envió, pero no quedó registrada",
    )
  })

  it("records an earlier successful email instead of sending a second one", async () => {
    pending({ delivery_attempts: 2 })
    const sentAt = new Date("2026-11-05T15:00:00.000Z")
    listNotifications.mockResolvedValue([
      { id: "noti_0", status: "failure", created_at: sentAt },
      { id: "noti_1", status: "success", created_at: sentAt },
    ])

    await expect(run()).resolves.toBe("sent")

    expect(listNotifications).toHaveBeenCalledWith({
      idempotency_key: [
        "complaint-answer:cmplans_1:1",
        "complaint-answer:cmplans_1:2",
      ],
    })
    expect(mockDeliver).not.toHaveBeenCalled()
    expect(service.markAnswerCommunicated).toHaveBeenCalledWith(
      "cmplans_1",
      sentAt,
      "noti_1",
    )
  })
})
