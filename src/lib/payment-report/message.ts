/**
 * The report as a Telegram message: plain text in neutral Peruvian Spanish,
 * the most urgent first, without personal data.
 */
import type { ItemKind, Report, ReportItem } from "./classify"
import { HISTORY_DAYS, type Problem, type ProblemCode } from "./facts"

/** Keeps the message under Telegram's 4096 characters. */
export const MAX_LISTED = 10
const MAX_IDS = 3

const limaFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Lima",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

/** `25/12 09:00`, in Lima. */
const limaTime = (time: number) => {
  const parts = Object.fromEntries(
    limaFormat.formatToParts(time).map(({ type, value }) => [type, value]),
  )
  return `${parts.day}/${parts.month} ${parts.hour}:${parts.minute}`
}

const money = (cents: number, currency = "PEN") =>
  `${currency === "PEN" ? "S/" : currency} ${(cents / 100).toFixed(2)}`

const charges = (count: number) =>
  `${count} ${count === 1 ? "cobro" : "cobros"}`

const TITLES: Record<ItemKind, string> = {
  missing_charge: "Pedido pagado sin cobro en Culqi",
  orphan: "Cobro sin pedido",
  duplicate: "Cobro doble (el pedido ya se pagó con otro)",
  canceled: "Pedido cancelado sin devolver todo",
  refund_rejected: "Devolución rechazada",
  refund_unknown: "Devolución en estado desconocido",
  unresolved: "Cobro sin compra identificable",
  refund_pending: "Devolución pendiente",
  unchecked: "Cobro sin comprobar (no pude leer la tienda)",
}

/**
 * Telegram has no text color, so a circle says how urgent it is: act today,
 * check something, keep in mind, or all well.
 */
const RED = "🔴"
const ORANGE = "🟠"
const YELLOW = "🟡"
const GREEN = "🟢"

const COLORS: Record<ItemKind, string> = {
  missing_charge: RED,
  orphan: RED,
  duplicate: RED,
  canceled: RED,
  refund_rejected: RED,
  refund_unknown: ORANGE,
  unresolved: ORANGE,
  unchecked: ORANGE,
  refund_pending: YELLOW,
}

const REFUNDABLE: ItemKind[] = ["orphan", "duplicate", "canceled"]

const colorOf = ({ kind, openRefund }: ReportItem) =>
  // Its refund is on its way: nothing to do today but watch it.
  openRefund && REFUNDABLE.includes(kind) ? YELLOW : COLORS[kind]

/** Green only when everything was read and nothing needs attention. */
function headerColor({ items, problems, noMetadata, unmarked }: Report) {
  const found = [
    ...items.map(colorOf),
    ...(problems.length ? [ORANGE] : []),
    ...(noMetadata || unmarked ? [YELLOW] : []),
  ]
  return [RED, ORANGE, YELLOW].find((color) => found.includes(color)) ?? GREEN
}

// An order exists, but no payment of it holds this charge (ADR 0005, D-g).
const UNPAID_ORDER = "Cobro sin pago en su pedido"
const PAYMENT_WITHOUT_CHARGE = "Pago sin cobro en Culqi"

function action(item: ReportItem): string {
  const { kind, amountCents, currency, returnedCents, openRefund } = item
  if (kind === "missing_charge") {
    return item.orderNumber
      ? "revisa la llave y el CulqiPanel antes de enviar el pedido."
      : "revisa la llave de Culqi y el CulqiPanel."
  }
  if (item.checkFirst && !openRefund) {
    return "comprueba en el CulqiPanel cuánto se devolvió antes de devolver nada."
  }
  if (kind === "refund_rejected") {
    return "el dinero no volvió al cliente; devuélvelo en el CulqiPanel."
  }
  if (kind === "refund_pending") {
    return "revisa en el CulqiPanel que quede Completa; no pidas otra."
  }
  if (kind === "refund_unknown") {
    return "revisa su estado en el CulqiPanel antes de hacer nada."
  }
  if (openRefund) {
    return "ya tiene una devolución en curso; revísala en el CulqiPanel y no pidas otra."
  }
  if (kind === "unchecked") {
    return "comprueba en el admin y en el CulqiPanel si tiene pedido."
  }
  if (kind === "unresolved") {
    return "búscalo en el CulqiPanel; si no tiene pedido, devuélvelo."
  }
  if (kind === "duplicate") return "devuélvelo en el CulqiPanel."
  if (kind === "canceled") {
    return amountCents === undefined
      ? "revisa en el CulqiPanel cuánto falta devolver."
      : `devuelve ${money(amountCents - returnedCents, currency)} en el CulqiPanel.`
  }
  return item.orderNumber
    ? "revisa el pedido con el cliente o devuélvelo en el CulqiPanel."
    : "devuélvelo en el CulqiPanel."
}

function describe(item: ReportItem, index: number): string {
  const { kind, chargeId, amountCents, currency, returnedCents } = item
  let title = TITLES[kind]
  if (kind === "orphan" && item.orderNumber) title = UNPAID_ORDER
  if (kind === "missing_charge" && !item.orderNumber) {
    title = PAYMENT_WITHOUT_CHARGE
  }
  const facts = [
    chargeId,
    amountCents === undefined
      ? "monto sin confirmar"
      : money(amountCents, currency),
    returnedCents > 0 ? `devuelto ${money(returnedCents, currency)}` : "",
    limaTime(item.at),
    item.orderNumber ?? "",
  ]
  return [
    `${colorOf(item)} ${index + 1}. ${title}`,
    facts.filter(Boolean).join(" · "),
    `Qué hacer: ${action(item)}`,
  ].join("\n")
}

const REASONS: Record<ProblemCode, string> = {
  charges_unread: "no pude leer los cobros de Culqi",
  charges_partial: "solo pude leer parte de los cobros de Culqi",
  charges_limit: "hay más cobros de Culqi de los que leo",
  refunds_unread: "no pude leer las devoluciones de Culqi",
  refunds_partial: "solo pude leer parte de las devoluciones de Culqi",
  refunds_limit: "hay más devoluciones de Culqi de las que leo",
  charge_unreadable: "no pude entender",
  refund_unreadable: "no pude entender",
  charge_lookup_failed: "no pude consultar en Culqi",
  orders_unread: "no pude leer los pedidos de la tienda",
  orders_limit: "hay más pedidos cancelados de los que leo",
  payments_unread: "no pude leer los pagos de la tienda",
  payments_limit: "hay más pagos en la tienda de los que leo",
}

const COUNTED: Partial<Record<ProblemCode, [string, string]>> = {
  charge_unreadable: ["cobro", "cobros"],
  refund_unreadable: ["devolución", "devoluciones"],
  charge_lookup_failed: ["cobro", "cobros"],
}

// Ids come from an outside answer: print only what looks like one of Culqi's.
const CULQI_ID = /^(chr|ref)_[A-Za-z0-9_]{1,40}$/

function reasons(problems: Problem[]): string {
  const codes = [...new Set(problems.map((problem) => problem.code))]
  return codes
    .map((code) => {
      const noun = COUNTED[code]
      if (!noun) return REASONS[code]
      const same = problems.filter((problem) => problem.code === code)
      const ids = same
        .flatMap(({ id }) => (id && CULQI_ID.test(id) ? id : []))
        .slice(0, MAX_IDS)
      const list = ids.length ? ` (${ids.join(", ")})` : ""
      return `${REASONS[code]} ${same.length} ${noun[same.length === 1 ? 0 : 1]}${list}`
    })
    .join("; ")
}

const incomplete = (now: number, why: string, color: string) =>
  `${color} REPORTE INCOMPLETO (${limaTime(now)}): ${why}.\nNo des por bueno lo que no aparece aquí: revisa también el CulqiPanel.`

/** Without metadata, the lookup before a charge cannot find the earlier one. */
const metadataWarning = ({ noMetadata }: Report) =>
  noMetadata
    ? `Aviso: Culqi no devolvió los datos de la tienda (metadata) en ${charges(noMetadata)}; de eso depende la protección contra cobros dobles: repórtalo a Culqi.`
    : ""

function summary({ matched, unmarked, recent, problems }: Report): string {
  const verb = matched === 1 ? "coincide" : "coinciden"
  // A count of zero after a failed read would look like an answer.
  const count =
    matched || !problems.length
      ? `${charges(matched)} de las últimas 48 horas ${verb} con su pedido (devoluciones y cancelados: ${HISTORY_DAYS} días).`
      : ""
  return [
    count,
    unmarked
      ? `Sin datos de la tienda: ${unmarked} (no los reviso; búscalos en el CulqiPanel).`
      : "",
    recent ? `De hace menos de 30 minutos: ${recent} (van mañana).` : "",
  ]
    .filter(Boolean)
    .join(" ")
}

export function writeReport(report: Report, now: number): string {
  const { items, problems } = report
  const pending = `${items.length} ${items.length === 1 ? "cosa" : "cosas"} por revisar`
  const color = headerColor(report)
  const clear =
    report.noMetadata || report.unmarked
      ? "cobros confirmados, pero hay un aviso."
      : "todo en orden."
  const verdict = items.length ? `${pending}.` : clear
  const header = problems.length
    ? incomplete(now, reasons(problems), color)
    : `${color} Reporte de pagos ${limaTime(now)}: ${verdict}`
  if (!items.length) {
    return [header, metadataWarning(report), summary(report)]
      .filter(Boolean)
      .join("\n")
  }

  const left = items.length - MAX_LISTED
  return [
    problems.length ? `${header}\nEncontré ${pending}.` : header,
    ...items.slice(0, MAX_LISTED).map(describe),
    ...(left > 0
      ? [`Y ${left} más que no entran aquí: revisa el CulqiPanel.`]
      : []),
    metadataWarning(report),
    summary(report),
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** Sent when the report itself broke. */
export function writeFailure(now: number): string {
  return incomplete(now, "no pude armar el reporte", RED)
}
