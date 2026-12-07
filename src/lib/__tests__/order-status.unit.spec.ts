import { type OrderStatusInput, projectOrderStatus } from "../order-status"

const T = (day: number, hour = 12): string =>
  new Date(Date.UTC(2026, 10, day, hour)).toISOString()

const CREATED = T(1)

const baseInput = (
  overrides: Partial<OrderStatusInput> = {},
): OrderStatusInput => ({
  order: {
    status: "pending",
    canceled_at: null,
    created_at: CREATED,
    is_draft_order: false,
  },
  paymentStatus: "captured",
  fulfillmentStatus: "not_fulfilled",
  currencyCode: "pen",
  fulfillments: [],
  refunds: [],
  procurementItems: [],
  ...overrides,
})

const project = (overrides: Partial<OrderStatusInput> = {}) => {
  const result = projectOrderStatus(baseInput(overrides))
  if (!result) {
    throw new Error("expected a projection")
  }
  return result
}

const fulfillment = (
  overrides: Partial<OrderStatusInput["fulfillments"][number]> = {},
): OrderStatusInput["fulfillments"][number] => ({
  created_at: T(3),
  shipped_at: null,
  delivered_at: null,
  canceled_at: null,
  ...overrides,
})

const item = (
  status: OrderStatusInput["procurementItems"][number]["status"],
  received_at: string | null = null,
): OrderStatusInput["procurementItems"][number] => ({ status, received_at })

describe("projectOrderStatus: precedence (ADR 0003, decision 2)", () => {
  it("row 1: a canceled order is cancelado", () => {
    const result = project({
      order: {
        status: "canceled",
        canceled_at: T(2),
        created_at: CREATED,
        is_draft_order: false,
      },
    })
    expect(result.status).toBe("cancelado")
  })

  it("row 1 beats row 2: canceled and fully refunded is cancelado (decision 3)", () => {
    const result = project({
      order: {
        status: "canceled",
        canceled_at: T(2),
        created_at: CREATED,
        is_draft_order: false,
      },
      paymentStatus: "refunded",
      refunds: [{ amount: 248.9, created_at: T(2), status: "succeeded" }],
    })
    expect(result.status).toBe("cancelado")
    expect(result.refunds).toEqual([
      { amount: 248.9, currency_code: "pen", at: T(2) },
    ])
  })

  it("row 2: a fully refunded order that is not canceled is reembolsado", () => {
    const result = project({
      paymentStatus: "refunded",
      refunds: [{ amount: 248.9, created_at: T(5), status: "succeeded" }],
    })
    expect(result.status).toBe("reembolsado")
  })

  it("row 2 beats row 3: delivered and fully refunded is reembolsado", () => {
    const result = project({
      paymentStatus: "refunded",
      fulfillmentStatus: "delivered",
      fulfillments: [fulfillment({ shipped_at: T(4), delivered_at: T(6) })],
      refunds: [{ amount: 100, created_at: T(8), status: "succeeded" }],
    })
    expect(result.status).toBe("reembolsado")
  })

  it("row 3: fulfillment_status delivered is entregado", () => {
    const result = project({
      fulfillmentStatus: "delivered",
      fulfillments: [fulfillment({ shipped_at: T(4), delivered_at: T(6) })],
    })
    expect(result.status).toBe("entregado")
  })

  it("row 3 beats row 4: delivered wins over a shipped fulfillment", () => {
    const result = project({
      fulfillmentStatus: "delivered",
      fulfillments: [
        fulfillment({ shipped_at: T(4), delivered_at: T(6) }),
        fulfillment({ created_at: T(3, 13), shipped_at: T(5) }),
      ],
    })
    expect(result.status).toBe("entregado")
  })

  it("row 4: a shipped fulfillment that is not canceled is en_camino", () => {
    const result = project({
      fulfillmentStatus: "shipped",
      fulfillments: [fulfillment({ shipped_at: T(4) })],
    })
    expect(result.status).toBe("en_camino")
  })

  it("row 4 beats rows 5 and 6: shipped wins over open procurement", () => {
    const result = project({
      fulfillments: [fulfillment({ shipped_at: T(4) })],
      procurementItems: [item("in_transit")],
    })
    expect(result.status).toBe("en_camino")
  })

  it("row 5: a fulfillment and every procurement item received is preparando", () => {
    const result = project({
      fulfillments: [fulfillment()],
      procurementItems: [item("received", T(2))],
    })
    expect(result.status).toBe("preparando")
  })

  it("row 5: a fulfillment with no procurement items is preparando", () => {
    const result = project({ fulfillments: [fulfillment()] })
    expect(result.status).toBe("preparando")
  })

  it("row 6: a procurement item not received yet is en_importacion", () => {
    const result = project({ procurementItems: [item("purchased")] })
    expect(result.status).toBe("en_importacion")
  })

  it("row 7: no fulfillment and no procurement items is pagado", () => {
    expect(project().status).toBe("pagado")
  })
})

describe("projectOrderStatus: ADR 0003 consequences (edge cases)", () => {
  it("a partial refund changes nothing and appears as a detail line", () => {
    const result = project({
      paymentStatus: "partially_refunded",
      refunds: [{ amount: 50, created_at: T(3), status: "succeeded" }],
    })
    expect(result.status).toBe("pagado")
    expect(result.refunds).toEqual([
      { amount: 50, currency_code: "pen", at: T(3) },
    ])
    expect(result.timeline.map((step) => step.status)).toEqual([
      "pagado",
      "preparando",
      "en_camino",
      "entregado",
    ])
  })

  it("a full refund before shipment without cancellation is reembolsado", () => {
    const result = project({
      paymentStatus: "refunded",
      fulfillments: [fulfillment()],
      refunds: [{ amount: 100, created_at: T(4), status: "succeeded" }],
    })
    expect(result.status).toBe("reembolsado")
  })

  it("a fulfillment created before the goods arrive stays en_importacion", () => {
    const result = project({
      fulfillments: [fulfillment()],
      procurementItems: [item("received", T(2)), item("in_transit")],
    })
    expect(result.status).toBe("en_importacion")
  })

  it("every item received before the fulfillment exists stays en_importacion", () => {
    const result = project({
      procurementItems: [item("received", T(2)), item("received", T(2, 14))],
    })
    expect(result.status).toBe("en_importacion")
  })

  it("procurement not run yet (no items) shows pagado", () => {
    expect(project({ procurementItems: [] }).status).toBe("pagado")
  })

  it("last open item canceled with a fulfillment moves to preparando", () => {
    const result = project({
      fulfillments: [fulfillment()],
      procurementItems: [item("received", T(2)), item("canceled")],
    })
    expect(result.status).toBe("preparando")
  })

  it("last open item canceled without a fulfillment while others are received stays en_importacion (rule 6)", () => {
    const result = project({
      procurementItems: [item("received", T(2)), item("canceled")],
    })
    expect(result.status).toBe("en_importacion")
  })

  it("every item canceled without a fulfillment is pagado", () => {
    const result = project({
      procurementItems: [item("canceled"), item("canceled")],
    })
    expect(result.status).toBe("pagado")
  })

  it("every item canceled with a fulfillment is preparando", () => {
    const result = project({
      fulfillments: [fulfillment()],
      procurementItems: [item("canceled")],
    })
    expect(result.status).toBe("preparando")
  })

  it("a canceled fulfillment does not count: back to pagado", () => {
    const result = project({
      fulfillmentStatus: "canceled",
      fulfillments: [fulfillment({ canceled_at: T(4) })],
    })
    expect(result.status).toBe("pagado")
  })

  it("a canceled fulfillment with open procurement goes back to en_importacion", () => {
    const result = project({
      fulfillmentStatus: "canceled",
      fulfillments: [fulfillment({ canceled_at: T(4) })],
      procurementItems: [item("received", T(2))],
    })
    expect(result.status).toBe("en_importacion")
  })

  it("a shipped fulfillment that was canceled does not give en_camino", () => {
    const result = project({
      fulfillments: [fulfillment({ shipped_at: T(4), canceled_at: T(5) })],
    })
    expect(result.status).toBe("pagado")
  })

  it("a partial delivery stays en_camino", () => {
    const result = project({
      fulfillmentStatus: "partially_delivered",
      fulfillments: [
        fulfillment({ shipped_at: T(4), delivered_at: T(6) }),
        fulfillment({ created_at: T(3, 13), shipped_at: T(5) }),
      ],
    })
    expect(result.status).toBe("en_camino")
    const delivered = result.timeline.find((s) => s.status === "entregado")
    expect(delivered).toEqual({ status: "entregado", at: null })
  })

  it("a pending or failed refund does not make the order reembolsado", () => {
    expect(
      project({
        paymentStatus: "refunded",
        refunds: [{ amount: 100, created_at: T(4), status: "pending" }],
      }).status,
    ).toBe("pagado")
    expect(
      project({
        paymentStatus: "refunded",
        refunds: [{ amount: 100, created_at: T(4), status: "failed" }],
      }).status,
    ).toBe("pagado")
  })
})

describe("projectOrderStatus: draft orders (decision 8)", () => {
  it("returns null for a draft order", () => {
    const result = projectOrderStatus(
      baseInput({
        order: {
          status: "draft",
          canceled_at: null,
          created_at: CREATED,
          is_draft_order: true,
        },
      }),
    )
    expect(result).toBeNull()
  })
})

describe("projectOrderStatus: timeline (decision 5 and 6)", () => {
  it("a fresh order lists pagado at created_at and unreached steps with null", () => {
    expect(project().timeline).toEqual([
      { status: "pagado", at: CREATED },
      { status: "preparando", at: null },
      { status: "en_camino", at: null },
      { status: "entregado", at: null },
    ])
  })

  it("with procurement items en_importacion appears at created_at", () => {
    expect(project({ procurementItems: [item("pending")] }).timeline).toEqual([
      { status: "pagado", at: CREATED },
      { status: "en_importacion", at: CREATED },
      { status: "preparando", at: null },
      { status: "en_camino", at: null },
      { status: "entregado", at: null },
    ])
  })

  it("preparando is the creation of the first fulfillment that is not canceled", () => {
    const result = project({
      fulfillments: [
        fulfillment({ created_at: T(2), canceled_at: T(2, 15) }),
        fulfillment({ created_at: T(4) }),
        fulfillment({ created_at: T(5) }),
      ],
    })
    expect(result.timeline.find((s) => s.status === "preparando")).toEqual({
      status: "preparando",
      at: T(4),
    })
  })

  it("preparando is the later of the fulfillment and the last reception", () => {
    const result = project({
      fulfillments: [fulfillment({ created_at: T(3) })],
      procurementItems: [item("received", T(5)), item("received", T(4))],
    })
    expect(result.status).toBe("preparando")
    expect(result.timeline.find((s) => s.status === "preparando")?.at).toBe(
      T(5),
    )
  })

  it("preparando is the fulfillment when it was created after the goods arrived", () => {
    const result = project({
      fulfillments: [fulfillment({ created_at: T(7) })],
      procurementItems: [item("received", T(5))],
    })
    expect(result.timeline.find((s) => s.status === "preparando")?.at).toBe(
      T(7),
    )
  })

  it("canceled procurement items do not delay preparando", () => {
    const result = project({
      fulfillments: [fulfillment({ created_at: T(3) })],
      procurementItems: [item("received", T(4)), item("canceled")],
    })
    expect(result.timeline.find((s) => s.status === "preparando")?.at).toBe(
      T(4),
    )
  })

  it("en_camino is the earliest shipped_at and entregado the latest delivered_at", () => {
    const result = project({
      fulfillmentStatus: "delivered",
      fulfillments: [
        fulfillment({ shipped_at: T(5), delivered_at: T(8) }),
        fulfillment({
          created_at: T(3, 13),
          shipped_at: T(4),
          delivered_at: T(9),
        }),
      ],
    })
    expect(result.status).toBe("entregado")
    expect(result.timeline).toEqual([
      { status: "pagado", at: CREATED },
      { status: "preparando", at: T(3) },
      { status: "en_camino", at: T(4) },
      { status: "entregado", at: T(9) },
    ])
  })

  it("shipped_at of a canceled fulfillment is ignored", () => {
    const result = project({
      fulfillments: [
        fulfillment({ shipped_at: T(4), canceled_at: T(5) }),
        fulfillment({ created_at: T(6), shipped_at: T(7) }),
      ],
    })
    expect(result.timeline.find((s) => s.status === "en_camino")?.at).toBe(T(7))
  })

  it("cancelado drops the steps never reached and appends the final step at canceled_at", () => {
    const result = project({
      order: {
        status: "canceled",
        canceled_at: T(2),
        created_at: CREATED,
        is_draft_order: false,
      },
      procurementItems: [item("canceled")],
      paymentStatus: "refunded",
      refunds: [{ amount: 10, created_at: T(2), status: "succeeded" }],
    })
    expect(result.timeline).toEqual([
      { status: "pagado", at: CREATED },
      { status: "cancelado", at: T(2) },
    ])
  })

  it("reached steps are kept before the final step", () => {
    const result = project({
      paymentStatus: "refunded",
      fulfillmentStatus: "shipped",
      fulfillments: [fulfillment({ created_at: T(3), shipped_at: T(4) })],
      refunds: [
        { amount: 60, created_at: T(6), status: "succeeded" },
        { amount: 40, created_at: T(7), status: "succeeded" },
      ],
    })
    expect(result.status).toBe("reembolsado")
    expect(result.timeline).toEqual([
      { status: "pagado", at: CREATED },
      { status: "preparando", at: T(3) },
      { status: "en_camino", at: T(4) },
      { status: "reembolsado", at: T(7) },
    ])
  })

  it("reembolsado is dated by the refund that completed the full refund (the latest succeeded one)", () => {
    const result = project({
      paymentStatus: "refunded",
      refunds: [
        { amount: 40, created_at: T(7), status: "succeeded" },
        { amount: 60, created_at: T(6), status: "succeeded" },
        { amount: 5, created_at: T(9), status: "failed" },
      ],
    })
    expect(result.timeline.at(-1)).toEqual({ status: "reembolsado", at: T(7) })
  })

  it("accepts Date values and always answers ISO strings", () => {
    const result = project({
      order: {
        status: "pending",
        canceled_at: null,
        created_at: new Date(CREATED),
        is_draft_order: false,
      },
    })
    expect(result.timeline[0]).toEqual({ status: "pagado", at: CREATED })
  })
})

describe("projectOrderStatus: refunds list", () => {
  it("lists every refund except failed, oldest first", () => {
    const result = project({
      paymentStatus: "partially_refunded",
      refunds: [
        { amount: 30, created_at: T(6), status: "pending" },
        { amount: 10, created_at: T(4), status: "succeeded" },
        { amount: 99, created_at: T(5), status: "failed" },
      ],
    })
    expect(result.refunds).toEqual([
      { amount: 10, currency_code: "pen", at: T(4) },
      { amount: 30, currency_code: "pen", at: T(6) },
    ])
  })

  it("is empty without refunds", () => {
    expect(project().refunds).toEqual([])
  })
})

describe("projectOrderStatus: procurement seam (F3c)", () => {
  it("walks en_importacion to preparando as items arrive and a fulfillment exists", () => {
    const open = project({
      fulfillments: [fulfillment({ created_at: T(3) })],
      procurementItems: [item("purchased")],
    })
    expect(open.status).toBe("en_importacion")
    expect(open.timeline.map((s) => s.status)).toEqual([
      "pagado",
      "en_importacion",
      "preparando",
      "en_camino",
      "entregado",
    ])
    expect(open.timeline.find((s) => s.status === "preparando")?.at).toBeNull()

    const done = project({
      fulfillments: [fulfillment({ created_at: T(3) })],
      procurementItems: [item("received", T(6))],
    })
    expect(done.status).toBe("preparando")
    expect(done.timeline.find((s) => s.status === "preparando")?.at).toBe(T(6))
  })
})
