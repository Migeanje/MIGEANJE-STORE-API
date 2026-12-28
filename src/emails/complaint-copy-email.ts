import type { ComplaintRow } from "../modules/complaints/service"
import { renderComplaintSheet } from "./complaint-sheet"
import { type EmailContent, escapeHtml } from "./layout"

const INTRO =
  "Registramos tu Hoja de Reclamación. Esta es tu copia: guárdala o imprímela."

/** The legal copy of the sheet (ADR 0006 decision 4). */
export const complaintCopyEmail = (row: ComplaintRow): EmailContent => {
  const title = `Hoja de Reclamación ${row.number}`
  const sheet = renderComplaintSheet(row)
  return {
    subject: `Copia de tu ${title}`,
    html:
      `<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto">` +
      `<h1 style="font-size:20px">${escapeHtml(title)}</h1>` +
      `<p>${escapeHtml(INTRO)}</p>` +
      sheet.html +
      "</div>",
    text: [title, "", INTRO, "", sheet.text].join("\n"),
  }
}
