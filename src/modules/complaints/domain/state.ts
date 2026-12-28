/*
 * The state and conditions of a sheet, derived from its write-once facts and
 * never stored (docs/state-machines/complaint.md).
 */
import { limaDate } from "../../../lib/lima-date"
import { businessDaysLeft, DUE_SOON_BUSINESS_DAYS } from "./deadline"
import type { ResponseChannel } from "./sheet"

export const COMPLAINT_STATES = ["filed", "answered"] as const
export type ComplaintState = (typeof COMPLAINT_STATES)[number]

export type ComplaintCondition =
  | "copy_pending"
  | "due_soon"
  | "overdue"
  | "answer_delivery_pending"
  | "answered_late"

export const stateOf = (sheet: { answered_at: Date | null }): ComplaintState =>
  sheet.answered_at ? "answered" : "filed"

export const conditionsOf = (
  sheet: {
    copy_sent_at: Date | null
    answered_at: Date | null
    response_due_date: string
  },
  answers: readonly {
    channel: ResponseChannel
    communicated_at: Date | null
  }[],
  today: string,
): ComplaintCondition[] => {
  const conditions: ComplaintCondition[] = []
  if (!sheet.copy_sent_at) conditions.push("copy_pending")
  if (!sheet.answered_at) {
    const left = businessDaysLeft(today, sheet.response_due_date)
    if (left < 0) conditions.push("overdue")
    else if (left <= DUE_SOON_BUSINESS_DAYS) conditions.push("due_soon")
  }
  if (
    answers.some((a) => a.channel === "email" && a.communicated_at === null)
  ) {
    conditions.push("answer_delivery_pending")
  }
  if (
    sheet.answered_at &&
    limaDate(sheet.answered_at) > sheet.response_due_date
  ) {
    conditions.push("answered_late")
  }
  return conditions
}
