import {
  buildOrderView,
  ORDER_VIEW_FIELDS,
  type OrderViewRecord,
} from "../order-view"

const T = (day: number, hour = 12): string =>
  new Date(Date.UTC(2026, 10, day, hour)).toISOString()

const order = (overrides: Partial<OrderViewRecord> = {}): OrderViewRecord => ({
  id: "order_1",
  display_id: 412,
  created_at: T(1),
  status: "pending",
  canceled_at: null,
  is_draft_order: false,
  currency_code: "pen",
  total: 150,
  subtotal: 127,
  tax_total: 23,
  shipping_total: 10,
  discount_total: 0,
  items: [
    {
      id: "item_1",
      title: "Case",
      product_title: "iPhone Case",
      variant_title: "Black",
      quantity: 2,
      raw_quantity: { value: "2", precision: 20 },
      unit_price: 50,
      thumbnail: "https://example.com/t.png",
      detail: { raw_fulfilled_quantity: { value: "0", precision: 20 } },
    },
  ],
  payment_collections: [
    {
      status: "completed",
      amount: 150,
      captured_amount: 150,
      refunded_amount: 0,
      payments: [{ refunds: [] }],
    },
  ],
  fulfillments: [],
  ...overrides,
})

const fulfillment = (overrides: Record<string, unknown> = {}) => ({
  created_at: T(2),
  packed_at: T(2),
  shipped_at: null,
  delivered_at: null,
  canceled_at: null,
  ...overrides,
})

describe("buildOrderView (ADR 0003 over core-flows statuses)", () => {
  it("builds the view of a paid order with its number, totals and items", () => {
    expect(buildOrderView(order())).toEqual({
      id: "order_1",
      number: "MG-2026-000412",
      created_at: T(1),
      currency_code: "pen",
      status: "pagado",
      timeline: [
        { status: "pagado", at: T(1) },
        { status: "preparando", at: null },
        { status: "en_camino", at: null },
        { status: "entregado", at: null },
      ],
      refunds: [],
      items: [
        {
          id: "item_1",
          title: "Case",
          product_title: "iPhone Case",
          variant_title: "Black",
          quantity: 2,
          unit_price: 50,
          thumbnail: "https://example.com/t.png",
        },
      ],
      totals: {
        total: 150,
        subtotal: 127,
        tax_total: 23,
        shipping_total: 10,
        discount_total: 0,
      },
    })
  })

  it("answers null for a draft order", () => {
    expect(buildOrderView(order({ is_draft_order: true }))).toBeNull()
  })

  it("tolerates an order without payment collections or fulfillments", () => {
    const view = buildOrderView(
      order({ payment_collections: undefined, fulfillments: undefined }),
    )
    expect(view?.status).toEqual("pagado")
  })

  it("reaches en_camino when core-flows says a fulfillment is shipped", () => {
    const view = buildOrderView(
      order({
        fulfillments: [fulfillment({ shipped_at: T(3) })],
        items: [
          {
            ...order().items?.[0],
            id: "item_1",
            title: "Case",
            quantity: 2,
            unit_price: 50,
            detail: { raw_fulfilled_quantity: { value: "2", precision: 20 } },
          },
        ],
      }),
    )
    expect(view?.status).toEqual("en_camino")
    expect(view?.timeline.find((s) => s.status === "en_camino")?.at).toEqual(
      T(3),
    )
  })

  it("reaches entregado when every fulfillment is delivered and every unit fulfilled", () => {
    const view = buildOrderView(
      order({
        fulfillments: [fulfillment({ shipped_at: T(3), delivered_at: T(4) })],
        items: [
          {
            ...order().items?.[0],
            id: "item_1",
            title: "Case",
            quantity: 2,
            unit_price: 50,
            detail: { raw_fulfilled_quantity: { value: "2", precision: 20 } },
          },
        ],
      }),
    )
    expect(view?.status).toEqual("entregado")
  })

  it("maps a partial delivery (unfulfilled units left) to en_camino", () => {
    const view = buildOrderView(
      order({
        fulfillments: [fulfillment({ shipped_at: T(3), delivered_at: T(4) })],
      }),
    )
    expect(view?.status).toEqual("en_camino")
  })

  it("reaches reembolsado on a full refund and lists the refund", () => {
    const view = buildOrderView(
      order({
        payment_collections: [
          {
            status: "completed",
            amount: 150,
            captured_amount: 150,
            refunded_amount: 150,
            payments: [
              {
                refunds: [
                  { amount: 150, created_at: T(2), status: "succeeded" },
                ],
              },
            ],
          },
        ],
      }),
    )
    expect(view?.status).toEqual("reembolsado")
    expect(view?.refunds).toEqual([
      { amount: 150, currency_code: "pen", at: T(2) },
    ])
  })

  it("keeps the prior status on a partial refund", () => {
    const view = buildOrderView(
      order({
        payment_collections: [
          {
            status: "completed",
            amount: 150,
            captured_amount: 150,
            refunded_amount: 40,
            payments: [
              {
                refunds: [
                  { amount: 40, created_at: T(2), status: "succeeded" },
                ],
              },
            ],
          },
        ],
      }),
    )
    expect(view?.status).toEqual("pagado")
    expect(view?.refunds).toHaveLength(1)
  })

  it("reaches cancelado from the order status", () => {
    const view = buildOrderView(
      order({ status: "canceled", canceled_at: T(2) }),
    )
    expect(view?.status).toEqual("cancelado")
  })

  it("collects the refunds of every payment of every collection", () => {
    const view = buildOrderView(
      order({
        payment_collections: [
          {
            status: "completed",
            amount: 100,
            captured_amount: 100,
            refunded_amount: 10,
            payments: [
              {
                refunds: [
                  { amount: 10, created_at: T(3), status: "succeeded" },
                ],
              },
            ],
          },
          {
            status: "completed",
            amount: 50,
            captured_amount: 50,
            refunded_amount: 5,
            payments: [
              {
                refunds: [{ amount: 5, created_at: T(2), status: "succeeded" }],
              },
            ],
          },
        ],
      }),
    )
    expect(view?.refunds.map((r) => r.amount)).toEqual([5, 10])
  })
})

describe("buildOrderView with procurement items", () => {
  const pending = { status: "pending" as const, received_at: null }
  const received = { status: "received" as const, received_at: T(5) }
  const canceled = { status: "canceled" as const, received_at: null }

  it("shows en_importacion while an item is not received", () => {
    const view = buildOrderView(
      order({
        procurement_items: [pending, received],
        fulfillments: [fulfillment()],
      }),
    )
    expect(view?.status).toEqual("en_importacion")
    expect(view?.timeline[1]).toEqual({ status: "en_importacion", at: T(1) })
  })

  it("reaches preparando once every live item is received", () => {
    const view = buildOrderView(
      order({
        procurement_items: [received, canceled],
        fulfillments: [fulfillment()],
      }),
    )
    expect(view?.status).toEqual("preparando")
    expect(view?.timeline.find((s) => s.status === "preparando")?.at).toEqual(
      T(5),
    )
  })

  it("is unchanged by no items, canceled items only or a null entry", () => {
    const plain = JSON.stringify(buildOrderView(order()))
    for (const procurement_items of [[], [canceled], [null]]) {
      expect(
        JSON.stringify(buildOrderView(order({ procurement_items }))),
      ).toEqual(plain)
    }
  })

  it("never puts the items in the view", () => {
    const view = buildOrderView(order({ procurement_items: [pending] }))
    expect(view).not.toHaveProperty("procurement_items")
  })
})

describe("ORDER_VIEW_FIELDS", () => {
  it("asks for what the core-flows statuses and the projection read", () => {
    expect(ORDER_VIEW_FIELDS).toEqual(
      expect.arrayContaining([
        "status",
        "canceled_at",
        "is_draft_order",
        "payment_collections.status",
        "payment_collections.amount",
        "payment_collections.captured_amount",
        "payment_collections.refunded_amount",
        "payment_collections.payments.refunds.amount",
        "payment_collections.payments.refunds.created_at",
        "payment_collections.payments.refunds.status",
        "fulfillments.created_at",
        "fulfillments.packed_at",
        "fulfillments.shipped_at",
        "fulfillments.delivered_at",
        "fulfillments.canceled_at",
        "items.detail.*",
        "procurement_items.status",
        "procurement_items.received_at",
      ]),
    )
  })
})
