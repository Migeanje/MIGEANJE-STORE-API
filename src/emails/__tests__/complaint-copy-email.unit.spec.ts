import type { ComplaintRow } from "../../modules/complaints/service"
import { complaintCopyEmail } from "../complaint-copy-email"
import { complaintSheetView } from "../complaint-sheet"

const sheet = {
  id: "cmpl_1",
  number: "000000012-2026",
  submission_id: "secret-submission",
  submission_hash: "secret-hash",
  access_token: "secret-token",
  kind: "reclamo",
  response_channel: "email",
  declaration_accepted: true,
  filed_at: new Date("2026-11-04T15:20:00.000Z"),
  response_due_date: "2026-11-25",
  currency_code: "pen",
  claimed_amount: 129.9,
  copy_sent_at: null,
  copy_attempts: 0,
  consumer_first_name: "Ana",
  consumer_last_name: "Quispe Huamán",
  consumer_document_type: "dni",
  consumer_document_number: "12345678",
  consumer_email: "ana@example.com",
  consumer_phone: "987654321",
  consumer_address_line: "Av. Arequipa 100",
  consumer_distrito_code: "150122",
  consumer_departamento_name: "Lima",
  consumer_provincia_name: "Provincia de Lima",
  consumer_distrito_name: "Miraflores",
  guardian_full_name: "Rosa Huamán",
  guardian_address: "Jr. Cusco 20",
  guardian_phone: "912345678",
  guardian_email: "rosa@example.com",
  goods_type: "producto",
  goods_order_number: "MG-2026-000001",
  goods_description: "Audífonos inalámbricos",
  claim_detail: "No encienden",
  claim_request: "Cambio del producto",
  provider_trade_name: "Migeanje Store",
  provider_legal_name: "Migeanje E.I.R.L.",
  provider_ruc: "20123456786",
  provider_address: "Av. Larco 1",
} as unknown as ComplaintRow

const EVERY_VALUE = [
  "000000012-2026",
  "04/11/2026 10:20 (hora de Lima)",
  "Migeanje Store",
  "Migeanje E.I.R.L.",
  "20123456786",
  "Av. Larco 1",
  "Ana",
  "Quispe Huamán",
  "DNI",
  "12345678",
  "ana@example.com",
  "987654321",
  "Av. Arequipa 100",
  "Miraflores",
  "Provincia de Lima",
  "Rosa Huamán",
  "Jr. Cusco 20",
  "912345678",
  "rosa@example.com",
  "Producto",
  "MG-2026-000001",
  "Audífonos inalámbricos",
  "S/ 129.90",
  "Reclamo",
  "No encienden",
  "Cambio del producto",
  "Correo electrónico",
  "25/11/2026",
  "15 días hábiles, improrrogables",
  "Declaración",
]

describe("complaint copy email", () => {
  it("has the subject of the copy", () => {
    expect(complaintCopyEmail(sheet).subject).toBe(
      "Copia de tu Hoja de Reclamación 000000012-2026",
    )
  })

  it("prints every field in the html and in the text", () => {
    const { html, text } = complaintCopyEmail(sheet)
    for (const value of EVERY_VALUE) {
      expect(html).toContain(value)
      expect(text).toContain(value)
    }
    for (const body of [html, text]) {
      expect(body).not.toContain("secret-")
      expect(body).not.toContain("cmpl_1")
    }
  })

  it("escapes what the consumer typed", () => {
    const { html, text } = complaintCopyEmail({
      ...sheet,
      claim_detail: `<script>alert("x")</script> & 'y'`,
      consumer_first_name: "<b>Ana</b>",
    })
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<b>")
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;")
    expect(text).toContain("<script>")
  })

  it("leaves the guardian out when there is none and marks empty fields", () => {
    const { html, text } = complaintCopyEmail({
      ...sheet,
      kind: "queja",
      response_channel: "carta",
      guardian_full_name: null,
      guardian_address: null,
      guardian_phone: null,
      guardian_email: null,
      consumer_phone: null,
      goods_type: "servicio",
      goods_order_number: null,
      goods_description: null,
      claimed_amount: null,
      currency_code: null,
      claim_request: null,
      provider_legal_name: null,
      provider_ruc: null,
      provider_address: null,
    })
    for (const body of [html, text]) {
      expect(body).not.toContain("apoderado")
      expect(body).toContain("Por definir")
      expect(body).toContain("No indicado")
      expect(body).toContain("Queja")
      expect(body).toContain("Servicio")
      expect(body).toContain("Carta")
      expect(body).not.toContain("null")
      expect(body).not.toContain("S/")
    }
    expect(text.match(/Por definir/g)).toHaveLength(3)
  })

  it("views the sheet without ids, submission or token", () => {
    const view = complaintSheetView(sheet)
    expect(JSON.stringify(view)).not.toContain("secret-")
    expect(JSON.stringify(view)).not.toContain("cmpl_1")
    expect(view.filed_at).toBe("2026-11-04T15:20:00.000Z")
    expect(view.consumer.guardian).toMatchObject({ full_name: "Rosa Huamán" })
    expect(
      complaintSheetView({ ...sheet, guardian_full_name: null }).consumer
        .guardian,
    ).toBeNull()
  })
})
