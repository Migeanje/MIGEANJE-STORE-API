import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { COMPLAINTS_MODULE } from "../../modules/complaints"
import ComplaintsModuleService from "../../modules/complaints/service"
import complaintDeadlineAlerts, { config } from "../complaint-deadline-alerts"

const mockSend = jest.fn()
jest.mock("../../lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockSend(...args),
}))

/** Open sheets, read by the module's own `dueForAlerts`. */
let open: { number: string; kind: string; response_due_date: string }[] = []
const dueForAlerts = jest.fn((today: string) =>
  ComplaintsModuleService.prototype.dueForAlerts.call(
    {
      sheets_: { list: async () => open },
      reader_: () => ({}),
    } as never,
    today,
  ),
)
const logger = { info: jest.fn(), error: jest.fn() }
const container = {
  resolve: (key: string) => {
    if (key === COMPLAINTS_MODULE) return { dueForAlerts }
    if (key === ContainerRegistrationKeys.LOGGER) return logger
    throw new Error(`unexpected resolve ${key}`)
  },
} as never

const run = (instant: string) =>
  complaintDeadlineAlerts(container, { scheduledFor: new Date(instant) })

const sheet = (number: string, response_due_date: string) => ({
  number,
  kind: "reclamo",
  response_due_date,
})

beforeEach(() => {
  mockSend.mockReset().mockResolvedValue(undefined)
  dueForAlerts.mockClear()
  open = []
})

describe("complaint deadline alerts job", () => {
  it("ticks every 15 minutes", () => {
    expect(config).toEqual({
      name: "complaint-deadline-alerts",
      schedule: "*/15 * * * *",
    })
  })

  it("sends one message at 08:00 Lima, and only then", async () => {
    open = [
      sheet("000000001-2026", "2026-11-02"),
      sheet("000000002-2026", "2026-11-09"),
    ]

    await run("2026-11-02T12:45:00.000Z")
    await run("2026-11-02T14:00:00.000Z")
    expect(mockSend).not.toHaveBeenCalled()

    await run("2026-11-02T13:00:00.000Z")
    await run("2026-11-02T13:00:00.500Z")

    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(dueForAlerts).toHaveBeenCalledWith("2026-11-02")
    const { text } = mockSend.mock.calls[0][1]
    expect(text).toContain("000000001-2026: vence hoy")
    expect(text).toContain("000000002-2026: quedan 5 días hábiles")
  })

  it("sends the 5 and 2 day lines on weekdays only, overdue every day", async () => {
    open = [
      sheet("000000001-2026", "2026-11-06"),
      sheet("000000002-2026", "2026-11-13"),
    ]

    // Saturday 7: the first is late; the second has 5 days, not repeated.
    await run("2026-11-07T13:00:00.000Z")

    const { text } = mockSend.mock.calls[0][1]
    expect(text).toContain("000000001-2026: vencido hace 1 día hábil")
    expect(text).not.toContain("000000002-2026")
  })

  it("sends nothing when no sheet is due", async () => {
    open = [sheet("000000001-2026", "2026-12-31")]

    await run("2026-11-03T13:00:00.000Z")
    await run("2026-11-03T13:15:00.000Z")

    expect(mockSend).not.toHaveBeenCalled()
    expect(dueForAlerts).toHaveBeenCalledTimes(1)
  })

  it("retries every 15 minutes until 09:00 Lima, then gives up", async () => {
    open = [sheet("000000001-2026", "2026-11-04")]
    mockSend.mockRejectedValue(new Error("Telegram answered 500"))

    for (const time of ["13:00", "13:15", "13:30", "13:45", "14:00", "14:15"]) {
      await run(`2026-11-04T${time}:00.000Z`)
    }

    expect(mockSend).toHaveBeenCalledTimes(5)
    expect(logger.error).toHaveBeenLastCalledWith(
      "complaint_alerts_not_sent: giving up until tomorrow",
    )
  })

  it("stops retrying once the message is delivered", async () => {
    open = [sheet("000000001-2026", "2026-11-05")]
    mockSend.mockRejectedValueOnce(new Error("Telegram answered 500"))

    await run("2026-11-05T13:00:00.000Z")
    await run("2026-11-05T13:15:00.000Z")
    await run("2026-11-05T13:30:00.000Z")

    expect(mockSend).toHaveBeenCalledTimes(2)
  })
})
