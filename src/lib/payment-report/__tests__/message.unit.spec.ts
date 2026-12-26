import type { Report, ReportItem } from "../classify"
import { MAX_LISTED, writeFailure, writeReport } from "../message"

// 09:00 in Lima.
const NOW = Date.UTC(2026, 11, 25, 14, 0)

const report = (over: Partial<Report> = {}): Report => ({
  items: [],
  matched: 0,
  recent: 0,
  unmarked: 0,
  noMetadata: 0,
  problems: [],
  ...over,
})

const item = (over: Partial<ReportItem> = {}): ReportItem => ({
  kind: "orphan",
  chargeId: "chr_test_1",
  amountCents: 12990,
  currency: "PEN",
  // 23:30 of the 24th in Lima.
  at: Date.UTC(2026, 11, 25, 4, 30),
  returnedCents: 0,
  openRefund: false,
  ...over,
})

describe("writeReport", () => {
  it("is two lines with the matched count when nothing is wrong", () => {
    const text = writeReport(report({ matched: 3 }), NOW)
    expect(text.split("\n")).toHaveLength(2)
    expect(text).toContain("25/12 09:00")
    expect(text).toContain("todo en orden")
    expect(text).toContain("3 cobros")
    expect(text).toContain("48 horas")
    expect(text).toContain("30 días")
    expect(text).not.toContain("INCOMPLETO")
  })

  describe("colors", () => {
    const first = (over: Partial<Report>) =>
      writeReport(report(over), NOW).split(" ")[0]

    it("is green only when everything was read and nothing is wrong", () => {
      expect(first({ matched: 3 })).toBe("🟢")
      expect(first({ problems: [{ code: "charges_unread" }] })).toBe("🟠")
      expect(first({ noMetadata: 1 })).toBe("🟡")
      expect(first({ unmarked: 1 })).toBe("🟡")
      expect(writeFailure(NOW)).toMatch(/^🔴 /)
    })

    it.each([
      ["missing_charge", "🔴"],
      ["orphan", "🔴"],
      ["duplicate", "🔴"],
      ["canceled", "🔴"],
      ["refund_rejected", "🔴"],
      ["refund_unknown", "🟠"],
      ["unresolved", "🟠"],
      ["unchecked", "🟠"],
      ["refund_pending", "🟡"],
    ] as const)("marks a %s item with %s", (kind, color) => {
      const text = writeReport(report({ items: [item({ kind })] }), NOW)
      expect(text).toContain(`\n${color} 1. `)
      expect(text.startsWith(color)).toBe(true)
    })

    it("is yellow for a charge whose refund is already on its way", () => {
      const items = [item({ kind: "canceled", openRefund: true })]
      expect(first({ items })).toBe("🟡")
    })

    it("gives the header the color of the worst item, also when incomplete", () => {
      const items = [item({ kind: "refund_pending" }), item()]
      expect(first({ items })).toBe("🔴")
      expect(first({ items, problems: [{ code: "orders_unread" }] })).toBe("🔴")
    })
  })

  it("counts the unmarked and the recent charges", () => {
    const text = writeReport(
      report({ matched: 1, unmarked: 2, recent: 1 }),
      NOW,
    )
    expect(text).not.toContain("todo en orden")
    expect(text).toContain("1 cobro ")
    expect(text).toContain("Sin datos de la tienda: 2")
    expect(text).toContain("menos de 30 minutos: 1")
  })

  it("says what, which charge, how much, when in Lima and what to do", () => {
    const text = writeReport(
      report({ items: [item({ orderNumber: "MG-2026-000007" })] }),
      NOW,
    )
    expect(text).not.toContain("todo en orden")
    expect(text).toContain("chr_test_1")
    expect(text).toContain("S/ 129.90")
    expect(text).toContain("24/12 23:30")
    expect(text).toContain("MG-2026-000007")
    expect(text).toContain("Cobro sin pago en su pedido")
    expect(text).toContain("CulqiPanel")
  })

  it.each([
    ["orphan", "Cobro sin pedido"],
    ["duplicate", "Cobro doble"],
    ["canceled", "Pedido cancelado sin devolver todo"],
    ["refund_rejected", "Devolución rechazada"],
    ["refund_unknown", "Devolución en estado desconocido"],
    ["unresolved", "Cobro sin compra identificable"],
    ["refund_pending", "Devolución pendiente"],
    ["unchecked", "Cobro sin comprobar"],
  ] as const)("names a %s item and gives one action", (kind, title) => {
    const text = writeReport(report({ items: [item({ kind })] }), NOW)
    expect(text).toContain(title)
    expect(text.match(/Qué hacer: /g)).toHaveLength(1)
  })

  it("forbids a second refund while one is open", () => {
    const text = writeReport(
      report({ items: [item({ openRefund: true })] }),
      NOW,
    )
    expect(text).toContain("no pidas otra")
    expect(text).not.toContain("devuélvelo")
  })

  it("asks only for what is left to return", () => {
    const text = writeReport(
      report({ items: [item({ kind: "canceled", returnedCents: 1000 })] }),
      NOW,
    )
    expect(text).toContain("devuelto S/ 10.00")
    expect(text).toContain("S/ 119.90")
  })

  it("says so when an amount is unknown", () => {
    const text = writeReport(
      report({
        items: [
          item({
            kind: "canceled",
            amountCents: undefined,
            currency: undefined,
          }),
        ],
      }),
      NOW,
    )
    expect(text).toContain("monto sin confirmar")
  })

  it("caps the list and says how many were left out", () => {
    const items = Array.from({ length: MAX_LISTED + 7 }, (_, index) =>
      item({ chargeId: `chr_test_${index}` }),
    )
    const text = writeReport(report({ items }), NOW)
    expect(text).toContain(`${MAX_LISTED + 7} cosas por revisar`)
    expect(text.match(/Qué hacer: /g)).toHaveLength(MAX_LISTED)
    expect(text).toContain("7 más")
    expect(text.length).toBeLessThan(4096)
  })

  it("starts by saying it is incomplete and why, and still lists", () => {
    const text = writeReport(
      report({
        matched: 1,
        items: [item()],
        problems: [
          { code: "charges_partial" },
          { code: "charge_unreadable", id: "chr_test_9" },
          { code: "charge_unreadable", id: "chr_test_8" },
          { code: "orders_unread" },
        ],
      }),
      NOW,
    )
    const [first] = text.split("\n")
    expect(first).toMatch(/^(🟠|🔴) REPORTE INCOMPLETO/)
    expect(first).toContain("solo pude leer parte de los cobros de Culqi")
    expect(first).toContain(
      "no pude entender 2 cobros (chr_test_9, chr_test_8)",
    )
    expect(first).toContain("no pude leer los pedidos de la tienda")
    expect(text).toContain("chr_test_1")
    expect(text).not.toContain("todo en orden")
  })

  it.each([
    "charges_unread",
    "charges_partial",
    "charges_limit",
    "refunds_unread",
    "refunds_partial",
    "refunds_limit",
    "charge_unreadable",
    "refund_unreadable",
    "charge_lookup_failed",
    "orders_unread",
    "orders_limit",
  ] as const)("never says all is well after %s", (code) => {
    const text = writeReport(report({ problems: [{ code }] }), NOW)
    expect(text).toMatch(/^(🟠|🔴) REPORTE INCOMPLETO[^\n]*: \S/)
    expect(text).not.toContain("todo en orden")
    expect(text).not.toContain("undefined")
  })

  it("shows no zero count when it could not read everything", () => {
    const text = writeReport(
      report({ problems: [{ code: "charges_unread" }] }),
      NOW,
    )
    expect(text).not.toMatch(/\b0 cobros/)
    const some = writeReport(
      report({ matched: 2, problems: [{ code: "charges_partial" }] }),
      NOW,
    )
    expect(some).toContain("2 cobros")
  })

  it("says a paid order has no charge and what to do", () => {
    const text = writeReport(
      report({
        items: [
          item({ kind: "missing_charge", orderNumber: "MG-2026-000007" }),
        ],
      }),
      NOW,
    )
    expect(text).toContain("Pedido pagado sin cobro en Culqi")
    expect(text).toContain("chr_test_1 · S/ 129.90")
    expect(text).toContain("MG-2026-000007")
    expect(text).toContain(
      "Qué hacer: revisa la llave y el CulqiPanel antes de enviar el pedido.",
    )
    expect(text).not.toContain("todo en orden")
  })

  it("does not speak of an order when the payment has none", () => {
    const text = writeReport(
      report({ items: [item({ kind: "missing_charge" })] }),
      NOW,
    )
    const [, listed] = text.split("\n\n")
    expect(listed).toContain("Pago sin cobro en Culqi")
    expect(listed).not.toContain("pedido")
  })

  it("warns in one line that Culqi returns no metadata", () => {
    const text = writeReport(report({ matched: 2, noMetadata: 2 }), NOW)
    expect(text).not.toContain("todo en orden")
    expect(
      text.split("\n").filter((line) => line.includes("metadata")),
    ).toEqual([
      "Aviso: Culqi no devolvió los datos de la tienda (metadata) en 2 cobros; de eso depende la protección contra cobros dobles: repórtalo a Culqi.",
    ])
    expect(text).toContain("2 cobros de las últimas 48 horas")
  })

  it.each([
    ["payments_unread", "no pude leer los pagos de la tienda"],
    ["payments_limit", "hay más pagos en la tienda de los que leo"],
  ] as const)("explains %s", (code, reason) => {
    const text = writeReport(report({ problems: [{ code }] }), NOW)
    expect(text.split("\n")[0]).toContain(reason)
    expect(text).not.toContain("todo en orden")
  })

  it("never prints an id that is not a Culqi id", () => {
    const text = writeReport(
      report({
        problems: [{ code: "charge_unreadable", id: "ana@example.com" }],
      }),
      NOW,
    )
    expect(text).toContain("no pude entender 1 cobro")
    expect(text).not.toContain("@")
  })

  it("has a message for a report that could not be built", () => {
    const text = writeFailure(NOW)
    expect(text).toMatch(/^(🟠|🔴) REPORTE INCOMPLETO \(25\/12 09:00\)/)
    expect(text).toContain("CulqiPanel")
  })
})
