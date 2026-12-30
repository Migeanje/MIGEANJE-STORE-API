import { buildOrderDetail, type OrderDetailRecord } from "../order-detail"
import { buildOrderView, ORDER_VIEW_FIELDS } from "../order-view"

const record: OrderDetailRecord = {
  id: "order_1",
  display_id: 412,
  created_at: "2026-11-04T15:00:00.000Z",
  status: "pending",
  canceled_at: null,
  is_draft_order: false,
  email: "ana@example.com",
  currency_code: "pen",
  items: [
    { id: "item_1", title: "Case", quantity: 1, unit_price: 50 },
    { id: "item_2", title: "Dock", quantity: 1, unit_price: 80 },
  ],
}

const estimate = {
  zone: "lima_metro" as const,
  transit_min_days: 1,
  transit_max_days: 2,
  lead_time_min_days: 3,
  lead_time_max_days: 5,
  delivery_from: "2026-11-10",
  delivery_to: "2026-11-13",
}

const address = {
  first_name: "Ana María",
  last_name: "Pérez",
  address_1: "Av. Arequipa 100",
  postal_code: "150122",
}

const place = {
  departamento: { code: "15", name: "Lima", iso_3166_2: "pe-lim" },
  provincia: { code: "1501", name: "Lima" },
  distrito: { code: "150122", name: "Miraflores" },
}

const full: OrderDetailRecord = {
  ...record,
  delivery_estimate: estimate,
  cart: { receipt_request: { type: "boleta" } },
  shipping_address: address,
  procurement_items: [
    {
      status: "canceled",
      received_at: null,
      line_item_id: "item_2",
      lead_time_min_days: 3,
      lead_time_max_days: 5,
    },
  ],
}

describe("buildOrderDetail (S13)", () => {
  it("only adds keys to the order view", () => {
    const detail = buildOrderDetail(full, place)
    const view = buildOrderView(full)

    expect(detail).toMatchObject({ ...view, items: expect.any(Array) })
    expect(Object.keys(detail ?? {})).toEqual([
      ...Object.keys(view ?? {}),
      "delivery_estimate",
      "shipping",
      "receipt",
      "buyer",
    ])
    expect(detail?.items[0]).toMatchObject(view?.items[0] ?? {})
    expect(ORDER_VIEW_FIELDS).not.toContain("delivery_estimate.zone")
  })

  it("answers the frozen estimate, the places, the receipt type and the masked buyer", () => {
    const detail = buildOrderDetail(full, place)

    expect(detail?.delivery_estimate).toEqual({
      delivery_from: "2026-11-10",
      delivery_to: "2026-11-13",
      transit_days: { min: 1, max: 2 },
      lead_time_days: { min: 3, max: 5 },
    })
    expect(detail?.shipping).toEqual({
      zone: "lima_metro",
      zone_name: "Lima Metropolitana",
      departamento: "Lima",
    })
    expect(detail?.receipt).toEqual({ type: "boleta" })
    expect(detail?.buyer).toEqual({
      recipient: "Ana P.",
      street: "Av. Ar…",
      distrito: "Miraflores",
      provincia: "Lima",
      departamento: "Lima",
    })
  })

  it("marks bought lines as backorder, whatever the status, and the rest in stock", () => {
    const detail = buildOrderDetail(full, place)

    expect(detail?.items.map((item) => item.availability)).toEqual([
      { status: "in_stock", lead_time_days: null },
      { status: "backorder", lead_time_days: { min: 3, max: 5 } },
    ])
  })

  it("knows no in-stock line before the snapshot", () => {
    const detail = buildOrderDetail({ ...full, delivery_estimate: null }, place)

    expect(detail?.delivery_estimate).toBeNull()
    expect(detail?.items.map((item) => item.availability)).toEqual([
      null,
      { status: "backorder", lead_time_days: { min: 3, max: 5 } },
    ])
    expect(detail?.shipping).toEqual({
      zone: null,
      zone_name: null,
      departamento: "Lima",
    })
  })

  it("answers a null lead time without one", () => {
    const detail = buildOrderDetail(
      {
        ...full,
        delivery_estimate: {
          ...estimate,
          lead_time_min_days: null,
          lead_time_max_days: null,
        },
      },
      place,
    )

    expect(detail?.delivery_estimate?.lead_time_days).toBeNull()
  })

  it("keeps the zone without a known distrito", () => {
    const detail = buildOrderDetail(full, null)

    expect(detail?.shipping).toEqual({
      zone: "lima_metro",
      zone_name: "Lima Metropolitana",
      departamento: null,
    })
    expect(detail?.buyer).toEqual({
      recipient: "Ana P.",
      street: "Av. Ar…",
      distrito: null,
      provincia: null,
      departamento: null,
    })
  })

  it("is null where the order has nothing", () => {
    const detail = buildOrderDetail(
      { ...record, cart: { receipt_request: { type: null } } },
      null,
    )

    expect(detail).toMatchObject({
      delivery_estimate: null,
      shipping: null,
      receipt: null,
      buyer: null,
    })
  })

  it("is null for a draft order", () => {
    expect(
      buildOrderDetail({ ...full, is_draft_order: true }, place),
    ).toBeNull()
  })
})
