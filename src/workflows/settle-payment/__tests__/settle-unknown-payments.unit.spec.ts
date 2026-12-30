import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { deletePaymentSessionsWorkflow } from "@medusajs/medusa/core-flows"
import { sendAdminAlert } from "../../../lib/admin-alert"
import { sendCustomerEmail } from "../../../lib/customer-email"
import { searchCheckoutCharge } from "../../../modules/culqi-payment/charge-search"
import { settleUnknownPayments } from "../run"

jest.mock("@medusajs/medusa/core-flows", () => ({
  deletePaymentSessionsWorkflow: jest.fn(),
}))
jest.mock("../../../lib/admin-alert", () => ({ sendAdminAlert: jest.fn() }))
jest.mock("../../../lib/customer-email", () => ({
  sendCustomerEmail: jest.fn(),
}))
jest.mock("../../../modules/culqi-payment/charge-search", () => ({
  searchCheckoutCharge: jest.fn(),
}))

const MINUTE = 60_000
const NOW = Date.parse("2026-12-30T12:00:00Z")
// A real id: its creation time can be read from the id.
const COLLECTION = "pay_col_01J00000000000000000000000"

type World = {
  // biome-ignore lint/suspicious/noExplicitAny: loose rows.
  sessions: Record<string, any>
  // biome-ignore lint/suspicious/noExplicitAny: loose rows.
  cart: Record<string, any>
  orderOfCart: boolean
  orderOfCollection: boolean
}

let world: World
let sequence = 0
let locks: string[]
let busy: boolean

const env = { ...process.env }
const search = jest.mocked(searchCheckoutCharge)
const email = jest.mocked(sendCustomerEmail)
const alert = jest.mocked(sendAdminAlert)
const remove = jest.fn()
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }

const session = (data: object = {}, id = `payses_${++sequence}`) => {
  world.sessions[id] = {
    id,
    payment_collection_id: COLLECTION,
    updated_at: new Date(NOW - 20 * MINUTE),
    data: {
      charge_status: "unknown",
      amount_cents: 12990,
      currency_code: "pen",
      payment_collection_id: COLLECTION,
      attempted_at: NOW - 16 * MINUTE,
      client: { email: "typed@example.com" },
      ...data,
    },
  }
  return id
}

// biome-ignore lint/suspicious/noExplicitAny: a query.graph stand-in.
const graph = jest.fn(async ({ entity, filters, pagination }: any) => {
  if (entity === "payment_session") {
    const all = Object.values(world.sessions).filter(
      (row) => !filters.id || row.id === filters.id,
    )
    const skip = pagination?.skip ?? 0
    return {
      data: structuredClone(
        all.slice(skip, skip + (pagination?.take ?? all.length)),
      ),
    }
  }
  if (entity === "cart_payment_collection") {
    return { data: [{ cart_id: world.cart.id }] }
  }
  if (entity === "cart") return { data: [{ ...world.cart }] }
  if (entity === "order_cart") {
    return { data: world.orderOfCart ? [{ order_id: "order_1" }] : [] }
  }
  return { data: world.orderOfCollection ? [{ order_id: "order_1" }] : [] }
})

const locking = {
  execute: jest.fn(async (key: string, job: () => Promise<unknown>) => {
    if (busy) throw new Error("Timed-out acquiring lock.")
    locks.push(`+${key}`)
    try {
      return await job()
    } finally {
      locks.push(`-${key}`)
    }
  }),
}

const container = {
  resolve: (key: string) =>
    ({
      [ContainerRegistrationKeys.QUERY]: { graph },
      [ContainerRegistrationKeys.LOGGER]: logger,
      [Modules.LOCKING]: locking,
    })[key],
} as unknown as MedusaContainer

const run = (now = NOW) => settleUnknownPayments(container, { now })
const templates = () => email.mock.calls.map(([, sent]) => sent.template)
const alerts = () => alert.mock.calls.map(([, sent]) => sent.text)

beforeEach(() => {
  jest.clearAllMocks()
  process.env.CULQI_SECRET_KEY = "sk_test_simulated"
  process.env.CULQI_API_URL = "http://127.0.0.1:1"
  world = {
    sessions: {},
    cart: { id: "cart_1", email: "ana@example.com", completed_at: null },
    orderOfCart: false,
    orderOfCollection: false,
  }
  locks = []
  busy = false
  search.mockResolvedValue({ kind: "none" })
  remove.mockImplementation(async ({ input }) => {
    locks.push("delete")
    for (const id of input.ids) delete world.sessions[id]
  })
  jest
    .mocked(deletePaymentSessionsWorkflow)
    .mockReturnValue({ run: remove } as never)
})
afterAll(() => {
  process.env = env
})

describe("which sessions are settled", () => {
  it("does nothing without Culqi configured", async () => {
    delete process.env.CULQI_SECRET_KEY
    session()

    await run()

    expect(graph).not.toHaveBeenCalled()
  })

  it("reads the Culqi sessions of the last 30 days that can hold unknown", async () => {
    await run()

    expect(graph.mock.calls[0][0]).toMatchObject({
      entity: "payment_session",
      filters: {
        provider_id: "pp_culqi_culqi",
        status: ["pending", "error", "requires_more"],
        created_at: { $gte: new Date(NOW - 30 * 24 * 60 * MINUTE) },
      },
    })
  })

  it("reads every page", async () => {
    const ids = Array.from({ length: 150 }, () => session())

    await run()

    expect(remove).toHaveBeenCalledTimes(ids.length)
  })

  it("leaves a session that is not unknown", async () => {
    session({ charge_status: "declined" })

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(email).not.toHaveBeenCalled()
    expect(locks).toEqual([])
  })

  it.each([
    ["a completed cart", () => (world.cart.completed_at = new Date())],
    ["a cart with an order", () => (world.orderOfCart = true)],
    ["a collection with an order", () => (world.orderOfCollection = true)],
    ["no cart", () => (world.cart.id = undefined)],
  ])("leaves the session of %s", async (_name, arrange) => {
    session()
    arrange()

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(email).not.toHaveBeenCalled()
  })

  it("leaves it for the next run when the cart lock is taken", async () => {
    session()
    busy = true

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(email).not.toHaveBeenCalled()
  })

  it("says in the log why the lock was not taken", async () => {
    const id = session()
    busy = true

    await run()

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(id))
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("Timed-out acquiring lock."),
    )
  })

  it("says nothing of a payment that a waiting completion then settled", async () => {
    session()
    search.mockResolvedValue({ kind: "unknown", reason: "several_charges" })
    locking.execute.mockImplementationOnce(async (_key, job) => {
      const outcome = await job()
      world.cart.completed_at = new Date()
      return outcome
    })

    await run()

    expect(email).not.toHaveBeenCalled()
    expect(alert).not.toHaveBeenCalled()
  })

  it("reads again inside the lock", async () => {
    const id = session()
    locking.execute.mockImplementationOnce(async (_key, job) => {
      world.sessions[id].data.charge_status = "captured"
      return job()
    })

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it("goes on after a session that fails", async () => {
    session()
    session()
    search.mockRejectedValueOnce(new Error("boom"))

    await run()

    expect(remove).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("settle_unknown_payment_failed"),
    )
  })
})

describe("the age", () => {
  it.each([
    ["attempted_at", { attempted_at: NOW - 14 * MINUTE }],
    ["unknown_since", { attempted_at: null, unknown_since: NOW - 14 * MINUTE }],
    [
      "attempted_at over an older unknown_since",
      { attempted_at: NOW - MINUTE * 14, unknown_since: NOW - 40 * MINUTE },
    ],
  ])("settles nothing below 15 minutes of %s", async (_name, data) => {
    session(data)

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it("counts from the last update without either time", async () => {
    const id = session({ attempted_at: null })
    world.sessions[id].updated_at = new Date(NOW - 14 * MINUTE)

    await run()
    expect(remove).not.toHaveBeenCalled()

    world.sessions[id].updated_at = new Date(NOW - 15 * MINUTE)
    await run()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe("settling", () => {
  it("searches as authorize does, then deletes inside the cart lock", async () => {
    const id = session({
      unknown_since: NOW - 17 * MINUTE,
      denied_charge_ids: ["chr_denied"],
    })

    await run()

    expect(search.mock.calls[0][1]).toEqual({
      email: "typed@example.com",
      sessionId: id,
      paymentCollectionId: COLLECTION,
      amountCents: 12990,
      currency: "pen",
      unknownSince: NOW - 17 * MINUTE,
      deniedChargeIds: ["chr_denied"],
    })
    expect(remove).toHaveBeenCalledWith({ input: { ids: [id] } })
    expect(locks).toEqual(["+cart_1", "delete", "-cart_1"])
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringMatching(
        /^payment_session_settled \{.*"amount_cents":12990/,
      ),
    )
    expect(logger.info.mock.calls.join()).not.toContain("@")
    expect(alert).not.toHaveBeenCalled()
  })

  it("emails the cart's address that it was settled, and only that", async () => {
    const id = session()

    await run()

    expect(templates()).toEqual(["payment-settled"])
    expect(email.mock.calls[0][1]).toMatchObject({
      to: "ana@example.com",
      idempotency_key: `payment-settled/${id}`,
      resource_id: id,
      resource_type: "payment_session",
      data: {},
    })
  })

  it.each([
    ["sent a new charge", { attempted_at: NOW }],
    ["ended it", { charge_status: "captured" }],
    ["got a charge id", { charge_id: "chr_late" }],
  ])("keeps a session that, during the search, %s", async (_name, patch) => {
    const id = session()
    search.mockImplementationOnce(async () => {
      Object.assign(world.sessions[id].data, patch)
      return { kind: "none" }
    })

    await run()

    expect(remove).not.toHaveBeenCalled()
  })

  it("keeps the settlement and alerts when the email fails", async () => {
    const id = session()
    email.mockRejectedValueOnce(new Error("ana@example.com bounced"))

    await run()

    expect(world.sessions[id]).toBeUndefined()
    expect(alerts()).toEqual([expect.stringContaining(id)])
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("payment_email_not_sent"),
    )
    expect(logger.error.mock.calls.join()).not.toContain("@")
  })
})

describe("what only the owner can settle", () => {
  it.each([
    [{ kind: "adopt", charge: { id: "chr_found", amount: 12990 } }],
    [{ kind: "unknown", reason: "several_charges" }],
    [{ kind: "unknown", reason: "amount_mismatch" }],
    [{ kind: "unknown", reason: "incomplete_search" }],
  ])("changes nothing and alerts once (%j)", async (result) => {
    const id = session()
    search.mockResolvedValue(result as never)

    await run()
    await run(NOW + 5 * MINUTE)

    expect(remove).not.toHaveBeenCalled()
    expect(alerts()).toEqual([expect.stringContaining(id)])
    expect(templates()).not.toContain("payment-settled")
  })

  it("never searches nor deletes a session with a charge id", async () => {
    session({ charge_id: "chr_wrong" })

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(alerts()).toEqual([expect.stringContaining("chr_wrong")])
  })

  it.each([
    ["no amount", { amount_cents: null }],
    ["no currency", { currency_code: null }],
  ])("never settles what it cannot search (%s)", async (_name, data) => {
    session(data)

    await run()

    expect(search).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(alert).toHaveBeenCalledTimes(1)
  })

  it("never settles when the collection's creation cannot be read", async () => {
    const id = session({ payment_collection_id: "pay_col_1" })
    world.sessions[id].payment_collection_id = "pay_col_1"

    await run()

    expect(remove).not.toHaveBeenCalled()
    expect(alert).toHaveBeenCalledTimes(1)
  })

  it("alerts a failing search only when it lasts an hour", async () => {
    session()
    search.mockResolvedValue({ kind: "failed", reason: "timeout" })

    await run()
    await run(NOW + 55 * MINUTE)
    expect(alert).not.toHaveBeenCalled()

    await run(NOW + 60 * MINUTE)
    await run(NOW + 65 * MINUTE)

    expect(alert).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledTimes(4)
    expect(remove).not.toHaveBeenCalled()
  })

  it("starts the hour again after a search that worked", async () => {
    session()
    search
      .mockResolvedValueOnce({ kind: "failed", reason: "timeout" })
      .mockResolvedValueOnce({ kind: "unknown", reason: "several_charges" })
      .mockResolvedValue({ kind: "failed", reason: "timeout" })

    await run()
    await run(NOW + 5 * MINUTE)
    alert.mockClear()
    await run(NOW + 61 * MINUTE)

    expect(alert).not.toHaveBeenCalled()
  })
})

describe("the pending email", () => {
  it("waits for 2 minutes of age", async () => {
    session({ attempted_at: NOW - MINUTE })

    await run()
    expect(email).not.toHaveBeenCalled()

    await run(NOW + MINUTE)
    expect(templates()).toEqual(["payment-pending"])
  })

  it("is keyed by the session, so it goes once", async () => {
    const id = session({ attempted_at: NOW - 3 * MINUTE })

    await run()

    expect(email.mock.calls[0][1]).toMatchObject({
      to: "ana@example.com",
      idempotency_key: `payment-pending/${id}`,
      data: {},
    })
  })

  it("is not sent without the cart's email", async () => {
    session({ attempted_at: NOW - 3 * MINUTE })
    world.cart.email = null

    await run()

    expect(email).not.toHaveBeenCalled()
  })

  it("is only logged when it fails: the next run sends it", async () => {
    session({ attempted_at: NOW - 3 * MINUTE })
    email.mockRejectedValueOnce(new Error("down"))

    await run()
    await run()

    expect(email).toHaveBeenCalledTimes(2)
    expect(alert).not.toHaveBeenCalled()
  })
})
