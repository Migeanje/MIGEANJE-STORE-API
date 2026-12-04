import { MedusaError } from "@medusajs/framework/utils"
import {
  accountLimitRoutes,
  limitAddresses,
  MAX_ADDRESSES,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  validatePasswordLength,
} from "../middleware-routes/account-limits"

const runPassword = (body: unknown) => {
  const next = jest.fn()
  validatePasswordLength({ body } as never, {} as never, next)
  return next
}

const errorOf = (next: jest.Mock): MedusaError => next.mock.calls[0][0]

describe("validatePasswordLength (ADR 0004 point 9, M9)", () => {
  it("pins the limits at 8 and 128", () => {
    expect([MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH]).toEqual([8, 128])
  })

  it.each([
    ["8 characters", "a".repeat(8)],
    ["128 characters", "a".repeat(128)],
  ])("accepts %s", (_name, password) => {
    expect(runPassword({ password })).toHaveBeenCalledWith()
  })

  it.each([
    ["7 characters", "a".repeat(7)],
    ["129 characters", "a".repeat(129)],
    ["an empty string", ""],
  ])("rejects %s with INVALID_DATA", (_name, password) => {
    const error = errorOf(runPassword({ password }))
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toEqual(MedusaError.Types.INVALID_DATA)
    expect(error.message).toEqual(
      "Password must be between 8 and 128 characters",
    )
  })

  it("counts code points, as the storefront does, not UTF-16 units", () => {
    // 4 emoji are 8 UTF-16 units but 4 characters.
    expect(errorOf(runPassword({ password: "😀".repeat(4) })).type).toEqual(
      MedusaError.Types.INVALID_DATA,
    )
    expect(runPassword({ password: "😀".repeat(8) })).toHaveBeenCalledWith()
    // 128 emoji are 256 units but still within the limit.
    expect(runPassword({ password: "😀".repeat(128) })).toHaveBeenCalledWith()
  })

  it.each([
    ["a number", { password: 12345678 }],
    ["a missing password", {}],
    ["a missing body", undefined],
  ])("rejects %s", (_name, body) => {
    expect(errorOf(runPassword(body)).type).toEqual(
      MedusaError.Types.INVALID_DATA,
    )
  })
})

const runAddresses = async (count: number) => {
  const graph = jest.fn().mockResolvedValue({
    data: [{ addresses: Array.from({ length: count }, (_, i) => ({ id: i })) }],
  })
  const req = {
    auth_context: { actor_id: "cus_1" },
    scope: { resolve: () => ({ graph }) },
  }
  const next = jest.fn()
  await limitAddresses(req as never, {} as never, next)
  return { next, graph }
}

describe("limitAddresses (ADR 0004 point 9, M9)", () => {
  it("allows up to 10 addresses", async () => {
    expect(MAX_ADDRESSES).toEqual(10)
    const { next, graph } = await runAddresses(9)
    expect(next).toHaveBeenCalledWith()
    expect(graph).toHaveBeenCalledWith({
      entity: "customer",
      fields: ["addresses.id"],
      filters: { id: "cus_1" },
    })
  })

  it("rejects the 11th address with INVALID_DATA", async () => {
    const { next } = await runAddresses(10)
    const error = errorOf(next)
    expect(error.type).toEqual(MedusaError.Types.INVALID_DATA)
    expect(error.message).toEqual("A customer can have at most 10 addresses")
  })

  it("lets core answer when there is no authenticated customer", async () => {
    const next = jest.fn()
    await limitAddresses(
      { auth_context: undefined } as never,
      {} as never,
      next,
    )
    expect(next).toHaveBeenCalledWith()
  })
})

describe("accountLimitRoutes", () => {
  it("covers register, update and addresses", () => {
    expect(accountLimitRoutes.map((r) => r.matcher)).toEqual([
      "/auth/customer/emailpass/register",
      "/auth/customer/emailpass/update",
      "/store/customers/me/addresses",
    ])
  })
})
