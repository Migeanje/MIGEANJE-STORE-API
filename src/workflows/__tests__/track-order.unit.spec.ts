import { toTrackedOrder } from "../track-order"

const order = {
  id: "order_1",
  display_id: 412,
  created_at: "2026-12-31T23:30:00-05:00",
  status: "pending",
  canceled_at: null,
  is_draft_order: false,
  email: "Ana@Example.com",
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
      unit_price: 50,
      thumbnail: "https://example.com/t.png",
      cart_id: "leak",
    },
  ],
  shipping_address: { address_1: "leak" },
  customer_id: "cus_leak",
}

const match = { year: 2026, email: "ana@example.com" }

describe("toTrackedOrder (ADR 0002, decision 4)", () => {
  it("returns the order view when the year and the email match", () => {
    expect(toTrackedOrder(order, match)).toEqual({
      id: "order_1",
      number: "MG-2026-000412",
      created_at: "2026-12-31T23:30:00-05:00",
      currency_code: "pen",
      status: "pagado",
      timeline: [
        { status: "pagado", at: "2027-01-01T04:30:00.000Z" },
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
          availability: null,
        },
      ],
      totals: {
        total: 150,
        subtotal: 127,
        tax_total: 23,
        shipping_total: 10,
        discount_total: 0,
      },
      delivery_estimate: null,
      shipping: null,
      receipt: null,
      buyer: {
        recipient: null,
        street: "le…",
        distrito: null,
        provincia: null,
        departamento: null,
      },
    })
  })

  it("matches the email ignoring case and surrounding whitespace", () => {
    expect(
      toTrackedOrder(order, { year: 2026, email: "  ANA@example.COM " }),
    ).not.toBeNull()
  })

  it("never carries the email or other personal data", () => {
    const view = JSON.stringify(toTrackedOrder(order, match))
    expect(view).not.toContain("Ana@")
    expect(view).not.toContain("ana@")
    expect(view).not.toContain("leak")
  })

  it("answers null for a different year (the UTC year is not the Lima year)", () => {
    expect(toTrackedOrder(order, { ...match, year: 2027 })).toBeNull()
  })

  it("answers null for a different email", () => {
    expect(
      toTrackedOrder(order, { ...match, email: "other@example.com" }),
    ).toBeNull()
  })

  it("answers null for a draft order even when the year and email match", () => {
    expect(toTrackedOrder({ ...order, is_draft_order: true }, match)).toBeNull()
  })

  it("answers null when there is no order or the order has no email", () => {
    expect(toTrackedOrder(undefined, match)).toBeNull()
    expect(toTrackedOrder({ ...order, email: null }, match)).toBeNull()
  })
})
