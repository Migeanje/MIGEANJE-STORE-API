import { limaDate } from "../lib/lima-date"
import type { ComplaintKind } from "../modules/complaints/domain/sheet"
import { type EmailContent, escapeHtml } from "./layout"

export type ComplaintAnswerEmailInput = {
  number: string
  kind: ComplaintKind
  filed_at: Date
  provider_trade_name: string
  provider_legal_name: string | null
  provider_ruc: string | null
  provider_address: string | null
  body: string
}

const KINDS: Record<ComplaintKind, string> = {
  reclamo: "Reclamo",
  queja: "Queja",
}

/** The answer to a Hoja de Reclamación (ADR 0006 decision 6). */
export const complaintAnswerEmail = (
  input: ComplaintAnswerEmailInput,
): EmailContent => {
  const subject = `Respuesta a tu Hoja de Reclamación ${input.number}`
  const intro = "Esta es la respuesta a la hoja que registraste con nosotros."
  const facts = [
    ["Número de hoja", input.number],
    [
      "Fecha de registro",
      limaDate(input.filed_at).split("-").reverse().join("/"),
    ],
    ["Tipo", KINDS[input.kind]],
    ["Nombre comercial", input.provider_trade_name],
    ["Razón social", input.provider_legal_name ?? "Por definir"],
    ["RUC", input.provider_ruc ?? "Por definir"],
    ["Domicilio", input.provider_address ?? "Por definir"],
  ]
  const text = [
    subject,
    "",
    intro,
    "",
    ...facts.map(([label, value]) => `${label}: ${value}`),
    "",
    "Respuesta:",
    input.body,
  ].join("\n")
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto">` +
    `<h1 style="font-size:20px">${escapeHtml(subject)}</h1>` +
    `<p>${escapeHtml(intro)}</p>` +
    `<p>${facts.map(([label, value]) => `<strong>${label}:</strong> ${escapeHtml(value)}`).join("<br>")}</p>` +
    `<h2 style="font-size:16px">Respuesta</h2>` +
    `<p style="white-space:pre-wrap">${escapeHtml(input.body)}</p>` +
    `</div>`
  return { subject, html, text }
}
