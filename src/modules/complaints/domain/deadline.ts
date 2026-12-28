/*
 * The legal deadline (ADR 0006 decision 5): business days are Monday to
 * Friday and holidays count, so no calendar is read (D11). Dates are Lima
 * calendar dates ("2026-12-01").
 */
import { limaDate } from "../../../lib/lima-date"
import { ComplaintRuleError } from "./errors"

export const RESPONSE_BUSINESS_DAYS = 15
/** `due_soon` starts at this many business days left. */
export const DUE_SOON_BUSINESS_DAYS = 5

const DAY_MS = 24 * 60 * 60 * 1000
/** Peru keeps no daylight saving time: Lima midnight is always 05:00 UTC. */
const LIMA_MIDNIGHT = "T05:00:00.000Z"

/** Midnight UTC of a YYYY-MM-DD date; throws for anything else. */
const parseDate = (date: string): number => {
  const time = Date.parse(`${date}T00:00:00.000Z`)
  if (Number.isNaN(time) || formatDate(time) !== date) {
    throw new ComplaintRuleError("Expected a calendar date as YYYY-MM-DD")
  }
  return time
}

const formatDate = (time: number): string =>
  new Date(time).toISOString().slice(0, 10)

const isWeekday = (time: number): boolean => {
  const day = new Date(time).getUTCDay()
  return day !== 0 && day !== 6
}

/** The Lima filing date plus 15 weekdays; day 1 is the next day. */
export const dueDateFor = (filedAt: Date): string => {
  let time = parseDate(limaDate(filedAt))
  let left = RESPONSE_BUSINESS_DAYS
  while (left > 0) {
    time += DAY_MS
    if (isWeekday(time)) left -= 1
  }
  return formatDate(time)
}

const weekdaysAfter = (from: number, to: number): number => {
  let count = 0
  for (let time = from + DAY_MS; time <= to; time += DAY_MS) {
    if (isWeekday(time)) count += 1
  }
  return count
}

/**
 * Weekdays after `today` up to the due date, 0 on it. Past it, minus the
 * weekdays since, and at least -1: a Saturday after a Friday deadline is late.
 */
export const businessDaysLeft = (today: string, dueDate: string): number => {
  const now = parseDate(today)
  const due = parseDate(dueDate)
  return now <= due
    ? weekdaysAfter(now, due)
    : -Math.max(1, weekdaysAfter(due, now))
}

/**
 * The business days an open sheet is alerted with today, or null for no line.
 * The 5 and 2 day lines go out on weekdays only, so a weekend does not repeat
 * them; due today and overdue go out every day.
 */
export const alertDaysLeft = (
  today: string,
  dueDate: string,
): number | null => {
  const left = businessDaysLeft(today, dueDate)
  if (left <= 0) return left
  const warns = left === DUE_SOON_BUSINESS_DAYS || left === 2
  return warns && isWeekday(parseDate(today)) ? left : null
}

/**
 * 00:00 Lima of the day a letter was delivered: a date in Lima from the filing
 * date to today. On the filing day that instant is before `filed_at`.
 */
export const letterDeliveryInstant = (
  deliveredOn: string,
  filedAt: Date,
  now: Date,
): Date => {
  parseDate(deliveredOn)
  if (deliveredOn < limaDate(filedAt) || deliveredOn > limaDate(now)) {
    throw new ComplaintRuleError(
      "delivered_on must be between the filing date and today",
    )
  }
  return new Date(`${deliveredOn}${LIMA_MIDNIGHT}`)
}
