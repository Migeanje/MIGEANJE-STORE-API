/**
 * What the admin API shows of a sheet. Fields are picked one by one, so the
 * access token, the submission id and its hash can never leave.
 */
import type { MedusaContainer } from "@medusajs/framework/types"
import { complaintSheetView } from "../../emails/complaint-sheet"
import { limaDate } from "../../lib/lima-date"
import { COMPLAINTS_MODULE } from "../../modules/complaints"
import { businessDaysLeft } from "../../modules/complaints/domain/deadline"
import { conditionsOf, stateOf } from "../../modules/complaints/domain/state"
import type ComplaintsModuleService from "../../modules/complaints/service"
import type {
  AdminComplaintFilters,
  ComplaintWithAnswers,
} from "../../modules/complaints/service"

export const toComplaintListItem = (
  sheet: ComplaintWithAnswers,
  today: string,
) => ({
  id: sheet.id,
  number: sheet.number,
  kind: sheet.kind,
  filed_at: sheet.filed_at,
  response_due_date: sheet.response_due_date,
  business_days_left: sheet.answered_at
    ? null
    : businessDaysLeft(today, sheet.response_due_date),
  consumer_name: `${sheet.consumer_first_name} ${sheet.consumer_last_name}`,
  response_channel: sheet.response_channel,
  state: stateOf(sheet),
  conditions: conditionsOf(sheet, sheet.answers, today),
  copy_sent_at: sheet.copy_sent_at,
  answered_at: sheet.answered_at,
})

export const toComplaintDetail = (
  sheet: ComplaintWithAnswers,
  today: string,
) => {
  // The same nesting the consumer reads (S2.4).
  const { provider, consumer, goods, claim } = complaintSheetView(sheet)
  return {
    ...toComplaintListItem(sheet, today),
    provider,
    consumer,
    goods,
    claim,
    copy_attempts: sheet.copy_attempts,
    answers: sheet.answers.map((answer) => ({
      id: answer.id,
      body: answer.body,
      channel: answer.channel,
      communicated_at: answer.communicated_at,
      delivery_attempts: answer.delivery_attempts,
      recorded_by: answer.recorded_by,
      created_at: answer.created_at,
    })),
  }
}

const complaints = (container: MedusaContainer) =>
  container.resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)

export const listComplaintsForAdmin = async (
  container: MedusaContainer,
  filters: AdminComplaintFilters,
) => {
  const today = limaDate(new Date())
  const { complaints: sheets, count } = await complaints(
    container,
  ).listForAdmin(filters, today)
  return {
    complaints: sheets.map((sheet) => toComplaintListItem(sheet, today)),
    count,
    limit: filters.limit,
    offset: filters.offset,
  }
}

/** Throws not-found for an unknown id. */
export const readComplaintForAdmin = async (
  container: MedusaContainer,
  id: string,
) =>
  toComplaintDetail(
    await complaints(container).getForAdmin(id),
    limaDate(new Date()),
  )
