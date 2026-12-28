/*
 * The Hoja de Reclamación as the consumer reads it: the constancia route, the
 * proof stored with the email and the email itself show this one view.
 */
import { LIMA_TIME_ZONE } from "../lib/lima-date"
import type { ComplaintRow } from "../modules/complaints/service"
import { escapeHtml } from "./layout"

/** The sheet without internal ids, submission, hash or token. */
export const complaintSheetView = (row: ComplaintRow) => ({
  number: row.number,
  filed_at: new Date(row.filed_at).toISOString(),
  response_due_date: row.response_due_date,
  response_channel: row.response_channel,
  provider: {
    trade_name: row.provider_trade_name,
    legal_name: row.provider_legal_name,
    ruc: row.provider_ruc,
    address: row.provider_address,
  },
  consumer: {
    first_name: row.consumer_first_name,
    last_name: row.consumer_last_name,
    document_type: row.consumer_document_type,
    document_number: row.consumer_document_number,
    email: row.consumer_email,
    phone: row.consumer_phone,
    address_line: row.consumer_address_line,
    distrito_code: row.consumer_distrito_code,
    departamento_name: row.consumer_departamento_name,
    provincia_name: row.consumer_provincia_name,
    distrito_name: row.consumer_distrito_name,
    guardian: row.guardian_full_name
      ? {
          full_name: row.guardian_full_name,
          address: row.guardian_address,
          phone: row.guardian_phone,
          email: row.guardian_email,
        }
      : null,
  },
  goods: {
    type: row.goods_type,
    order_number: row.goods_order_number,
    description: row.goods_description,
    claimed_amount: row.claimed_amount,
    currency_code: row.currency_code,
  },
  claim: {
    kind: row.kind,
    detail: row.claim_detail,
    request: row.claim_request,
  },
})

const NOT_GIVEN = "No indicado"
const PENDING_PROVIDER = "Por definir"

const LABELS = {
  dni: "DNI",
  ce: "Carné de extranjería",
  producto: "Producto",
  servicio: "Servicio",
  reclamo: "Reclamo",
  queja: "Queja",
  email: "Correo electrónico",
  carta: "Carta",
} as const

const dateTimeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: LIMA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

const limaDateTime = (instant: string): string => {
  const part = Object.fromEntries(
    dateTimeFormat
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  )
  return `${part.day}/${part.month}/${part.year} ${part.hour}:${part.minute} (hora de Lima)`
}

/** "2026-11-25" as "25/11/2026". */
const calendarDate = (date: string): string =>
  date.split("-").reverse().join("/")

type Section = { title: string; rows: [label: string, value: string][] }

const sectionsOf = (row: ComplaintRow): Section[] => {
  const view = complaintSheetView(row)
  const { provider, consumer, goods, claim } = view
  const given = (value: string | null | undefined) => value || NOT_GIVEN
  const identity = (value: string | null) => value || PENDING_PROVIDER
  const guardian: Section[] = consumer.guardian
    ? [
        {
          title: "Padre, madre o apoderado",
          rows: [
            ["Nombre completo", consumer.guardian.full_name],
            ["Domicilio", given(consumer.guardian.address)],
            ["Teléfono", given(consumer.guardian.phone)],
            ["Correo electrónico", given(consumer.guardian.email)],
          ],
        },
      ]
    : []

  return [
    {
      title: "Hoja",
      rows: [
        ["Número", view.number],
        ["Fecha y hora de registro", limaDateTime(view.filed_at)],
      ],
    },
    {
      title: "Proveedor",
      rows: [
        ["Nombre comercial", provider.trade_name],
        ["Razón social", identity(provider.legal_name)],
        ["RUC", identity(provider.ruc)],
        ["Domicilio", identity(provider.address)],
      ],
    },
    {
      title: "Consumidor reclamante",
      rows: [
        ["Nombres", consumer.first_name],
        ["Apellidos", consumer.last_name],
        ["Tipo de documento", LABELS[consumer.document_type]],
        ["Número de documento", consumer.document_number],
        ["Correo electrónico", consumer.email],
        ["Teléfono", given(consumer.phone)],
        ["Domicilio", consumer.address_line],
        ["Distrito", consumer.distrito_name],
        ["Provincia", consumer.provincia_name],
        ["Departamento", consumer.departamento_name],
      ],
    },
    ...guardian,
    {
      title: "Bien contratado",
      rows: [
        ["Tipo", LABELS[goods.type]],
        ["Número de pedido", given(goods.order_number)],
        ["Descripción", given(goods.description)],
        [
          "Monto reclamado",
          goods.claimed_amount === null
            ? NOT_GIVEN
            : `S/ ${goods.claimed_amount.toFixed(2)}`,
        ],
      ],
    },
    {
      title: "Detalle de la reclamación",
      rows: [
        ["Tipo", LABELS[claim.kind]],
        ["Detalle", claim.detail],
        ["Pedido del consumidor", given(claim.request)],
      ],
    },
    {
      title: "Respuesta",
      rows: [
        ["Medio de respuesta", LABELS[view.response_channel]],
        ["Fecha límite de respuesta", calendarDate(view.response_due_date)],
        ["Plazo", "15 días hábiles, improrrogables"],
        [
          "Declaración del consumidor",
          "Declaró que la información es verdadera",
        ],
      ],
    },
  ]
}

/** The whole sheet, printable from a mail client, and its text version. */
export const renderComplaintSheet = (
  row: ComplaintRow,
): { html: string; text: string } => {
  const sections = sectionsOf(row)
  const cell = "border:1px solid #999;padding:6px;text-align:left;"
  const html = sections
    .map(
      ({ title, rows }) =>
        `<h2 style="font-size:15px;margin:16px 0 4px">${escapeHtml(title)}</h2>` +
        `<table style="width:100%;border-collapse:collapse;font-size:13px">` +
        rows
          .map(
            ([label, value]) =>
              `<tr><th style="${cell}width:35%">${escapeHtml(label)}</th>` +
              `<td style="${cell}white-space:pre-wrap">${escapeHtml(value)}</td></tr>`,
          )
          .join("") +
        "</table>",
    )
    .join("")
  const text = sections
    .map(({ title, rows }) =>
      [title, ...rows.map(([label, value]) => `${label}: ${value}`)].join("\n"),
    )
    .join("\n\n")
  return { html, text }
}
