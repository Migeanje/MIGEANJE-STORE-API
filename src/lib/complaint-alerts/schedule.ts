/**
 * The deadline alert goes out at 08:00 in Lima, one hour before the payment
 * report, so it reads the report's schedule shifted by that hour.
 */
import { isReportTime } from "../payment-report/schedule"

const HOUR_MS = 3_600_000

export const isAlertTime = (scheduledFor: Date): boolean =>
  isReportTime(new Date(scheduledFor.getTime() + HOUR_MS))
