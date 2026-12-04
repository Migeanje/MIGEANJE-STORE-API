import type { MedusaError } from "@medusajs/framework/utils"
import {
  hasEncodedUnreserved,
  rejectEncodedUnreserved,
  routeGuardRoutes,
} from "../middleware-routes/route-guards"

describe("hasEncodedUnreserved", () => {
  it.each([
    "/auth/%63ustomer/emailpass",
    "/auth/customer/%65mailpass/register",
    "/auth/%43ustomer/emailpass",
    "/auth/customer/emailpass/reset%2Dpassword",
    "/store/orders/order%5F01",
    "/store/orders/a%7e",
    "/store/orders/%30",
    "/store/orders/a%2e",
  ])("flags %s", (url) => {
    expect(hasEncodedUnreserved(url)).toBe(true)
  })

  it.each([
    "/auth/customer/emailpass",
    "/store/products?q=%61",
    "/store/regions#%61",
    "/store/regions?name=a%20b",
    "/store/orders/a%20b",
    "/store/orders/a%2Fb",
    "/store/orders/100%",
    "/store/orders/%zz",
  ])("lets %s through", (url) => {
    expect(hasEncodedUnreserved(url)).toBe(false)
  })
})

describe("rejectEncodedUnreserved", () => {
  const run = (originalUrl: string) => {
    const next = jest.fn()
    rejectEncodedUnreserved(
      { originalUrl, url: "/" } as never,
      {} as never,
      next,
    )
    return next
  }

  it("answers invalid_data for an encoded unreserved character", () => {
    const next = run("/auth/%63ustomer/emailpass")

    const error = next.mock.calls[0][0] as MedusaError
    expect(error.type).toEqual("invalid_data")
    expect(error.message).toEqual(
      "The request path must not percent-encode unreserved characters",
    )
  })

  it("continues for a clean path", () => {
    expect(run("/auth/customer/emailpass").mock.calls).toEqual([[]])
  })
})

describe("routeGuardRoutes", () => {
  it("is global (no method) on /auth and /store", () => {
    expect(
      routeGuardRoutes.map((route) => [
        route.matcher,
        (route as { method?: unknown }).method,
        (route as { methods?: unknown }).methods,
      ]),
    ).toEqual([
      ["/auth", undefined, undefined],
      ["/store", undefined, undefined],
    ])
  })
})
