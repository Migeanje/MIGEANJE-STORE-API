import type {
  INotificationModuleService,
  Logger,
  MedusaContainer,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  type MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { complaintCopyEmail } from "../../emails/complaint-copy-email"
import { complaintSheetView } from "../../emails/complaint-sheet"
import { sendAdminAlert } from "../../lib/admin-alert"
import { COMPLAINTS_MODULE } from "../../modules/complaints"
import type ComplaintsModuleService from "../../modules/complaints/service"
import type { ComplaintRow } from "../../modules/complaints/service"
import { deliverComplaintEmail } from "./deliver-email"

export type SendComplaintCopyInput = {
  complaint_id: string
  /** The owner asks for it again, sent or not. */
  resend?: boolean
}

export type CopyOutcome = { copy: "sent" | "pending" }

// Only the kind of error: a message can quote the email or the statement.
const errorKind = (error: unknown): string =>
  (error as MedusaError)?.type ?? (error as Error)?.name ?? "unknown"

/** The alert is not awaited: it must not hold the filing answer. */
export const reportCopyFailure = (
  container: MedusaContainer,
  { number, kind }: Pick<ComplaintRow, "number" | "kind">,
  error: unknown,
): void => {
  const logger = container.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
  logger.error(
    `The copy of complaint ${number} was not sent (${errorKind(error)})`,
  )
  const of = kind === "queja" ? "de la queja" : "del reclamo"
  sendAdminAlert(container, {
    text: `Migeanje Store: no se pudo enviar por correo la copia ${of} ${number}. Reenvíala desde el panel.`,
  }).catch((alertError: unknown) => {
    logger.error(
      `The copy alert was not delivered (complaint ${number}, ${errorKind(alertError)})`,
    )
  })
}

const LOCK_TIMEOUT_SECONDS = 30

const attemptKey = (complaintId: string, attempt: number) =>
  `complaint-copy:${complaintId}:${attempt}`

/**
 * The outcome of the last attempt when its send ended after `since`: the
 * notification is updated when the provider answers.
 */
const endedSince = async (
  container: MedusaContainer,
  { id, copy_attempts }: Pick<ComplaintRow, "id" | "copy_attempts">,
  since: Date,
): Promise<CopyOutcome | undefined> => {
  const [stored] = await container
    .resolve<INotificationModuleService>(Modules.NOTIFICATION)
    // `idempotency_key` filters in the module; its filter type leaves it out.
    .listNotifications({
      idempotency_key: attemptKey(id, copy_attempts),
    } as object)
  const { updated_at } = (stored ?? {}) as { updated_at?: Date | string }
  if (!updated_at || new Date(updated_at) < since) return undefined
  return { copy: stored.status === "success" ? "sent" : "pending" }
}

/**
 * Claims the attempt, sends the copy and records it (ADR 0006 decision 4). A
 * failed send answers `pending`; only an unknown complaint throws.
 *
 * The lock makes a second caller wait: when a send ended after it asked, it
 * answers with that outcome instead of sending another email. The claim alone would
 * let it take the next attempt while the first is still in flight.
 */
export const sendComplaintCopy = async (
  container: MedusaContainer,
  input: SendComplaintCopyInput,
): Promise<CopyOutcome> => {
  const askedAt = new Date()
  const complaint = await container
    .resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
    .getForAdmin(input.complaint_id)
  if (!input.resend && complaint.copy_sent_at) return { copy: "sent" }
  try {
    return await container
      .resolve(Modules.LOCKING)
      .execute(
        `complaint-copy:${complaint.id}`,
        () => send(container, input, askedAt),
        { timeout: LOCK_TIMEOUT_SECONDS },
      )
  } catch (error) {
    reportCopyFailure(container, complaint, error)
    return { copy: "pending" }
  }
}

const send = async (
  container: MedusaContainer,
  { complaint_id, resend = false }: SendComplaintCopyInput,
  askedAt: Date,
): Promise<CopyOutcome> => {
  const complaints =
    container.resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
  const complaint = await complaints.getForAdmin(complaint_id)
  if (!resend && complaint.copy_sent_at) return { copy: "sent" }
  const ended = await endedSince(container, complaint, askedAt)
  if (ended) return ended

  try {
    const claim = resend
      ? complaints.claimCopyResend(complaint.id, complaint.copy_attempts)
      : complaints.claimCopyAttempt(complaint.id, complaint.copy_attempts)
    const attempt = await claim
    if (attempt === null) {
      // Someone else is sending it, or just did.
      const latest = await complaints.getForAdmin(complaint_id)
      return { copy: !resend && latest.copy_sent_at ? "sent" : "pending" }
    }
    await deliverComplaintEmail(container, {
      to: complaint.consumer_email,
      template: "complaint-copy",
      ...complaintCopyEmail(complaint),
      data: complaintSheetView(complaint),
      idempotency_key: attemptKey(complaint.id, attempt),
      resource_id: complaint.id,
    })
  } catch (error) {
    reportCopyFailure(container, complaint, error)
    return { copy: "pending" }
  }

  try {
    await complaints.markCopySent(complaint.id, new Date())
  } catch (error) {
    // The consumer has the email, so the answer stays `sent`.
    container
      .resolve<Logger>(ContainerRegistrationKeys.LOGGER)
      .error(
        `The sent copy of complaint ${complaint.number} was not recorded (${errorKind(error)})`,
      )
  }
  return { copy: "sent" }
}

const sendComplaintCopyStep = createStep(
  "send-complaint-copy",
  async (input: SendComplaintCopyInput, { container }) =>
    new StepResponse(await sendComplaintCopy(container, input)),
)

export const sendComplaintCopyWorkflow = createWorkflow(
  "send-complaint-copy",
  (input: SendComplaintCopyInput) =>
    new WorkflowResponse(sendComplaintCopyStep(input)),
)
