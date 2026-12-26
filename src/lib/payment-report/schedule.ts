/**
 * The report goes out at 09:00 in Lima. Medusa's workflow engines read a cron
 * in the server's time zone and take none of their own, so the job ticks every
 * 15 minutes (every zone's offset is a multiple of that) and acts on the tick
 * that falls at 09:00 Lima. Lima is UTC-5 all year.
 */
export const REPORT_CRON = "*/15 * * * *"

const TICK_MS = 15 * 60_000
// 09:00 in Lima is 14:00 UTC.
const REPORT_UTC_MS = 14 * 3_600_000
const DAY_MS = 24 * 3_600_000

/** The tick a run belongs to, in epoch milliseconds. */
export const tickOf = (scheduledFor: Date): number =>
  Math.round(scheduledFor.getTime() / TICK_MS) * TICK_MS

/** A timer may fire a little early or late: the nearest tick counts. */
export function isReportTime(scheduledFor: Date): boolean {
  return tickOf(scheduledFor) % DAY_MS === REPORT_UTC_MS
}
