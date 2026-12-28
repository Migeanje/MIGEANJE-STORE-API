/*
 * Filing a Hoja de Reclamación (ADR 0006 decision 3): the strict body, its
 * normalized form and hash, and the workflow that stores the sheet.
 */
import { createHash } from "node:crypto"
import type { IEventBusModuleService, Logger } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { z } from "@medusajs/framework/zod"
import { COMPLAINTS_MODULE } from "../../modules/complaints"
import {
  COMPLAINT_KINDS,
  CONSUMER_DOCUMENT_TYPES,
  type ComplaintSheet,
  GOODS_TYPES,
  RESPONSE_CHANNELS,
} from "../../modules/complaints/domain/sheet"
import type ComplaintsModuleService from "../../modules/complaints/service"
import { UBIGEO_SHIPPING_MODULE } from "../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"
import type { ResolvedUbigeo } from "../../modules/ubigeo-shipping/service"

// Every string is trimmed; an optional one left out, null or blank is null.
const required = z.string().trim().min(1)
const optional = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value || null)
const email = z.string().trim().toLowerCase().pipe(z.email())
const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.union([z.literal(""), z.email()]))
  .nullish()
  .transform((value) => value || null)

const ComplaintBody = z.strictObject({
  submission_id: z.string().trim().toLowerCase().pipe(z.guid()),
  response_channel: z.enum(RESPONSE_CHANNELS),
  declaration_accepted: z.literal(true),
  consumer: z
    .strictObject({
      first_name: required,
      last_name: required,
      document_type: z.enum(CONSUMER_DOCUMENT_TYPES),
      document_number: required,
      email,
      phone: optional,
      address_line: required,
      distrito_code: required,
      guardian: z
        .strictObject({
          full_name: required,
          address: optional,
          phone: optional,
          email: optionalEmail,
        })
        .nullish()
        .transform((value) => value ?? null),
    })
    .transform((consumer) => ({
      ...consumer,
      document_number:
        consumer.document_type === "ce"
          ? consumer.document_number.toUpperCase()
          : consumer.document_number,
    })),
  goods: z.strictObject({
    type: z.enum(GOODS_TYPES),
    order_number: optional,
    description: optional,
    claimed_amount: z
      .number()
      .nullish()
      .transform((value) => value ?? null),
  }),
  claim: z.strictObject({
    kind: z.enum(COMPLAINT_KINDS),
    detail: required,
    request: optional,
  }),
})

export type ComplaintBodyInput = z.infer<typeof ComplaintBody>

/** The normalized body. Its refusal never says what was sent. */
export const parseComplaintBody = (raw: unknown): ComplaintBodyInput => {
  const parsed = ComplaintBody.safeParse(raw)
  if (!parsed.success) {
    // Never the parser's message: it can quote what was sent.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid complaint fields",
    )
  }
  return parsed.data
}

/** JSON with sorted keys, so the order a client wrote them in does not count. */
const canonical = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  const entries = Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
  return `{${entries.join(",")}}`
}

/** SHA-256 of the normalized body without its `submission_id`. */
export const submissionHash = ({
  submission_id,
  ...body
}: ComplaintBodyInput): string =>
  createHash("sha256").update(canonical(body)).digest("hex")

export const toSheet = (
  { consumer, goods, claim, ...body }: ComplaintBodyInput,
  place: ResolvedUbigeo,
): ComplaintSheet => ({
  kind: claim.kind,
  response_channel: body.response_channel,
  declaration_accepted: body.declaration_accepted,
  consumer_first_name: consumer.first_name,
  consumer_last_name: consumer.last_name,
  consumer_document_type: consumer.document_type,
  consumer_document_number: consumer.document_number,
  consumer_email: consumer.email,
  consumer_phone: consumer.phone,
  consumer_address_line: consumer.address_line,
  consumer_distrito_code: consumer.distrito_code,
  consumer_departamento_name: place.departamento.name,
  consumer_provincia_name: place.provincia.name,
  consumer_distrito_name: place.distrito.name,
  guardian_full_name: consumer.guardian?.full_name ?? null,
  guardian_address: consumer.guardian?.address ?? null,
  guardian_phone: consumer.guardian?.phone ?? null,
  guardian_email: consumer.guardian?.email ?? null,
  goods_type: goods.type,
  goods_order_number: goods.order_number,
  goods_description: goods.description,
  claimed_amount: goods.claimed_amount,
  claim_detail: claim.detail,
  claim_request: claim.request,
})

const resolveComplaintSheetStep = createStep(
  "resolve-complaint-sheet",
  async (body: ComplaintBodyInput, { container }) => {
    const ubigeo = container.resolve<UbigeoShippingModuleService>(
      UBIGEO_SHIPPING_MODULE,
    )
    const place = await ubigeo.resolveDistrito(body.consumer.distrito_code)
    if (!place) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Unknown distrito_code",
      )
    }
    return new StepResponse({
      sheet: toSheet(body, place),
      submission: {
        submission_id: body.submission_id,
        submission_hash: submissionHash(body),
      },
    })
  },
)

// No compensation: a filed sheet is never undone.
const fileComplaintStep = createStep(
  "file-complaint",
  async (
    input: {
      sheet: ComplaintSheet
      submission: { submission_id: string; submission_hash: string }
    },
    { container },
  ) => {
    const complaints =
      container.resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
    return new StepResponse(
      await complaints.file(input.sheet, input.submission),
    )
  },
)

/*
 * `complaint.filed`, without `emitEventStep`: that one stages the event in
 * Redis and waits for it, and the Redis event bus waits as long as Redis is
 * down, while the book must stay open. Nothing runs after the filing that
 * could fail, so there is nothing to hold the event back for. Not awaited: the
 * bus sends it when Redis returns.
 */
const announceComplaintStep = createStep(
  "announce-complaint",
  async (input: { id: string; created: boolean }, { container }) => {
    if (input.created) {
      const logger = container.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
      container
        .resolve<IEventBusModuleService>(Modules.EVENT_BUS)
        .emit({ name: "complaint.filed", data: { id: input.id } })
        .catch((error: Error) => {
          logger.error(
            `complaint.filed was not emitted for ${input.id} (${error.name})`,
          )
        })
    }
    return new StepResponse(undefined)
  },
)

export const fileComplaintWorkflow = createWorkflow(
  "file-complaint",
  (input: ComplaintBodyInput) => {
    const resolved = resolveComplaintSheetStep(input)
    const filed = fileComplaintStep(resolved)
    announceComplaintStep(
      transform({ filed }, ({ filed }) => ({
        id: filed.complaint.id,
        created: filed.created,
      })),
    )
    return new WorkflowResponse(filed)
  },
)
