import { parseComplaintBody, submissionHash, toSheet } from "../file-complaint"

const body = () => ({
  submission_id: "8c1f0f5e-6a1e-4a53-9a39-2f4e7f0f9a11",
  response_channel: "email",
  declaration_accepted: true,
  consumer: {
    first_name: "Ana",
    last_name: "Quispe",
    document_type: "dni",
    document_number: "12345678",
    email: "ana@example.com",
    phone: "987654321",
    address_line: "Av. Arequipa 100",
    distrito_code: "150122",
    guardian: null,
  },
  goods: {
    type: "producto",
    order_number: "MG-2026-000001",
    description: "Audífonos",
    claimed_amount: 129.9,
  },
  claim: { kind: "reclamo", detail: "No encienden", request: "Cambio" },
})

const place = {
  departamento: { code: "15", name: "Lima", iso_3166_2: "pe-lim" },
  provincia: { code: "1501", name: "Lima" },
  distrito: { code: "150122", name: "Miraflores" },
}

const refusal = (input: unknown): { type: string; message: string } => {
  try {
    parseComplaintBody(input)
  } catch (error) {
    return error as { type: string; message: string }
  }
  throw new Error("The body was accepted")
}

describe("complaint body", () => {
  it("normalizes before hashing: the same form gives the same hash", () => {
    const sloppy = {
      ...body(),
      submission_id: body().submission_id.toUpperCase(),
      consumer: {
        guardian: undefined,
        distrito_code: " 150122 ",
        address_line: "  Av. Arequipa 100 ",
        phone: "987654321",
        email: "  ANA@Example.com ",
        document_number: "12345678",
        document_type: "dni",
        last_name: "Quispe ",
        first_name: " Ana",
      },
    }
    const first = parseComplaintBody(body())
    const second = parseComplaintBody(sloppy)

    expect(second).toEqual(first)
    expect(submissionHash(second)).toEqual(submissionHash(first))
    expect(submissionHash(first)).toMatch(/^[0-9a-f]{64}$/)
  })

  it("leaves the submission id out of the hash and every field in", () => {
    const hash = submissionHash(parseComplaintBody(body()))
    expect(
      submissionHash(
        parseComplaintBody({
          ...body(),
          submission_id: "11111111-1111-4111-8111-111111111111",
        }),
      ),
    ).toEqual(hash)
    expect(
      submissionHash(
        parseComplaintBody({
          ...body(),
          claim: { ...body().claim, detail: "Otra cosa" },
        }),
      ),
    ).not.toEqual(hash)
  })

  it("reads omitted, null and blank optional fields as null", () => {
    const base = body()
    const omitted = parseComplaintBody({
      ...base,
      consumer: { ...base.consumer, phone: undefined, guardian: undefined },
      goods: { type: "servicio" },
      claim: { kind: "queja", detail: "Mala atención" },
    })
    const blank = parseComplaintBody({
      ...base,
      consumer: { ...base.consumer, phone: "  " },
      goods: {
        type: "servicio",
        order_number: "",
        description: " ",
        claimed_amount: null,
      },
      claim: { kind: "queja", detail: "Mala atención", request: "" },
    })

    expect(blank).toEqual(omitted)
    expect(omitted.consumer.phone).toBeNull()
    expect(omitted.consumer.guardian).toBeNull()
    expect(omitted.goods).toEqual({
      type: "servicio",
      order_number: null,
      description: null,
      claimed_amount: null,
    })
    expect(omitted.claim.request).toBeNull()
  })

  it("uppercases a foreign card number and reads a guardian", () => {
    const base = body()
    const parsed = parseComplaintBody({
      ...base,
      consumer: {
        ...base.consumer,
        document_type: "ce",
        document_number: "ab1234567",
        guardian: { full_name: " Rosa Quispe ", email: "ROSA@example.com" },
      },
    })
    expect(parsed.consumer.document_number).toBe("AB1234567")
    expect(parsed.consumer.guardian).toEqual({
      full_name: "Rosa Quispe",
      address: null,
      phone: null,
      email: "rosa@example.com",
    })
  })

  it.each([
    ["an unknown key", { ...body(), provider: "x" }],
    [
      "an unknown consumer key",
      { ...body(), consumer: { ...body().consumer, secreto: "x" } },
    ],
    [
      "an unknown guardian key",
      {
        ...body(),
        consumer: {
          ...body().consumer,
          guardian: { full_name: "Rosa", secreto: "x" },
        },
      },
    ],
    [
      "an unknown goods key",
      { ...body(), goods: { ...body().goods, currency_code: "usd" } },
    ],
    [
      "an unknown claim key",
      { ...body(), claim: { ...body().claim, secreto: "x" } },
    ],
    ["a refused declaration", { ...body(), declaration_accepted: false }],
    [
      "a bad email",
      { ...body(), consumer: { ...body().consumer, email: "secreto@" } },
    ],
    [
      "a blank name",
      { ...body(), consumer: { ...body().consumer, first_name: " " } },
    ],
    ["a bad submission id", { ...body(), submission_id: "secreto" }],
    ["no body", undefined],
  ])("refuses %s without echoing it", (_case, input) => {
    const error = refusal(input)
    expect(error.type).toBe("invalid_data")
    expect(error.message).toBe("Invalid complaint fields")
  })

  it("maps the body and the resolved names to the sheet", () => {
    expect(toSheet(parseComplaintBody(body()), place)).toEqual({
      kind: "reclamo",
      response_channel: "email",
      declaration_accepted: true,
      consumer_first_name: "Ana",
      consumer_last_name: "Quispe",
      consumer_document_type: "dni",
      consumer_document_number: "12345678",
      consumer_email: "ana@example.com",
      consumer_phone: "987654321",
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
      goods_order_number: "MG-2026-000001",
      goods_description: "Audífonos",
      claimed_amount: 129.9,
      claim_detail: "No encienden",
      claim_request: "Cambio",
    })
  })
})
