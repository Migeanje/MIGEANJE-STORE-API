import { MedusaError } from "@medusajs/framework/utils"
import { ORDER_VIEW_FIELDS } from "../../lib/order-view"
import { orderViewRoutes } from "../middleware-routes/order-views"
import {
  buildEmailPattern,
  parsePage,
} from "../store/customers/me/orders/account-orders"
import { findConfirmedOrder } from "../store/order-confirmations/[order_id]/confirmation-lookup"
import {
  CONFIRMATION_COOKIE,
  CONFIRMATION_WINDOW_MS,
  isConfirmationCredential,
  isWithinConfirmationWindow,
} from "../store/order-confirmations/[order_id]/credential"

const NUMBER = "MG-2026-000412"
const ORDER_ID = "order_01ABC"

describe("isConfirmationCredential (mg_order cookie, contract map)", () => {
  it("names the cookie mg_order", () => {
    expect(CONFIRMATION_COOKIE).toEqual("mg_order")
  })

  it("accepts exactly <number>.<order id> for this order", () => {
    expect(
      isConfirmationCredential(`${NUMBER}.${ORDER_ID}`, NUMBER, ORDER_ID),
    ).toBe(true)
  })

  it.each([
    ["missing", undefined],
    ["not a string", ["a", "b"]],
    ["empty", ""],
    ["the number alone", NUMBER],
    ["the id alone", ORDER_ID],
    ["another order's id", `${NUMBER}.order_01XYZ`],
    ["another order's number", `MG-2026-000413.${ORDER_ID}`],
    ["a trailing space", `${NUMBER}.${ORDER_ID} `],
    ["a lowercase number", `${NUMBER.toLowerCase()}.${ORDER_ID}`],
    ["a prefix of the right value", `${NUMBER}.order_01AB`],
    ["an extension of the right value", `${NUMBER}.${ORDER_ID}x`],
  ])("refuses %s", (_label, value) => {
    expect(isConfirmationCredential(value, NUMBER, ORDER_ID)).toBe(false)
  })
})

describe("isWithinConfirmationWindow (first hour after created_at)", () => {
  const created = new Date("2026-12-06T10:00:00.000Z")
  const at = (ms: number) => new Date(created.getTime() + ms)

  it("is one hour", () => {
    expect(CONFIRMATION_WINDOW_MS).toEqual(60 * 60 * 1000)
  })

  it("accepts the creation instant and exactly one hour later", () => {
    expect(isWithinConfirmationWindow(created, created)).toBe(true)
    expect(
      isWithinConfirmationWindow(created, at(CONFIRMATION_WINDOW_MS)),
    ).toBe(true)
  })

  it("refuses one millisecond past the hour", () => {
    expect(
      isWithinConfirmationWindow(created, at(CONFIRMATION_WINDOW_MS + 1)),
    ).toBe(false)
  })

  it("accepts a string date and refuses an invalid one", () => {
    expect(isWithinConfirmationWindow(created.toISOString(), at(1000))).toBe(
      true,
    )
    expect(isWithinConfirmationWindow("not a date", created)).toBe(false)
  })
})

describe("buildEmailPattern (case-insensitive exact match for $ilike)", () => {
  it("escapes the wildcards so the email matches only itself", () => {
    expect(buildEmailPattern("a_b%c@example.com")).toEqual(
      String.raw`a\_b\%c@example.com`,
    )
    expect(buildEmailPattern(String.raw`back\slash@example.com`)).toEqual(
      String.raw`back\\slash@example.com`,
    )
  })

  it("leaves a plain email unchanged", () => {
    expect(buildEmailPattern("buyer@example.com")).toEqual("buyer@example.com")
  })
})

describe("parsePage (limit and offset of the account list)", () => {
  it("defaults to 20 from 0", () => {
    expect(parsePage({})).toEqual({ limit: 20, offset: 0 })
  })

  it("reads valid values", () => {
    expect(parsePage({ limit: "5", offset: "10" })).toEqual({
      limit: 5,
      offset: 10,
    })
  })

  it.each([
    [{ limit: "0" }],
    [{ limit: "51" }],
    [{ limit: "-1" }],
    [{ limit: "abc" }],
    [{ limit: "1.5" }],
    [{ offset: "-1" }],
    [{ offset: "x" }],
  ])("refuses %j with a 400", (query) => {
    try {
      parsePage(query)
      throw new Error("expected parsePage to throw")
    } catch (error) {
      expect(error).toBeInstanceOf(MedusaError)
      expect((error as MedusaError).type).toEqual(
        MedusaError.Types.INVALID_DATA,
      )
    }
  })
})

describe("orderViewRoutes", () => {
  it("authenticates the account order list as a customer, explicitly", () => {
    const route = orderViewRoutes.find(
      (entry) => entry.matcher === "/store/customers/me/orders",
    )
    expect(route).toBeDefined()
    expect(route?.method).toEqual(["GET"])
    expect(route?.middlewares).toHaveLength(1)
  })
})

describe("findConfirmedOrder (cheap credential check before the full view)", () => {
  const NOW = new Date("2026-12-11T12:00:00.000Z")
  const light = {
    id: ORDER_ID,
    display_id: 412,
    created_at: "2026-12-11T11:30:00.000Z",
    is_draft_order: false,
  }
  const fakeQuery = (record: unknown = light) => {
    const calls: string[][] = []
    return {
      calls,
      query: {
        graph: async (args: { fields: string[] }) => {
          calls.push(args.fields)
          return { data: record ? [record] : [] }
        },
      },
    }
  }
  const valid = `MG-2026-000412.${ORDER_ID}`

  it.each([
    ["a missing cookie", undefined],
    ["a malformed cookie", "garbage"],
    ["a cookie for another order id", "MG-2026-000412.order_other"],
  ])("reads nothing for %s", async (_name, cookie) => {
    const { query, calls } = fakeQuery()
    await expect(
      findConfirmedOrder(query, ORDER_ID, cookie, NOW),
    ).resolves.toBeUndefined()
    expect(calls).toEqual([])
  })

  it("never loads the full view for a wrong number, a draft or an expired order", async () => {
    for (const [cookie, record] of [
      [`MG-2026-000999.${ORDER_ID}`, light],
      [valid, { ...light, is_draft_order: true }],
      [valid, { ...light, created_at: "2026-12-11T10:00:00.000Z" }],
      [valid, null],
    ] as const) {
      const { query, calls } = fakeQuery(record)
      await expect(
        findConfirmedOrder(query, ORDER_ID, cookie, NOW),
      ).resolves.toBeUndefined()
      expect(calls).toHaveLength(calls.length ? 1 : 0)
      expect(calls.flat()).not.toContain("items.id")
    }
  })

  it("loads the full view only after the credential passed", async () => {
    const { query, calls } = fakeQuery()
    const record = await findConfirmedOrder(query, ORDER_ID, valid, NOW)
    expect(record).toEqual(light)
    expect(calls).toHaveLength(2)
    expect(calls[0]).not.toContain("items.id")
    expect(calls[1]).toEqual(ORDER_VIEW_FIELDS)
  })
})
