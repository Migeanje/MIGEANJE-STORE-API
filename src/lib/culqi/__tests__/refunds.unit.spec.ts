import {
  type CulqiSimulator,
  startCulqiServer,
} from "../../../../integration-tests/support/culqi-server"
import { createCulqiClient } from "../client"
import { classifyRefundAnswer, findRefunds, readRefund } from "../refunds"

let culqi: CulqiSimulator

beforeEach(async () => {
  culqi = await startCulqiServer()
})
afterEach(() => culqi.close())

const client = () =>
  createCulqiClient({ baseUrl: culqi.baseUrl, secretKey: culqi.secretKey })

const body = {
  object: "refund",
  id: "ref_test_1",
  charge_id: "chr_test_1",
  amount: 2000,
  status: "Completa",
}

describe("readRefund", () => {
  it.each([
    ["Completa", "completa"],
    ["completa", "completa"],
    ["completado", "completa"],
    ["Pendiente", "pendiente"],
    ["RECHAZADO", "rechazado"],
    ["devuelta", "unknown"],
    [undefined, "unknown"],
  ])("reads status %p as %s", (status, expected) => {
    expect(readRefund({ ...body, status })?.status).toBe(expected)
  })

  it.each([
    { object: "charge" },
    { id: "x" },
    { charge_id: undefined },
    { amount: "12.5" },
  ])("is unreadable with %p", (over) => {
    expect(readRefund({ ...body, ...over })).toBeUndefined()
  })
})

describe("classifyRefundAnswer", () => {
  it("separates a refund, a refusal and an unknown outcome", () => {
    const answer = (status: number, content: unknown) =>
      classifyRefundAnswer({ kind: "response", status, body: content }).kind
    expect(answer(201, body)).toBe("refund")
    expect(answer(422, { object: "error", type: "parameter_error" })).toBe(
      "rejected",
    )
    expect(answer(500, { object: "error", type: "api_error" })).toBe(
      "ambiguous",
    )
    expect(answer(201, {})).toBe("ambiguous")
    expect(answer(404, "nope")).toBe("ambiguous")
    expect(
      classifyRefundAnswer({ kind: "no_answer", reason: "timeout" }).kind,
    ).toBe("ambiguous")
  })
})

describe("findRefunds", () => {
  const now = Date.now()
  const seed = (count: number, chargeId: string, at = now) => {
    for (let i = 0; i < count; i++) {
      culqi.addRefund({ charge_id: chargeId, amount: 1, at })
    }
  }
  const find = (sinceMs?: number) =>
    findRefunds(client(), { chargeId: "chr_test_1", sinceMs })

  it("returns this charge's refunds from every page", async () => {
    seed(1, "chr_test_1", now - 1000)
    seed(60, "chr_test_other")
    expect(await find()).toMatchObject({
      kind: "found",
      refunds: [{ chargeId: "chr_test_1", amount: 1, status: "completa" }],
    })
    expect(culqi.requests).toHaveLength(2)
  })

  it.each(["seconds", "milliseconds"] as const)(
    "stops at refunds older than the charge, in %s",
    async (unit) => {
      culqi.dates = unit
      seed(60, "chr_test_other", now - 3_600_000)
      seed(1, "chr_test_1")
      expect(await find(now - 60_000)).toMatchObject({ refunds: [{}] })
      expect(culqi.requests).toHaveLength(1)
    },
  )

  it("fails instead of stopping short at the page limit", async () => {
    seed(251, "chr_test_other")
    expect(await find()).toEqual({ kind: "failed", reason: "page_limit" })
  })

  it("fails when the list cannot be read", async () => {
    culqi.script("listRefunds", { status: 500 })
    expect(await find()).toEqual({ kind: "failed", reason: "list_unavailable" })
  })

  it("fails on a refund it cannot read", async () => {
    seed(1, "chr_test_1")
    delete culqi.refunds[0].body.charge_id
    expect(await find()).toEqual({
      kind: "failed",
      reason: "unreadable_refund",
    })
  })
})
