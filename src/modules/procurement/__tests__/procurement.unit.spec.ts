import { ProcurementRuleError } from "../domain/errors"
import { assertProcurementLine, canCancelItem } from "../domain/item"
import { eligibleOffer, type OfferCandidate } from "../domain/offer"
import { shareShortfall } from "../domain/shortfall"
import { validateOffer, validateSupplier } from "../domain/supplier"

const off = { marketplaceSuppliers: false }
const on = { marketplaceSuppliers: true }

const offer = (
  id: string,
  over: Partial<OfferCandidate> = {},
): OfferCandidate => ({
  id,
  active: true,
  priority: 0,
  lead_time_max_days: 10,
  created_at: new Date("2026-01-01T00:00:00Z"),
  supplier: { type: "local_importer", active: true },
  ...over,
})

const chosen = (offers: OfferCandidate[], flags = off) =>
  eligibleOffer(offers, flags)?.id ?? null

describe("eligibleOffer", () => {
  it("takes the lowest priority", () => {
    expect(
      chosen([
        offer("a", { priority: 2, lead_time_max_days: 1 }),
        offer("b", { priority: 1 }),
      ]),
    ).toBe("b")
  })

  it("breaks a priority tie by the shorter maximum lead time", () => {
    expect(chosen([offer("a"), offer("b", { lead_time_max_days: 9 })])).toBe(
      "b",
    )
  })

  it("then takes the older offer, as a Date or a string", () => {
    expect(
      chosen([offer("a"), offer("b", { created_at: "2025-12-31T00:00:00Z" })]),
    ).toBe("b")
  })

  it("then takes the lowest id", () => {
    expect(chosen([offer("b"), offer("a")])).toBe("a")
  })

  it("skips inactive offers and inactive suppliers", () => {
    expect(
      chosen([
        offer("a", { active: false }),
        offer("b", { supplier: { type: "local_stock", active: false } }),
        offer("c", { priority: 5 }),
      ]),
    ).toBe("c")
  })

  it("allows a marketplace supplier only with the regime flag", () => {
    const offers = [
      offer("a", {
        supplier: { type: "international_marketplace", active: true },
      }),
      offer("b", { priority: 1 }),
    ]
    expect(chosen(offers, off)).toBe("b")
    expect(chosen(offers, on)).toBe("a")
  })

  it("answers null when none is eligible", () => {
    expect(eligibleOffer([], off)).toBeNull()
    expect(eligibleOffer([offer("a", { active: false })], off)).toBeNull()
  })
})

describe("shareShortfall", () => {
  const line = (
    line_item_id: string,
    variant_id: string,
    quantity: number,
  ) => ({
    line_item_id,
    variant_id,
    quantity,
  })

  it("takes min(quantity, remaining) per line, by line id", () => {
    const lines = [line("l2", "v", 2), line("l1", "v", 2), line("l3", "w", 1)]
    expect(shareShortfall(lines, { v: 3, w: 5 })).toEqual([
      line("l1", "v", 2),
      line("l2", "v", 1),
      line("l3", "w", 1),
    ])
    expect(lines[0]).toEqual(line("l2", "v", 2))
  })

  it("leaves out lines with nothing to buy", () => {
    const lines = [
      line("l1", "v", 2),
      line("l2", "v", 2),
      line("l3", "w", 1),
      line("l4", "x", 1),
    ]
    expect(shareShortfall(lines, { v: 2, w: -1 })).toEqual([line("l1", "v", 2)])
  })
})

const supplier = {
  name: "Importador",
  type: "local_importer" as const,
}
const RUC = "20131312955"

const refuses = (run: () => unknown) =>
  expect(run).toThrow(ProcurementRuleError)

describe("validateSupplier", () => {
  it("trims the name and fills the optional fields", () => {
    expect(validateSupplier({ ...supplier, name: " Importador " })).toEqual({
      name: "Importador",
      type: "local_importer",
      ruc: null,
      min_order_amount: null,
      min_order_currency_code: null,
      max_wait_days: null,
      policy_notes: null,
      active: true,
    })
  })

  it("takes a valid RUC for local types only", () => {
    for (const type of ["local_stock", "local_importer"] as const) {
      expect(validateSupplier({ ...supplier, type, ruc: RUC }).ruc).toBe(RUC)
    }
    refuses(() => validateSupplier({ ...supplier, ruc: "20131312954" }))
    refuses(() =>
      validateSupplier({
        ...supplier,
        type: "international_marketplace",
        ruc: RUC,
      }),
    )
  })

  it("sets the currency with the minimum order amount", () => {
    const valid = { min_order_amount: 10, min_order_currency_code: "pen" }
    expect(validateSupplier({ ...supplier, ...valid })).toMatchObject(valid)
    for (const bad of [
      { min_order_amount: 10 },
      { min_order_currency_code: "pen" },
      { ...valid, min_order_amount: 0 },
      { ...valid, min_order_amount: Number.NaN },
      { ...valid, min_order_currency_code: "PEN" },
    ]) {
      refuses(() => validateSupplier({ ...supplier, ...bad }))
    }
  })

  it("refuses blank text, NUL, a bad type and a bad wait", () => {
    for (const bad of [
      { name: "  " },
      { name: "a\u0000" },
      { policy_notes: " " },
      { policy_notes: "a\u0000" },
      { type: "other" as never },
      { max_wait_days: 0 },
      { max_wait_days: 1.5 },
    ]) {
      refuses(() => validateSupplier({ ...supplier, ...bad }))
    }
  })
})

describe("validateOffer", () => {
  const terms = { lead_time_min_days: 2, lead_time_max_days: 5, priority: 0 }

  it("fills the optional fields", () => {
    expect(validateOffer(terms)).toEqual({
      ...terms,
      supplier_reference: null,
      unit_cost: null,
      currency_code: null,
      active: true,
    })
  })

  it("refuses bad lead times, priority, cost and text", () => {
    for (const bad of [
      { lead_time_min_days: 0 },
      { lead_time_min_days: 1.5 },
      { lead_time_max_days: 1 },
      { priority: -1 },
      { unit_cost: 5 },
      { currency_code: "usd" },
      { unit_cost: 0, currency_code: "usd" },
      { supplier_reference: " " },
      { supplier_reference: "a\u0000" },
    ]) {
      refuses(() => validateOffer({ ...terms, ...bad }))
    }
  })
})

describe("items", () => {
  it("cancels only what is not received or canceled", () => {
    expect(
      (
        ["pending", "purchased", "in_transit", "received", "canceled"] as const
      ).map(canCancelItem),
    ).toEqual([true, true, true, false, false])
  })

  it("refuses a bad line", () => {
    const line = {
      line_item_id: "item_1",
      supplier_offer_id: "supoff_1",
      quantity: 1,
      expected_by: "2026-12-31",
    }
    expect(() => assertProcurementLine(line)).not.toThrow()
    for (const bad of [
      { line_item_id: "" },
      { line_item_id: "a\u0000" },
      { supplier_offer_id: "" },
      { quantity: 0 },
      { quantity: 1.5 },
      { expected_by: "31-12-2026" },
    ]) {
      refuses(() => assertProcurementLine({ ...line, ...bad }))
    }
  })
})
