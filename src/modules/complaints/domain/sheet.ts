/*
 * The content of a Hoja de Reclamación as the database stores it
 * (docs/data-model/complaints.md). Texts are trimmed before they are checked.
 */
import { ComplaintRuleError } from "./errors"

export const COMPLAINT_KINDS = ["reclamo", "queja"] as const
export type ComplaintKind = (typeof COMPLAINT_KINDS)[number]
export const RESPONSE_CHANNELS = ["email", "carta"] as const
export type ResponseChannel = (typeof RESPONSE_CHANNELS)[number]
export const CONSUMER_DOCUMENT_TYPES = ["dni", "ce"] as const
export type ConsumerDocumentType = (typeof CONSUMER_DOCUMENT_TYPES)[number]
export const GOODS_TYPES = ["producto", "servicio"] as const
export type GoodsType = (typeof GOODS_TYPES)[number]

export const DOCUMENT_PATTERNS: Record<ConsumerDocumentType, string> = {
  dni: "^[0-9]{8}$",
  ce: "^[A-Z0-9]{9,12}$",
}
export const PHONE_PATTERN = "^[0-9]{6,15}$"
export const DISTRITO_PATTERN = "^[0-9]{6}$"
export const ORDER_NUMBER_PATTERN = "^MG-[0-9]{4}-[0-9]{6}$"
export const UUID_PATTERN =
  "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
export const HASH_PATTERN = "^[0-9a-f]{64}$"

export const MAX_LENGTHS = {
  consumer_first_name: 60,
  consumer_last_name: 60,
  consumer_email: 254,
  consumer_address_line: 150,
  guardian_full_name: 120,
  guardian_address: 150,
  guardian_email: 254,
  goods_description: 500,
  claim_detail: 4000,
  claim_request: 2000,
  body: 4000,
} as const

export type ComplaintSheet = {
  kind: ComplaintKind
  response_channel: ResponseChannel
  declaration_accepted: boolean
  consumer_first_name: string
  consumer_last_name: string
  consumer_document_type: ConsumerDocumentType
  consumer_document_number: string
  consumer_email: string
  consumer_phone?: string | null
  consumer_address_line: string
  consumer_distrito_code: string
  consumer_departamento_name: string
  consumer_provincia_name: string
  consumer_distrito_name: string
  guardian_full_name?: string | null
  guardian_address?: string | null
  guardian_phone?: string | null
  guardian_email?: string | null
  goods_type: GoodsType
  goods_order_number?: string | null
  goods_description?: string | null
  /** Soles in major units, at most two decimals (ADR 0001). */
  claimed_amount?: number | null
  claim_detail: string
  claim_request?: string | null
}

/** A checked sheet: every nullable column present. */
export type ValidSheet = Required<ComplaintSheet>

/** Snapshotted on each sheet from the module options. */
export type ComplaintProvider = {
  trade_name: string
  legal_name: string | null
  ruc: string | null
  address: string | null
}

export type ComplaintSubmission = {
  submission_id: string
  submission_hash: string
}

const fail = (field: string): never => {
  throw new ComplaintRuleError(`Invalid ${field}`)
}

/** Characters as PostgreSQL counts them. It cannot store a NUL. */
const text = (field: string, raw: unknown, max = Infinity): string => {
  if (typeof raw !== "string") return fail(field)
  const value = raw.trim()
  const length = [...value].length
  return length === 0 || length > max || value.includes("\u0000")
    ? fail(field)
    : value
}

const bounded = (field: keyof typeof MAX_LENGTHS, raw: unknown): string =>
  text(field, raw, MAX_LENGTHS[field])

const matching = (field: string, raw: unknown, pattern: string): string => {
  const value = text(field, raw)
  return new RegExp(pattern).test(value) ? value : fail(field)
}

const email = (field: "consumer_email" | "guardian_email", raw: unknown) =>
  text(
    field,
    typeof raw === "string" ? raw.trim().toLowerCase() : raw,
    MAX_LENGTHS[field],
  )

const optional = <T>(raw: unknown, check: (value: unknown) => T): T | null =>
  raw === undefined || raw === null ? null : check(raw)

const oneOf = <T extends string>(
  field: string,
  raw: unknown,
  values: readonly T[],
): T => (values.includes(raw as T) ? (raw as T) : fail(field))

const amount = (raw: unknown): number =>
  typeof raw === "number" &&
  raw >= 0 &&
  Number.isSafeInteger(Math.round(raw * 100)) &&
  Number(raw.toFixed(2)) === raw
    ? raw
    : fail("claimed_amount")

export const validateSheet = (input: ComplaintSheet): ValidSheet => {
  if (input.declaration_accepted !== true) fail("declaration_accepted")
  const documentType = oneOf(
    "consumer_document_type",
    input.consumer_document_type,
    CONSUMER_DOCUMENT_TYPES,
  )
  const documentNumber =
    documentType === "ce"
      ? String(input.consumer_document_number).toUpperCase()
      : input.consumer_document_number
  const guardianName = optional(input.guardian_full_name, (v) =>
    bounded("guardian_full_name", v),
  )
  const guardian = <T>(
    field: "guardian_address" | "guardian_phone" | "guardian_email",
    check: (value: unknown) => T,
  ): T | null => {
    const value = optional(input[field], check)
    return value !== null && guardianName === null ? fail(field) : value
  }

  return {
    kind: oneOf("kind", input.kind, COMPLAINT_KINDS),
    response_channel: oneOf(
      "response_channel",
      input.response_channel,
      RESPONSE_CHANNELS,
    ),
    declaration_accepted: true,
    consumer_first_name: bounded(
      "consumer_first_name",
      input.consumer_first_name,
    ),
    consumer_last_name: bounded("consumer_last_name", input.consumer_last_name),
    consumer_document_type: documentType,
    consumer_document_number: matching(
      "consumer_document_number",
      documentNumber,
      DOCUMENT_PATTERNS[documentType],
    ),
    consumer_email: email("consumer_email", input.consumer_email),
    consumer_phone: optional(input.consumer_phone, (v) =>
      matching("consumer_phone", v, PHONE_PATTERN),
    ),
    consumer_address_line: bounded(
      "consumer_address_line",
      input.consumer_address_line,
    ),
    consumer_distrito_code: matching(
      "consumer_distrito_code",
      input.consumer_distrito_code,
      DISTRITO_PATTERN,
    ),
    consumer_departamento_name: text(
      "consumer_departamento_name",
      input.consumer_departamento_name,
    ),
    consumer_provincia_name: text(
      "consumer_provincia_name",
      input.consumer_provincia_name,
    ),
    consumer_distrito_name: text(
      "consumer_distrito_name",
      input.consumer_distrito_name,
    ),
    guardian_full_name: guardianName,
    guardian_address: guardian("guardian_address", (v) =>
      bounded("guardian_address", v),
    ),
    guardian_phone: guardian("guardian_phone", (v) =>
      matching("guardian_phone", v, PHONE_PATTERN),
    ),
    guardian_email: guardian("guardian_email", (v) =>
      email("guardian_email", v),
    ),
    goods_type: oneOf("goods_type", input.goods_type, GOODS_TYPES),
    goods_order_number: optional(input.goods_order_number, (v) =>
      matching("goods_order_number", v, ORDER_NUMBER_PATTERN),
    ),
    goods_description: optional(input.goods_description, (v) =>
      bounded("goods_description", v),
    ),
    claimed_amount: optional(input.claimed_amount, amount),
    claim_detail: bounded("claim_detail", input.claim_detail),
    claim_request: optional(input.claim_request, (v) =>
      bounded("claim_request", v),
    ),
  }
}

export const assertSubmission = (
  submission: ComplaintSubmission,
): ComplaintSubmission => ({
  // A UUID reads the same in either case.
  submission_id: matching(
    "submission_id",
    String(submission.submission_id).toLowerCase(),
    UUID_PATTERN,
  ),
  submission_hash: matching(
    "submission_hash",
    submission.submission_hash,
    HASH_PATTERN,
  ),
})

/** "Observaciones y acciones adoptadas". */
export const answerBody = (raw: string): string => bounded("body", raw)

export const recordedBy = (raw: string): string => text("recorded_by", raw)
