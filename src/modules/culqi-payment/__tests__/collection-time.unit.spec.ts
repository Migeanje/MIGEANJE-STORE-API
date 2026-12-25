import { generateEntityId } from "@medusajs/framework/utils"
import { collectionCreatedAt } from "../collection-time"
import { freezeClock, START } from "./support"

beforeEach(() => freezeClock())
afterEach(() => jest.useRealTimers())

describe("collectionCreatedAt", () => {
  it("reads the creation time of an id Medusa generates", () => {
    const id = generateEntityId(undefined, "pay_col")
    expect(collectionCreatedAt(id, START)).toBe(START)
  })

  it.each([
    "pay_col_1",
    "",
    "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "pay_col_01ARZ3NDEU_SV4RRFFQ69G5FAV",
    "pay_col_8ZZZZZZZZZTSV4RRFFQ69G5FAV",
  ])("cannot read %p", (id) => {
    expect(collectionCreatedAt(id, START)).toBeUndefined()
  })

  it("ignores a time in the future", () => {
    const id = generateEntityId(undefined, "pay_col")
    expect(collectionCreatedAt(id, START - 1)).toBeUndefined()
  })
})
