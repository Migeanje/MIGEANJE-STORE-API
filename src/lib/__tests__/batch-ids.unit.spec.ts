import { MedusaError } from "@medusajs/framework/utils"
import { MAX_BATCH_IDS, parseBatchIds } from "../batch-ids"

const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => `id_${index}`)

const rejection = (query: Record<string, unknown>) => {
  try {
    parseBatchIds(query, "product_id")
  } catch (error) {
    return (error as MedusaError).type
  }
  return "accepted"
}

describe("parseBatchIds", () => {
  it("rejects an id with a NUL byte, which PostgreSQL cannot store", () => {
    expect(rejection({ product_id: "a\u0000b" })).toBe("invalid_data")
  })

  it("reads an array, which is how x[]= and repeated x= arrive", () => {
    expect(parseBatchIds({ product_id: ["b", "a"] }, "product_id")).toEqual([
      "b",
      "a",
    ])
  })

  it("reads a single id", () => {
    expect(parseBatchIds({ product_id: "a" }, "product_id")).toEqual(["a"])
  })

  it("drops duplicates and keeps the first position", () => {
    expect(
      parseBatchIds({ product_id: ["b", "a", "b"] }, "product_id"),
    ).toEqual(["b", "a"])
  })

  it.each([
    ["no ids", {}],
    ["an empty array", { product_id: [] }],
    ["a blank id", { product_id: "  " }],
    ["a blank id in a list", { product_id: ["a", ""] }],
    ["a non-string id", { product_id: [{ a: "1" }] }],
    ["an object", { product_id: { "0": "a" } }],
  ])("answers invalid_data for %s", (_name, query) => {
    expect(rejection(query)).toBe(MedusaError.Types.INVALID_DATA)
  })

  it("accepts 200 distinct ids, duplicates not counted", () => {
    const list = ids(MAX_BATCH_IDS)
    expect(MAX_BATCH_IDS).toBe(200)
    expect(
      parseBatchIds({ product_id: [...list, list[0]] }, "product_id"),
    ).toEqual(list)
  })

  it("rejects 201 distinct ids", () => {
    expect(rejection({ product_id: ids(201) })).toBe(
      MedusaError.Types.INVALID_DATA,
    )
  })
})
