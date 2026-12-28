import { toComplaintDetail, toComplaintListItem } from "../complaint-admin-view"

const row = {
  id: "cmpl_1",
  number: "000000012-2026",
  year: 2026,
  sequence: 12,
  submission_id: "0b6f3f0e-0000-4000-8000-000000000000",
  submission_hash: "a".repeat(64),
  access_token: "secret-token",
  filed_at: new Date("2026-11-04T15:00:00.000Z"),
  response_due_date: "2026-11-25",
  response_channel: "email",
  declaration_accepted: true,
  kind: "reclamo",
  consumer_first_name: "Ana",
  consumer_last_name: "Quispe",
  consumer_document_type: "dni",
  consumer_document_number: "12345678",
  consumer_email: "ana@example.com",
  consumer_phone: null,
  consumer_address_line: "Av. Arequipa 100",
  consumer_distrito_code: "150122",
  consumer_departamento_name: "Lima",
  consumer_provincia_name: "Lima",
  consumer_distrito_name: "Miraflores",
  guardian_full_name: null,
  guardian_address: null,
  guardian_phone: null,
  guardian_email: null,
  goods_type: "producto",
  goods_order_number: null,
  goods_description: "Audífonos",
  claimed_amount: 129.9,
  currency_code: "pen",
  claim_detail: "No encienden",
  claim_request: "Cambio",
  copy_sent_at: null,
  copy_attempts: 1,
  answered_at: null,
  provider_trade_name: "Migeanje Store",
  provider_legal_name: "Migeanje SAC",
  provider_ruc: "20123456786",
  provider_address: "Av. Larco 1",
  answers: [
    {
      id: "cmplans_1",
      complaint_id: "cmpl_1",
      body: "Cambiaremos el producto",
      channel: "email",
      communicated_at: null,
      delivery_attempts: 1,
      notification_id: "noti_1",
      recorded_by: "user_1",
      created_at: new Date("2026-11-05T15:00:00.000Z"),
    },
  ],
} as const

const listItem = {
  id: "cmpl_1",
  number: "000000012-2026",
  kind: "reclamo",
  filed_at: row.filed_at,
  response_due_date: "2026-11-25",
  business_days_left: 15,
  consumer_name: "Ana Quispe",
  response_channel: "email",
  state: "filed",
  conditions: ["copy_pending", "answer_delivery_pending"],
  copy_sent_at: null,
  answered_at: null,
}

describe("admin view of a sheet", () => {
  it("lists only the summary fields", () => {
    expect(toComplaintListItem(row as never, "2026-11-04")).toStrictEqual(
      listItem,
    )
  })

  it("has no business days once answered", () => {
    const answered = {
      ...row,
      answered_at: new Date("2026-11-30T15:00:00.000Z"),
      copy_sent_at: new Date("2026-11-04T15:00:00.000Z"),
      answers: [],
    }

    expect(toComplaintListItem(answered as never, "2026-12-01")).toMatchObject({
      business_days_left: null,
      state: "answered",
      conditions: ["answered_late"],
    })
  })

  it("nests the sheet in the detail and leaks nothing internal", () => {
    const detail = toComplaintDetail(row as never, "2026-11-04")

    expect(detail).toStrictEqual({
      ...listItem,
      provider: {
        trade_name: "Migeanje Store",
        legal_name: "Migeanje SAC",
        ruc: "20123456786",
        address: "Av. Larco 1",
      },
      consumer: {
        first_name: "Ana",
        last_name: "Quispe",
        document_type: "dni",
        document_number: "12345678",
        email: "ana@example.com",
        phone: null,
        address_line: "Av. Arequipa 100",
        distrito_code: "150122",
        departamento_name: "Lima",
        provincia_name: "Lima",
        distrito_name: "Miraflores",
        guardian: null,
      },
      goods: {
        type: "producto",
        order_number: null,
        description: "Audífonos",
        claimed_amount: 129.9,
        currency_code: "pen",
      },
      claim: { kind: "reclamo", detail: "No encienden", request: "Cambio" },
      copy_attempts: 1,
      answers: [
        {
          id: "cmplans_1",
          body: "Cambiaremos el producto",
          channel: "email",
          communicated_at: null,
          delivery_attempts: 1,
          recorded_by: "user_1",
          created_at: row.answers[0].created_at,
        },
      ],
    })
    expect(JSON.stringify(detail)).not.toMatch(
      /secret-token|submission|aaaa|noti_1/,
    )
  })

  it("nests the guardian of a minor", () => {
    const minor = { ...row, guardian_full_name: "Rosa Quispe" }

    expect(
      toComplaintDetail(minor as never, "2026-11-04").consumer.guardian,
    ).toStrictEqual({
      full_name: "Rosa Quispe",
      address: null,
      phone: null,
      email: null,
    })
  })
})
