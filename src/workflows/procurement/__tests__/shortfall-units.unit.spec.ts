import { shortfallUnits } from "../shortfall-units"

const item = (
  levels: Array<[string, number, number]>,
  required_quantity = 1,
) => ({
  required_quantity,
  inventory: {
    location_levels: levels.map(([location_id, stocked, reserved]) => ({
      location_id,
      stocked_quantity: stocked,
      reserved_quantity: reserved,
    })),
  },
})

const STORE = new Set(["lima"])

describe("shortfallUnits (ADR 0007, point 8)", () => {
  it.each([
    ["fully short", [item([["lima", 0, 2]])], 0, 2],
    ["partly short", [item([["lima", 1, 2]])], 0, 1],
    ["in stock", [item([["lima", 5, 2]])], 0, 0],
    ["covered by open items", [item([["lima", 0, 2]])], 2, 0],
    ["partly covered", [item([["lima", 0, 3]])], 2, 1],
    ["never below zero", [item([["lima", 0, 1]])], 4, 0],
    ["no inventory item", [], 0, 0],
  ])("%s", (_label, items, open, expected) => {
    expect(shortfallUnits(items, STORE, open)).toBe(expected)
  })

  it("ignores locations outside the order's sales channel", () => {
    const items = [
      item([
        ["lima", 0, 1],
        ["other", 50, 0],
      ]),
    ]
    expect(shortfallUnits(items, STORE, 0)).toBe(1)
  })

  it("adds up the store's locations", () => {
    const items = [
      item([
        ["lima", 0, 3],
        ["callao", 1, 0],
      ]),
    ]
    expect(shortfallUnits(items, new Set(["lima", "callao"]), 0)).toBe(2)
  })

  it("counts variant units when each takes several inventory units", () => {
    // Three units of two pieces each: 6 reserved, 3 in stock, 2 units short.
    expect(shortfallUnits([item([["lima", 3, 6]], 2)], STORE, 0)).toBe(2)
    expect(shortfallUnits([item([["lima", 3, 6]], 2)], STORE, 1)).toBe(1)
  })

  it("takes the shortest inventory item of a kit", () => {
    const kit = [item([["lima", 2, 2]]), item([["lima", 0, 2]])]
    expect(shortfallUnits(kit, STORE, 0)).toBe(2)
  })
})
