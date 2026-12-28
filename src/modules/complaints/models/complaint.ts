import { model } from "@medusajs/framework/utils"
import { RUC_PATTERN } from "../../../lib/ruc"
import { COMPLAINT_NUMBER_PATTERN } from "../domain/number"
import {
  COMPLAINT_KINDS,
  CONSUMER_DOCUMENT_TYPES,
  DISTRITO_PATTERN,
  DOCUMENT_PATTERNS,
  GOODS_TYPES,
  HASH_PATTERN,
  MAX_LENGTHS,
  ORDER_NUMBER_PATTERN,
  PHONE_PATTERN,
  RESPONSE_CHANNELS,
  UUID_PATTERN,
} from "../domain/sheet"
import ComplaintAnswer from "./complaint-answer"

// A check that yields NULL passes, so nullable columns need no IS NULL branch.
// The patterns avoid `?`, which the migration runner reads as a placeholder.
const matches = (column: string, pattern: string) => `${column} ~ '${pattern}'`
const notBlank = (column: string) => `btrim(${column}) <> ''`
const bounded = (column: keyof typeof MAX_LENGTHS) =>
  `${notBlank(column)} AND char_length(${column}) <= ${MAX_LENGTHS[column]}`
const lowerTrimmed = (column: "consumer_email" | "guardian_email") =>
  `${bounded(column)} AND ${column} = lower(btrim(${column}))`

const CHECKS: Record<string, string> = {
  number_format: matches("number", COMPLAINT_NUMBER_PATTERN),
  year_range: "year BETWEEN 1000 AND 9999",
  sequence_range: "sequence BETWEEN 1 AND 999999999",
  submission_id_format: matches("submission_id", UUID_PATTERN),
  submission_hash_format: matches("submission_hash", HASH_PATTERN),
  access_token_format: matches("access_token", UUID_PATTERN),
  due_date_format: matches("response_due_date", "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
  declaration_accepted: "declaration_accepted = true",
  copy_attempts_range: "copy_attempts >= 0",
  provider_trade_name: notBlank("provider_trade_name"),
  provider_legal_name: notBlank("provider_legal_name"),
  // The check digit is the service's rule.
  provider_ruc: matches("provider_ruc", RUC_PATTERN),
  provider_address: notBlank("provider_address"),
  consumer_first_name: bounded("consumer_first_name"),
  consumer_last_name: bounded("consumer_last_name"),
  ...Object.fromEntries(
    CONSUMER_DOCUMENT_TYPES.map((type) => [
      `consumer_${type}_format`,
      `consumer_document_type <> '${type}' OR ${matches("consumer_document_number", DOCUMENT_PATTERNS[type])}`,
    ]),
  ),
  consumer_email: lowerTrimmed("consumer_email"),
  consumer_phone: matches("consumer_phone", PHONE_PATTERN),
  consumer_address_line: bounded("consumer_address_line"),
  consumer_distrito_code: matches("consumer_distrito_code", DISTRITO_PATTERN),
  consumer_departamento_name: notBlank("consumer_departamento_name"),
  consumer_provincia_name: notBlank("consumer_provincia_name"),
  consumer_distrito_name: notBlank("consumer_distrito_name"),
  guardian_needs_name:
    "guardian_full_name IS NOT NULL OR (guardian_address IS NULL AND guardian_phone IS NULL AND guardian_email IS NULL)",
  guardian_full_name: bounded("guardian_full_name"),
  guardian_address: bounded("guardian_address"),
  guardian_phone: matches("guardian_phone", PHONE_PATTERN),
  guardian_email: lowerTrimmed("guardian_email"),
  goods_order_number: matches("goods_order_number", ORDER_NUMBER_PATTERN),
  goods_description: bounded("goods_description"),
  claimed_amount_range: "claimed_amount >= 0",
  currency_with_amount: "(currency_code IS NULL) = (claimed_amount IS NULL)",
  currency_code_format: matches("currency_code", "^[a-z]{3}$"),
  claim_detail: bounded("claim_detail"),
  claim_request: bounded("claim_request"),
}

/** One Hoja de Reclamación, as filed. */
const Complaint = model
  .define("complaint", {
    id: model.id({ prefix: "cmpl" }).primaryKey(),
    number: model.text().unique(),
    year: model.number(),
    sequence: model.number(),
    submission_id: model.text().unique(),
    submission_hash: model.text(),
    access_token: model.text(),
    filed_at: model.dateTime(),
    response_due_date: model.text(),
    kind: model.enum([...COMPLAINT_KINDS]),
    response_channel: model.enum([...RESPONSE_CHANNELS]),
    declaration_accepted: model.boolean(),
    // The only three columns that change after filing.
    copy_sent_at: model.dateTime().nullable(),
    copy_attempts: model.number().default(0),
    answered_at: model.dateTime().nullable(),
    provider_trade_name: model.text(),
    provider_legal_name: model.text().nullable(),
    provider_ruc: model.text().nullable(),
    provider_address: model.text().nullable(),
    consumer_first_name: model.text(),
    consumer_last_name: model.text(),
    consumer_document_type: model.enum([...CONSUMER_DOCUMENT_TYPES]),
    consumer_document_number: model.text(),
    consumer_email: model.text(),
    consumer_phone: model.text().nullable(),
    consumer_address_line: model.text(),
    consumer_distrito_code: model.text(),
    consumer_departamento_name: model.text(),
    consumer_provincia_name: model.text(),
    consumer_distrito_name: model.text(),
    guardian_full_name: model.text().nullable(),
    guardian_address: model.text().nullable(),
    guardian_phone: model.text().nullable(),
    guardian_email: model.text().nullable(),
    goods_type: model.enum([...GOODS_TYPES]),
    goods_order_number: model.text().nullable(),
    goods_description: model.text().nullable(),
    claimed_amount: model.bigNumber().nullable(),
    currency_code: model.text().nullable(),
    claim_detail: model.text(),
    claim_request: model.text().nullable(),
    answers: model.hasMany(() => ComplaintAnswer, { mappedBy: "complaint" }),
  })
  .indexes([
    { on: ["year", "sequence"], unique: true },
    // The open sheets list and the deadline alerts.
    { on: ["answered_at", "response_due_date"] },
  ])
  .checks(
    Object.entries(CHECKS).map(([name, expression]) => ({
      name: `complaint_${name}`,
      expression,
    })),
  )

export default Complaint
