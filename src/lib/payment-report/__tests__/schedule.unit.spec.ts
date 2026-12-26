import { createRequire } from "node:module"
import { config } from "../../../jobs/daily-payment-report"
import { isReportTime } from "../schedule"

/** The cron parser the workflow engine itself uses. */
const engineRequire = () => {
  const medusa = createRequire(require.resolve("@medusajs/medusa"))
  return createRequire(medusa.resolve("@medusajs/workflow-engine-inmemory"))
}
const { CronExpressionParser } = engineRequire()("cron-parser")

const START = new Date("2026-12-24T00:00:00.000Z")
const END = new Date("2026-12-27T00:00:00.000Z")

/** The report instants of three days on a server in `tz`. */
const reports = (tz?: string) => {
  const ticks = CronExpressionParser.parse(config.schedule, {
    currentDate: START,
    ...(tz ? { tz } : {}),
  })
  const times: string[] = []
  for (let date = ticks.next().toDate(); date < END; ) {
    if (isReportTime(date)) times.push(date.toISOString())
    date = ticks.next().toDate()
  }
  return times
}

const NINE_IN_LIMA = [
  "2026-12-24T14:00:00.000Z",
  "2026-12-25T14:00:00.000Z",
  "2026-12-26T14:00:00.000Z",
]

describe("the report schedule", () => {
  it.each([
    "UTC",
    "America/Lima",
    "Europe/Madrid",
    "Asia/Kolkata",
    "Asia/Kathmandu",
  ])("fires once a day, at 09:00 Lima, on a %s server", (tz) => {
    expect(reports(tz)).toEqual(NINE_IN_LIMA)
  })

  it(`fires at 09:00 Lima in this process's zone (${process.env.TZ ?? "system"})`, () => {
    expect(reports()).toEqual(NINE_IN_LIMA)
  })

  it("accepts a timer that fires slightly early or late", () => {
    expect(isReportTime(new Date("2026-12-25T13:59:59.998Z"))).toBe(true)
    expect(isReportTime(new Date("2026-12-25T14:01:30.000Z"))).toBe(true)
    expect(isReportTime(new Date("2026-12-25T13:45:00.000Z"))).toBe(false)
    expect(isReportTime(new Date("2026-12-25T14:15:00.000Z"))).toBe(false)
  })
})
