/**
 * Answers to a Hoja de Reclamación (ADR 0006 decision 6). An answer is
 * appended first and never removed, so no step compensates: an email that
 * fails leaves it pending, to be sent again from the admin.
 */
import type {
  INotificationModuleService,
  MedusaContainer,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { complaintAnswerEmail } from "../../emails/complaint-answer-email"
import { sendAdminAlert } from "../../lib/admin-alert"
import {
  writeAnswerNotRecorded,
  writeAnswerNotSent,
} from "../../lib/complaint-alerts/message"
import { COMPLAINTS_MODULE } from "../../modules/complaints"
import type ComplaintsModuleService from "../../modules/complaints/service"
import { deliverComplaintEmail } from "./deliver-email"

export type AnswerComplaintInput = {
  complaint_id: string
  body: string
  delivered_on?: string | null
  actor_id: string
}

export type AnswerRef = { complaint_id: string; answer_id: string }

export type DeliveryOutcome = "sent" | "failed" | "unrecorded" | "not_pending"

const LOCK_TIMEOUT_SECONDS = 30

const complaints = (container: MedusaContainer) =>
  container.resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)

const attemptKey = (answerId: string, attempt: number) =>
  `complaint-answer:${answerId}:${attempt}`

/** Logs and alerts by number only; an alert that fails is logged too. */
const report = async (
  container: MedusaContainer,
  code: string,
  number: string,
  text: string,
) => {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  logger.error(`${code}: ${number}`)
  try {
    await sendAdminAlert(container, { text })
  } catch {
    logger.error(`${code}_alert_not_sent: ${number}`)
  }
}

/**
 * An earlier attempt whose email went out but was never recorded, so it is not
 * sent a second time.
 */
const earlierSend = async (
  container: MedusaContainer,
  answerId: string,
  attempts: number,
) => {
  if (!attempts) return undefined
  const keys = Array.from({ length: attempts }, (_, index) =>
    attemptKey(answerId, index + 1),
  )
  const stored = await container
    .resolve<INotificationModuleService>(Modules.NOTIFICATION)
    // `idempotency_key` filters in the module; its filter type leaves it out.
    .listNotifications({ idempotency_key: keys } as object)
  return stored.find((notification) => notification.status === "success")
}

const send = async (
  container: MedusaContainer,
  { complaint_id, answer_id }: AnswerRef,
): Promise<DeliveryOutcome> => {
  const service = complaints(container)
  const sheet = await service.getForAdmin(complaint_id)
  const answer = sheet.answers.find(({ id }) => id === answer_id)
  if (!answer) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Answer not found")
  }
  if (answer.channel !== "email" || answer.communicated_at) {
    return "not_pending"
  }

  const record = async (at: Date, notificationId: string) => {
    try {
      await service.markAnswerCommunicated(answer_id, at, notificationId)
      return "sent" as const
    } catch {
      await report(
        container,
        "complaint_answer_not_recorded",
        sheet.number,
        writeAnswerNotRecorded(sheet.number),
      )
      return "unrecorded" as const
    }
  }

  const earlier = await earlierSend(
    container,
    answer_id,
    answer.delivery_attempts,
  )
  if (earlier) return record(new Date(earlier.created_at), earlier.id)

  const attempt = await service.claimAnswerDelivery(
    answer_id,
    answer.delivery_attempts,
  )
  if (attempt === null) return "not_pending"

  const email = complaintAnswerEmail({ ...sheet, body: answer.body })
  let notificationId: string
  try {
    const delivered = await deliverComplaintEmail(container, {
      to: sheet.consumer_email,
      template: "complaint-answer",
      ...email,
      data: { number: sheet.number, answer_id, ...email },
      idempotency_key: attemptKey(answer_id, attempt),
      resource_id: complaint_id,
    })
    notificationId = delivered.notification_id
  } catch {
    // The provider's message can quote the address: it is not logged.
    await report(
      container,
      "complaint_answer_not_sent",
      sheet.number,
      writeAnswerNotSent(sheet.number),
    )
    return "failed"
  }
  return record(new Date(), notificationId)
}

/**
 * Sends an email answer that is still pending. The lock makes a second caller
 * wait and find it sent: the claim alone would let it take the next attempt
 * while the first is still in flight.
 */
export const deliverAnswer = (
  container: MedusaContainer,
  ref: AnswerRef,
): Promise<DeliveryOutcome> =>
  container
    .resolve(Modules.LOCKING)
    .execute(`complaint-answer:${ref.answer_id}`, () => send(container, ref), {
      timeout: LOCK_TIMEOUT_SECONDS,
    })

export const appendComplaintAnswerStep = createStep(
  "append-complaint-answer",
  async (input: AnswerComplaintInput, { container }) => {
    const { complaint_id, body, delivered_on, actor_id } = input
    const answer = await complaints(container).appendAnswer(
      complaint_id,
      { body, delivered_on },
      actor_id,
    )
    return new StepResponse({
      complaint_id,
      answer_id: answer.id,
      channel: answer.channel,
    })
  },
)

/** The first send. The answer is stored by now, so nothing here may fail. */
export const deliverNewAnswerStep = createStep(
  "deliver-new-answer",
  async (input: AnswerRef & { channel: "email" | "carta" }, { container }) => {
    if (input.channel === "email") {
      try {
        await deliverAnswer(container, input)
      } catch {
        const { number } = await complaints(container).getForAdmin(
          input.complaint_id,
        )
        await report(
          container,
          "complaint_answer_not_sent",
          number,
          writeAnswerNotSent(number),
        )
      }
    }
    return new StepResponse({ answer_id: input.answer_id })
  },
)

/** Sends a pending email answer again; refused once it is communicated. */
export const sendPendingAnswerStep = createStep(
  "send-pending-answer",
  async (input: AnswerRef, { container }) => {
    const outcome = await deliverAnswer(container, input)
    if (outcome === "not_pending") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only an email answer not sent yet can be sent",
      )
    }
    return new StepResponse({ outcome })
  },
)

export const answerComplaintWorkflow = createWorkflow(
  "answer-complaint",
  (input: AnswerComplaintInput) => {
    const answer = appendComplaintAnswerStep(input)
    return new WorkflowResponse(deliverNewAnswerStep(answer))
  },
)

export const sendComplaintAnswerWorkflow = createWorkflow(
  "send-complaint-answer",
  (input: AnswerRef) => new WorkflowResponse(sendPendingAnswerStep(input)),
)
