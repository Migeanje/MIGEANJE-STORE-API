import { classifyChargeAnswer } from "../answers"
import { declineReason } from "../declines"

const approved = {
  object: "charge",
  id: "chr_test_0000000000000001",
  creation_date: 1669244278226,
  amount: 10000,
  amount_refunded: 0,
  currency_code: "PEN",
  capture: true,
  paid: false,
  outcome: { type: "venta_exitosa" },
  metadata: { medusa_session_id: "ps_1" },
}

const answer = (status: number, body: unknown) =>
  classifyChargeAnswer({ kind: "response", status, body })

describe("classifyChargeAnswer", () => {
  it.each([200, 201])("approves by body under HTTP %i", (status) => {
    expect(answer(status, approved)).toMatchObject({
      kind: "approved",
      charge: { id: approved.id, amount: 10000, currency: "PEN" },
    })
  })

  it.each([200, 201])("reads REVIEW under HTTP %i", (status) => {
    expect(answer(status, { action_code: "REVIEW" })).toEqual({
      kind: "review",
    })
  })

  it.each([["decline_code"], ["declined_code"]])(
    "reads a card decline with %s",
    (field) => {
      const body = {
        object: "error",
        type: "card_error",
        charge_id: "chr_test_0000000000000002",
        [field]: "insufficient_funds",
      }
      expect(answer(402, body)).toEqual({
        kind: "declined",
        declineCode: "insufficient_funds",
        chargeId: "chr_test_0000000000000002",
      })
    },
  )

  it.each([
    [400, "invalid_request_error"],
    [401, "authentication_error"],
    [422, "parameter_error"],
    [429, "limit_api_error"],
    [404, "resource_error"],
  ])("rejects a %i %s", (status, type) => {
    expect(answer(status, { object: "error", type })).toEqual({
      kind: "rejected",
      status,
      errorType: type,
    })
  })

  it.each([
    ["a 5xx error object", 500, { object: "error", type: "api_error" }],
    ["a 5xx card error", 503, { object: "error", type: "card_error" }],
    ["a 5xx charge", 500, approved],
    ["a 4xx without an error object", 422, { message: "nope" }],
    ["a 4xx charge", 402, approved],
    ["a 2xx card error", 200, { object: "error", type: "card_error" }],
    ["a REVIEW on a 4xx", 400, { action_code: "REVIEW" }],
    ["an empty 2xx", 201, {}],
    ["a null 2xx", 200, null],
    ["an uncaptured charge", 201, { ...approved, capture: false }],
    ["a charge without capture", 201, { ...approved, capture: undefined }],
    ["another outcome", 201, { ...approved, outcome: { type: "other" } }],
    ["paid but no outcome", 201, { ...approved, paid: true, outcome: null }],
    ["a foreign id", 201, { ...approved, id: "ord_test_1" }],
    ["another object", 201, { ...approved, object: "order" }],
  ])("is ambiguous on %s", (_name, status, body) => {
    expect(answer(status, body).kind).toBe("ambiguous")
  })

  it.each(["timeout", "network", "unparseable"] as const)(
    "is ambiguous on %s",
    (reason) => {
      expect(classifyChargeAnswer({ kind: "no_answer", reason })).toEqual({
        kind: "ambiguous",
        reason,
      })
    },
  )
})

describe("declineReason", () => {
  it.each([
    ["insufficient_funds", "declined"],
    ["stolen_card", "declined"],
    ["lost_card", "declined"],
    ["fraudulent", "declined"],
    ["contact_issuer", "declined"],
    ["issuer_decline_operation", "declined"],
    ["too_many_attempts_cvv", "declined"],
    ["soft_block", "declined"],
    ["culqi_card", "declined"],
    ["expired_card", "check_card"],
    ["invalid_cvv", "check_card"],
    ["incorrect_cvv", "check_card"],
    ["invalid_card", "check_card"],
    ["issuer_not_available", "try_again"],
    ["processing_error", "try_again"],
    ["something_new", "declined"],
    ["constructor", "declined"],
    [undefined, "declined"],
  ])("maps %p to %s", (code, reason) => {
    expect(declineReason(code)).toBe(reason)
  })
})
