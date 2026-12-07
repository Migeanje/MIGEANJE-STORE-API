import { summarizeOrder } from "../order-summary"
import type { OrderViewRecord } from "../order-view"

const order = (overrides: Partial<OrderViewRecord> = {}): OrderViewRecord => ({
  id: "order_1",
  display_id: 412,
  created_at: "2026-11-01T12:00:00.000Z",
  status: "pending",
  canceled_at: null,
  is_draft_order: false,
  email: "buyer@example.com",
  currency_code: "pen",
  total: 150,
  items: [
    { id: "item_1", title: "Case", quantity: 2, unit_price: 50 },
    { id: "item_2", title: "Cable", quantity: 3, unit_price: 10 },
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

describe("summarizeOrder (account order list, contract map)", () => {
  it("keeps the number, date, projected status, total, currency and unit count", () => {
    expect(summarizeOrder(order())).toEqual({
      id: "order_1",
      number: "MG-2026-000412",
      created_at: "2026-11-01T12:00:00.000Z",
      status: "pagado",
      total: 150,
      currency_code: "pen",
      item_count: 5,
    })
  })

  it("never carries the email, an address, the items or the timeline", () => {
    const summary = summarizeOrder(order()) as Record<string, unknown>
    expect(Object.keys(summary).sort()).toEqual([
      "created_at",
      "currency_code",
      "id",
      "item_count",
      "number",
      "status",
      "total",
    ])
  })

  it("counts zero items and a missing total as null", () => {
    const summary = summarizeOrder(order({ items: [], total: undefined }))
    expect(summary?.item_count).toEqual(0)
    expect(summary?.total).toBeNull()
  })

  it("is null for a draft order (ADR 0003, decision 8)", () => {
    expect(summarizeOrder(order({ is_draft_order: true }))).toBeNull()
  })
})
