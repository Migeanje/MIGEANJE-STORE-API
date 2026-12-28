/**
 * The owner's alerts about the Libro de Reclamaciones, in neutral Peruvian
 * Spanish. They carry numbers, kinds and dates only, never personal data.
 */
import type { ComplaintKind } from "../../modules/complaints/domain/sheet"
import type { ComplaintAlert } from "../../modules/complaints/service"

/** Keeps the daily message under Telegram's 4096 characters. */
export const MAX_LISTED = 30

const RED = "🔴"
const ORANGE = "🟠"
const YELLOW = "🟡"

const KINDS: Record<ComplaintKind, string> = {
  reclamo: "Reclamo",
  queja: "Queja",
}

const businessDays = (count: number) =>
  `${count} ${count === 1 ? "día hábil" : "días hábiles"}`

export const writeFiledAlert = (sheet: ComplaintAlert): string =>
  `${KINDS[sheet.kind]} ${sheet.number}: vence el ${sheet.response_due_date} (${businessDays(sheet.business_days_left)}).`

const colorOf = ({ business_days_left }: ComplaintAlert) => {
  if (business_days_left <= 0) return RED
  return business_days_left <= 2 ? ORANGE : YELLOW
}

const deadline = ({
  business_days_left: left,
  response_due_date: due,
}: ComplaintAlert) => {
  if (left < 0) {
    return `vencido hace ${businessDays(-left)} (venció el ${due})`
  }
  if (left === 0) return `vence hoy (${due})`
  return `quedan ${businessDays(left)} (vence el ${due})`
}

/** One message for every sheet to alert today, the most urgent first. */
export const writeDeadlineAlert = (sheets: ComplaintAlert[]): string => {
  const sorted = [...sheets].sort(
    (a, b) =>
      a.business_days_left - b.business_days_left ||
      a.response_due_date.localeCompare(b.response_due_date) ||
      a.number.localeCompare(b.number),
  )
  const count = `${sorted.length} ${sorted.length === 1 ? "hoja" : "hojas"}`
  const left = sorted.length - MAX_LISTED
  return [
    `${colorOf(sorted[0])} Libro de Reclamaciones: ${count} por responder.`,
    ...sorted
      .slice(0, MAX_LISTED)
      .map(
        (sheet) =>
          `${colorOf(sheet)} ${KINDS[sheet.kind]} ${sheet.number}: ${deadline(sheet)}.`,
      ),
    ...(left > 0
      ? [`Y ${left} más que no entran aquí: revísalas en el panel.`]
      : []),
  ].join("\n")
}

export const writeAnswerNotSent = (number: string): string =>
  `No se pudo enviar por correo la respuesta de la Hoja de Reclamación ${number}. Quedó guardada: reintenta el envío desde el panel.`

export const writeAnswerNotRecorded = (number: string): string =>
  `La respuesta de la Hoja de Reclamación ${number} se envió, pero no quedó registrada. Reintenta el envío desde el panel: se registrará sin enviar otro correo.`
