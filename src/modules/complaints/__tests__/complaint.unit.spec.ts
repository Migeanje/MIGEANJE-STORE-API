import {
  alertDaysLeft,
  businessDaysLeft,
  dueDateFor,
  letterDeliveryInstant,
} from "../domain/deadline"
import { ComplaintRuleError } from "../domain/errors"
import { formatComplaintNumber } from "../domain/number"
import { answerBody, assertSubmission, validateSheet } from "../domain/sheet"
import { conditionsOf, stateOf } from "../domain/state"
import { sheet } from "./fixtures"

describe("formatComplaintNumber", () => {
  it("pads the sequence to nine digits", () => {
    expect(formatComplaintNumber(2026, 12)).toBe("000000012-2026")
    expect(formatComplaintNumber(2027, 999_999_999)).toBe("999999999-2027")
  })
})

describe("dueDateFor: 15 weekdays, holidays included (ADR 0006 point 5)", () => {
  it.each([
    ["a Tuesday, over 8 December", "2026-12-01T15:00:00Z", "2026-12-22"],
    ["23:30 Lima on 31 December", "2027-01-01T04:30:00Z", "2027-01-21"],
    ["a Friday", "2026-12-04T15:00:00Z", "2026-12-25"],
    ["a Saturday", "2026-12-05T15:00:00Z", "2026-12-25"],
  ])("%s", (_name, filedAt, due) => {
    expect(dueDateFor(new Date(filedAt))).toBe(due)
  })
})

describe("businessDaysLeft", () => {
  // 2026-12-22 is a Tuesday.
  it.each([
    ["2026-12-15", 5],
    ["2026-12-18", 2],
    ["2026-12-19", 2],
    ["2026-12-22", 0],
    ["2026-12-23", -1],
    ["2026-12-29", -5],
  ])("on %s there are %i", (today, left) => {
    expect(businessDaysLeft(today, "2026-12-22")).toBe(left)
  })

  it("is negative from the first day after the due date, even a weekend", () => {
    // Due on a Friday, asked the Saturday after.
    expect(businessDaysLeft("2026-12-26", "2026-12-25")).toBe(-1)
  })

  it("refuses something that is not a calendar date", () => {
    expect(() => businessDaysLeft("2026-13-01", "2026-12-22")).toThrow(
      ComplaintRuleError,
    )
  })
})

describe("alertDaysLeft (S2.9)", () => {
  it.each([
    ["2026-12-15", 5],
    ["2026-12-16", null],
    ["2026-12-18", 2],
    // The weekend does not repeat the 2 day line.
    ["2026-12-19", null],
    ["2026-12-20", null],
    ["2026-12-21", null],
    ["2026-12-22", 0],
    ["2026-12-23", -1],
    // Overdue goes out on weekends too.
    ["2026-12-26", -3],
  ])("on %s reports %s", (today, left) => {
    expect(alertDaysLeft(today, "2026-12-22")).toBe(left)
  })
})

describe("state and conditions", () => {
  const open = {
    copy_sent_at: null,
    answered_at: null,
    response_due_date: "2026-12-22",
  }
  const sent = { ...open, copy_sent_at: new Date("2026-12-01T15:00:00Z") }

  it("is filed until answered_at is set", () => {
    expect(stateOf(open)).toBe("filed")
    expect(stateOf({ answered_at: new Date() })).toBe("answered")
  })

  it.each([
    ["2026-12-01", ["copy_pending"]],
    ["2026-12-15", ["copy_pending", "due_soon"]],
    ["2026-12-22", ["copy_pending", "due_soon"]],
    ["2026-12-23", ["copy_pending", "overdue"]],
  ])("an open sheet on %s", (today, conditions) => {
    expect(conditionsOf(open, [], today)).toEqual(conditions)
  })

  it("flags an email answer that was not delivered", () => {
    expect(
      conditionsOf(
        sent,
        [{ channel: "email", communicated_at: null }],
        "2026-12-01",
      ),
    ).toEqual(["answer_delivery_pending"])
  })

  it.each([
    // 00:00 Lima of the due date is on time; the next day is late.
    ["2026-12-22T05:00:00Z", []],
    ["2026-12-23T05:00:00Z", ["answered_late"]],
    // Still the 22nd in Lima.
    ["2026-12-23T04:59:00Z", []],
  ])("answered at %s", (answeredAt, conditions) => {
    expect(
      conditionsOf(
        { ...sent, answered_at: new Date(answeredAt) },
        [],
        "2027-02-01",
      ),
    ).toEqual(conditions)
  })
})

describe("letterDeliveryInstant", () => {
  const filedAt = new Date("2026-12-01T20:00:00Z")
  const now = new Date("2026-12-10T15:00:00Z")

  it("is 00:00 Lima of the delivery date, also on the filing day", () => {
    expect(letterDeliveryInstant("2026-12-01", filedAt, now)).toEqual(
      new Date("2026-12-01T05:00:00Z"),
    )
    expect(letterDeliveryInstant("2026-12-10", filedAt, now)).toEqual(
      new Date("2026-12-10T05:00:00Z"),
    )
  })

  it.each(["2026-11-30", "2026-12-11", "2026-02-30", "yesterday"])(
    "refuses %s",
    (date) => {
      expect(() => letterDeliveryInstant(date, filedAt, now)).toThrow(
        ComplaintRuleError,
      )
    },
  )
})

describe("validateSheet (docs/data-model/complaints.md)", () => {
  it("keeps a valid sheet", () => {
    expect(validateSheet(sheet)).toEqual(sheet)
  })

  it("trims texts, uppercases a CE and lowercases emails", () => {
    expect(
      validateSheet({
        ...sheet,
        consumer_first_name: "  Ana ",
        consumer_document_type: "ce",
        consumer_document_number: " ab1234567 ",
        consumer_email: " Ana@Example.COM ",
        guardian_full_name: " Rosa ",
        guardian_email: " ROSA@example.com",
        claim_detail: "\n No encienden \n",
      }),
    ).toMatchObject({
      consumer_first_name: "Ana",
      consumer_document_number: "AB1234567",
      consumer_email: "ana@example.com",
      guardian_full_name: "Rosa",
      guardian_email: "rosa@example.com",
      claim_detail: "No encienden",
    })
  })

  it("stores null for omitted nullable fields", () => {
    const {
      consumer_phone,
      guardian_full_name,
      guardian_address,
      guardian_phone,
      guardian_email,
      goods_order_number,
      goods_description,
      claimed_amount,
      claim_request,
      ...required
    } = sheet
    expect(validateSheet(required)).toMatchObject({
      consumer_phone: null,
      guardian_full_name: null,
      goods_order_number: null,
      claimed_amount: null,
      claim_request: null,
    })
  })

  it("counts characters as PostgreSQL does", () => {
    const name = "😀".repeat(60)
    expect(
      validateSheet({ ...sheet, consumer_first_name: name })
        .consumer_first_name,
    ).toBe(name)
  })

  it.each([
    ["consumer_first_name", 60],
    ["consumer_last_name", 60],
    ["consumer_address_line", 150],
    ["goods_description", 500],
    ["claim_detail", 4000],
    ["claim_request", 2000],
  ] as const)("bounds %s to %i characters", (field, max) => {
    expect(() =>
      validateSheet({ ...sheet, [field]: "a".repeat(max) }),
    ).not.toThrow()
    for (const value of ["a".repeat(max + 1), "   ", "a\u0000b"]) {
      expect(() => validateSheet({ ...sheet, [field]: value })).toThrow(field)
    }
  })

  it.each([
    ["guardian_full_name", 120],
    ["guardian_address", 150],
    ["consumer_email", 254],
    ["guardian_email", 254],
  ] as const)("bounds %s to %i characters", (field, max) => {
    const base = { ...sheet, guardian_full_name: "Rosa" }
    expect(() =>
      validateSheet({ ...base, [field]: "a".repeat(max) }),
    ).not.toThrow()
    expect(() =>
      validateSheet({ ...base, [field]: "a".repeat(max + 1) }),
    ).toThrow(field)
  })

  it.each([
    ["consumer_document_number", "1234567"],
    ["consumer_phone", "12345"],
    ["consumer_phone", "1234567890123456"],
    ["consumer_distrito_code", "15012"],
    ["consumer_departamento_name", " "],
    ["consumer_provincia_name", ""],
    ["consumer_distrito_name", ""],
    ["goods_order_number", "MG-26-1"],
    ["claimed_amount", -1],
    ["claimed_amount", 1.234],
    ["claimed_amount", Number.NaN],
    ["claimed_amount", Number.POSITIVE_INFINITY],
    ["kind", "other"],
    ["response_channel", "sms"],
    ["consumer_document_type", "ruc"],
    ["goods_type", "other"],
    ["declaration_accepted", false],
    // A guardian column without the guardian's name.
    ["guardian_phone", "987654321"],
  ])("refuses %s = %p", (field, value) => {
    expect(() => validateSheet({ ...sheet, [field]: value })).toThrow(
      ComplaintRuleError,
    )
  })

  it("never echoes what the consumer typed", () => {
    expect(() =>
      validateSheet({ ...sheet, consumer_document_number: "99999" }),
    ).not.toThrow(/99999/)
  })
})

describe("assertSubmission and answerBody", () => {
  const id = "3f8b1c2e-9d4a-4b6f-8a1e-2c5d7e9f0a1b"
  const hash = "a".repeat(64)

  it("lowercases the submission id", () => {
    expect(
      assertSubmission({
        submission_id: id.toUpperCase(),
        submission_hash: hash,
      }),
    ).toEqual({ submission_id: id, submission_hash: hash })
  })

  it.each([
    [{ submission_id: "x", submission_hash: hash }],
    [{ submission_id: id, submission_hash: "A".repeat(64) }],
  ])("refuses %p", (submission) => {
    expect(() => assertSubmission(submission)).toThrow(ComplaintRuleError)
  })

  it("bounds the answer body", () => {
    expect(answerBody("  Se cambió  ")).toBe("Se cambió")
    expect(() => answerBody(" ")).toThrow("body")
    expect(() => answerBody("a".repeat(4001))).toThrow("body")
  })
})
