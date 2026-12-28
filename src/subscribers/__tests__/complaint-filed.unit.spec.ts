import { COMPLAINTS_MODULE } from "../../modules/complaints"
import complaintFiled, { config } from "../complaint-filed"

const mockSend = jest.fn()
jest.mock("../../lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockSend(...args),
}))

const getForAdmin = jest.fn()
const container = {
  resolve: (key: string) => {
    if (key === COMPLAINTS_MODULE) return { getForAdmin }
    throw new Error(`unexpected resolve ${key}`)
  },
} as never
const run = () =>
  complaintFiled({
    event: { data: { id: "cmpl_1" } },
    container,
  } as never)

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-11-04T15:00:00.000Z") })
  mockSend.mockReset().mockResolvedValue(undefined)
  getForAdmin.mockReset().mockResolvedValue({
    number: "000000012-2026",
    kind: "reclamo",
    response_due_date: "2026-11-25",
    consumer_first_name: "Ana",
    consumer_email: "ana@example.com",
  })
})

afterEach(() => jest.useRealTimers())

describe("complaint.filed subscriber", () => {
  it("listens to the event", () => {
    expect(config.event).toBe("complaint.filed")
  })

  it("alerts the owner with number, kind, due date and business days only", async () => {
    await run()

    expect(getForAdmin).toHaveBeenCalledWith("cmpl_1")
    expect(mockSend).toHaveBeenCalledWith(container, {
      text: "Reclamo 000000012-2026: vence el 2026-11-25 (15 días hábiles).",
    })
  })

  it("throws when the alert fails, so the event bus retries", async () => {
    mockSend.mockRejectedValue(new Error("Telegram answered 500"))

    await expect(run()).rejects.toThrow("Telegram answered 500")
  })
})
