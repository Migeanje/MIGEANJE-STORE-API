import type { ComplaintAlert } from "../../../modules/complaints/service"
import {
  MAX_LISTED,
  writeAnswerNotRecorded,
  writeAnswerNotSent,
  writeDeadlineAlert,
  writeFiledAlert,
} from "../message"

const alert = (over: Partial<ComplaintAlert>): ComplaintAlert => ({
  number: "000000001-2026",
  kind: "reclamo",
  response_due_date: "2026-11-25",
  business_days_left: 5,
  ...over,
})

describe("new sheet alert", () => {
  it("names the kind, number, due date and business days", () => {
    expect(
      writeFiledAlert(
        alert({ number: "000000012-2026", business_days_left: 15 }),
      ),
    ).toBe("Reclamo 000000012-2026: vence el 2026-11-25 (15 días hábiles).")
  })

  it("words a queja alike, with the singular day", () => {
    expect(
      writeFiledAlert(alert({ kind: "queja", business_days_left: 1 })),
    ).toBe("Queja 000000001-2026: vence el 2026-11-25 (1 día hábil).")
  })
})

describe("daily deadline alert", () => {
  it("is one message, most urgent first, with a circle per urgency", () => {
    const text = writeDeadlineAlert([
      alert({ number: "000000005-2026", business_days_left: 5 }),
      alert({ number: "000000004-2026", business_days_left: 2 }),
      alert({ number: "000000003-2026", business_days_left: 0 }),
      alert({
        number: "000000002-2026",
        kind: "queja",
        business_days_left: -1,
      }),
      alert({ number: "000000001-2026", business_days_left: -3 }),
    ])

    expect(text.split("\n")).toEqual([
      "🔴 Libro de Reclamaciones: 5 hojas por responder.",
      "🔴 Reclamo 000000001-2026: vencido hace 3 días hábiles (venció el 2026-11-25).",
      "🔴 Queja 000000002-2026: vencido hace 1 día hábil (venció el 2026-11-25).",
      "🔴 Reclamo 000000003-2026: vence hoy (2026-11-25).",
      "🟠 Reclamo 000000004-2026: quedan 2 días hábiles (vence el 2026-11-25).",
      "🟡 Reclamo 000000005-2026: quedan 5 días hábiles (vence el 2026-11-25).",
    ])
  })

  it("takes the color of the most urgent line and the singular", () => {
    expect(writeDeadlineAlert([alert({})]).split("\n")[0]).toBe(
      "🟡 Libro de Reclamaciones: 1 hoja por responder.",
    )
  })

  it("fits Telegram and says how many are left out", () => {
    const many = Array.from({ length: MAX_LISTED + 7 }, (_, i) =>
      alert({
        number: `${String(i + 1).padStart(9, "0")}-2026`,
        business_days_left: -100,
      }),
    )

    const text = writeDeadlineAlert(many)

    expect(text.length).toBeLessThan(4096)
    expect(text.split("\n")).toHaveLength(MAX_LISTED + 2)
    expect(text).toContain("Y 7 más que no entran aquí")
  })
})

describe("answer delivery alerts", () => {
  it("names only the number", () => {
    expect(writeAnswerNotSent("000000012-2026")).toBe(
      "No se pudo enviar por correo la respuesta de la Hoja de Reclamación 000000012-2026. Quedó guardada: reintenta el envío desde el panel.",
    )
    expect(writeAnswerNotRecorded("000000012-2026")).toBe(
      "La respuesta de la Hoja de Reclamación 000000012-2026 se envió, pero no quedó registrada. Reintenta el envío desde el panel: se registrará sin enviar otro correo.",
    )
  })
})
