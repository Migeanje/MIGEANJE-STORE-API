import { complaintAnswerEmail } from "../complaint-answer-email"

const email = complaintAnswerEmail({
  number: "000000012-2026",
  kind: "reclamo",
  filed_at: new Date("2026-11-05T03:00:00.000Z"),
  provider_trade_name: "Migeanje Store",
  provider_legal_name: "Migeanje <SAC>",
  provider_ruc: "20123456786",
  provider_address: null,
  body: "Cambiaremos el <b>producto</b>.\nEscríbenos.",
})

describe("complaint answer email", () => {
  it("has the subject of ADR 0006", () => {
    expect(email.subject).toBe(
      "Respuesta a tu Hoja de Reclamación 000000012-2026",
    )
  })

  it("carries the answer, number, Lima filing date, kind and provider", () => {
    for (const part of [
      "000000012-2026",
      "04/11/2026",
      "Reclamo",
      "Migeanje Store",
      "Migeanje <SAC>",
      "20123456786",
      "Por definir",
      "Cambiaremos el <b>producto</b>.\nEscríbenos.",
    ]) {
      expect(email.text).toContain(part)
    }
  })

  it("escapes every value in the HTML", () => {
    expect(email.html).toContain("Cambiaremos el &lt;b&gt;producto&lt;/b&gt;.")
    expect(email.html).toContain("Migeanje &lt;SAC&gt;")
    expect(email.html).not.toContain("<b>")
    expect(email.html).not.toContain("<SAC>")
  })
})
