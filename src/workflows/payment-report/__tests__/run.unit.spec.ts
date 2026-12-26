import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  type CulqiSimulator,
  startCulqiServer,
} from "../../../../integration-tests/support/culqi-server"
import dailyPaymentReport, { config } from "../../../jobs/daily-payment-report"
import { REPORT_CRON } from "../../../lib/payment-report/schedule"
import { runPaymentReport } from "../run"

const mockSend = jest.fn()
jest.mock("../../../lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockSend(...args),
}))

const mockRun = jest.fn()
jest.mock("../payment-report", () => ({
  paymentReportWorkflow: () => ({ run: mockRun }),
}))

const PORT = 47915
const HOUR = 3_600_000
const NAMES = ["CULQI_SECRET_KEY", "CULQI_API_URL", "CULQI_LIVE_ENABLED"]
const PERSONAL = ["ana@example.com", "Quispe", "987654321", "Av. Arequipa"]

type Args = {
  entity: string
  filters: Record<string, unknown>
  pagination?: { skip: number; take: number }
}

describe("runPaymentReport", () => {
  let culqi: CulqiSimulator
  const previous = Object.fromEntries(
    NAMES.map((name) => [name, process.env[name]]),
  )
  const now = Date.now()
  const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() }
  const store = {
    collections: [] as Record<string, unknown>[],
    sessions: [] as Record<string, unknown>[],
    links: [] as Record<string, unknown>[],
    orders: [] as Record<string, unknown>[],
    payments: [] as Record<string, unknown>[],
  }
  const asked: Args[] = []
  let failing: string | undefined

  const rows = ({ entity, filters, pagination }: Args) => {
    const among = (list: Record<string, unknown>[], key: string) =>
      list.filter((row) =>
        (filters[key] as string[]).includes(String(row[key])),
      )
    if (entity === "payment") {
      const { $gte } = filters.created_at as { $gte: Date }
      const all = store.payments.filter(
        (row) =>
          row.provider_id === filters.provider_id &&
          new Date(row.created_at as string) >= $gte,
      )
      const { skip = 0, take = all.length } = pagination ?? {}
      return all.slice(skip, skip + take)
    }
    if (entity === "payment_collection") return among(store.collections, "id")
    if (entity === "payment_session") return among(store.sessions, "id")
    if (entity === "order_payment_collection") {
      return among(store.links, "payment_collection_id")
    }
    if (filters.id) return among(store.orders, "id")
    const canceled = store.orders.filter((order) => order.canceled_at)
    const { skip = 0, take = canceled.length } = pagination ?? {}
    return canceled.slice(skip, skip + take)
  }

  const query = {
    graph: async (args: Args) => {
      asked.push(args)
      if (failing === args.entity) throw new Error("database is down")
      return { data: rows(args) }
    },
  }
  const container = {
    resolve: (key: string) =>
      key === ContainerRegistrationKeys.QUERY ? query : logger,
  } as never

  const payment = (chargeId: string) => ({
    payments: [{ data: { charge_id: chargeId } }],
  })

  /** A payment the store recorded, `pp_culqi_culqi` unless said. */
  const record = (
    chargeId: string,
    {
      at = now - HOUR,
      collection = "pay_col_none",
      provider = "pp_culqi_culqi",
    } = {},
  ) => {
    store.payments.push({
      id: `pay_${store.payments.length}`,
      provider_id: provider,
      created_at: new Date(at).toISOString(),
      currency_code: "pen",
      payment_collection_id: collection,
      data: { charge_id: chargeId, amount_cents: 10000 },
    })
  }

  /** A charge, its checkout and, unless told not to, its order. */
  const checkout = (
    name: string,
    {
      paidBy,
      order = true,
      canceled = false,
      at = now - HOUR,
    }: {
      paidBy?: string
      order?: boolean
      canceled?: boolean
      at?: number
    } = {},
  ) => {
    const charge = culqi.addCharge({
      at,
      metadata: {
        medusa_session_id: `payses_${name}`,
        medusa_payment_collection_id: `pay_col_${name}`,
      },
    })
    const paid = paidBy ?? charge.id
    if (paidBy) culqi.addCharge({ ...charge, at, id: paidBy })
    if (order) record(paid, { at, collection: `pay_col_${name}` })
    store.collections.push({ id: `pay_col_${name}`, ...payment(paid) })
    if (order) {
      store.links.push({
        order_id: `order_${name}`,
        payment_collection_id: `pay_col_${name}`,
      })
      store.orders.push({
        id: `order_${name}`,
        display_id: store.orders.length + 1,
        created_at: new Date(at).toISOString(),
        canceled_at: canceled ? new Date(now - HOUR / 2).toISOString() : null,
        email: PERSONAL[0],
        payment_collections: [{ payments: [] }, payment(paid)],
      })
    }
    return charge
  }

  const sent = async () => {
    await runPaymentReport(container, { now })
    expect(mockSend).toHaveBeenCalledTimes(1)
    return mockSend.mock.calls[0][1].text as string
  }

  beforeAll(async () => {
    culqi = await startCulqiServer({ port: PORT })
  })
  beforeEach(() => {
    culqi.reset()
    mockSend.mockReset()
    for (const list of Object.values(store)) list.length = 0
    asked.length = 0
    failing = undefined
    for (const fn of Object.values(logger)) fn.mockReset()
    process.env.CULQI_SECRET_KEY = culqi.secretKey
    process.env.CULQI_API_URL = culqi.baseUrl
    delete process.env.CULQI_LIVE_ENABLED
  })
  afterAll(async () => {
    await culqi.close()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it("sends all is well with the matched count", async () => {
    checkout("a")
    checkout("b")
    const text = await sent()
    expect(text).toContain("todo en orden")
    expect(text).toContain("2 cobros")
  })

  it("sends it also with no charges at all", async () => {
    expect(await sent()).toContain("0 cobros")
  })

  it("lists every problem without any personal data", async () => {
    const duplicate = checkout("dup", { paidBy: "chr_test_other" })
    const orphan = checkout("orphan", { order: false })
    const canceled = checkout("canceled", {
      canceled: true,
      at: now - 100 * HOUR,
    })
    culqi.addRefund({
      at: now - HOUR,
      charge_id: canceled.id,
      amount: 1000,
      status: "Pendiente",
    })

    const text = await sent()

    expect(text).toContain("Cobro doble")
    expect(text).toContain(duplicate.id)
    expect(text).toContain("Cobro sin pedido")
    expect(text).toContain(orphan.id)
    expect(text).toContain("Pedido cancelado sin devolver todo")
    expect(text).toContain("no pidas otra")
    expect(text).toMatch(/MG-\d{4}-000002/)
    for (const personal of PERSONAL) expect(text).not.toContain(personal)
    expect(culqi.requests.every((r) => r.method === "GET")).toBe(true)
  })

  it("finds the checkout by its session when the collection is unknown", async () => {
    const charge = culqi.addCharge({
      at: now - HOUR,
      metadata: { medusa_session_id: "payses_only" },
    })
    store.sessions.push({
      id: "payses_only",
      payment_collection_id: "pay_col_only",
    })
    store.collections.push({ id: "pay_col_only", payments: [] })
    const text = await sent()
    expect(text).toContain("Cobro sin pedido")
    expect(text).toContain(charge.id)
  })

  it("is incomplete, and still lists the charges, when Medusa fails", async () => {
    const charge = checkout("a")
    failing = "payment_collection"
    const text = await sent()
    expect(text).toMatch(/^(🟠|🔴) REPORTE INCOMPLETO.*pedidos de la tienda/)
    expect(text).toContain(charge.id)
    expect(text).not.toContain("todo en orden")
    expect(logger.error).toHaveBeenCalled()
  })

  it("is incomplete when the canceled orders cannot be read", async () => {
    failing = "order"
    expect(await sent()).toMatch(
      /^(🟠|🔴) REPORTE INCOMPLETO.*pedidos de la tienda/,
    )
  })

  it("is incomplete when Culqi fails on the charges", async () => {
    culqi.script("listCharges", { status: 503 })
    expect(await sent()).toMatch(/^(🟠|🔴) REPORTE INCOMPLETO.*cobros de Culqi/)
  })

  it("is incomplete when Culqi fails on the refunds, and still lists", async () => {
    const charge = checkout("orphan", { order: false })
    culqi.script("listRefunds", { status: 503 })
    const text = await sent()
    expect(text).toMatch(/^(🟠|🔴) REPORTE INCOMPLETO.*devoluciones de Culqi/)
    expect(text).toContain(charge.id)
  })

  it("reads canceled orders in pages, of the last 30 days", async () => {
    for (let index = 0; index < 120; index++) {
      store.orders.push({
        id: `order_${index}`,
        display_id: index + 1,
        created_at: new Date(now).toISOString(),
        canceled_at: new Date(now).toISOString(),
        payment_collections: [],
      })
    }
    await sent()
    const pages = asked.filter(
      (args) => args.entity === "order" && args.pagination,
    )
    expect(pages.map((args) => args.pagination?.skip)).toEqual([0, 50, 100])
    expect(pages[0].filters).toEqual({
      canceled_at: { $gte: new Date(now - 30 * 24 * HOUR) },
    })
  })

  it("never loads an order that no charge or cancel points to", async () => {
    await sent()
    expect(
      asked.map(({ entity, filters }) => [entity, Object.keys(filters)]),
    ).toEqual([
      ["order", ["canceled_at"]],
      ["payment", ["provider_id", "created_at"]],
    ])
  })

  describe("the store's payments against Culqi", () => {
    /** An order whose payment holds `chargeId`; no charge at Culqi. */
    const paidOrder = (chargeId: string, at = now - HOUR) => {
      const number = store.orders.length + 1
      const collection = `pay_col_paid_${number}`
      store.collections.push({ id: collection, ...payment(chargeId) })
      store.links.push({
        order_id: `order_paid_${number}`,
        payment_collection_id: collection,
      })
      store.orders.push({
        id: `order_paid_${number}`,
        display_id: number,
        created_at: new Date(at).toISOString(),
        canceled_at: null,
        payment_collections: [payment(chargeId)],
      })
      record(chargeId, { at, collection })
    }

    it("never says all is well with another account's empty list", async () => {
      paidOrder("chr_test_a")
      paidOrder("chr_test_b")
      const text = await sent()
      expect(text).not.toContain("todo en orden")
      expect(text).toContain("2 cosas por revisar")
      expect(text).toContain("Pedido pagado sin cobro en Culqi")
      expect(text).toContain("chr_test_a · S/ 100.00")
      expect(text).toMatch(/MG-\d{4}-000002/)
    })

    it("accepts a charge found only by its id", async () => {
      const charge = checkout("a")
      culqi.script("listCharges", {
        rawBody: JSON.stringify({ data: [], paging: {} }),
        status: 200,
      })
      const text = await sent()
      expect(text).toContain("todo en orden")
      expect(text).toContain("1 cobro ")
      expect(culqi.requests.map((r) => r.path)).toContain(
        `/v2/charges/${charge.id}`,
      )
    })

    it("lists a paid order whose charge is denied", async () => {
      const charge = culqi.addCharge({
        at: now - HOUR,
        capture: false,
        outcome: { type: "x", code: "card_declined" },
      })
      paidOrder(charge.id)
      const text = await sent()
      expect(text).toContain("Pedido pagado sin cobro en Culqi")
      expect(text).toContain(charge.id)
    })

    it("is incomplete on a 401 by id, and accuses no order", async () => {
      paidOrder("chr_test_a")
      culqi.script("getCharge", { status: 401 })
      const text = await sent()
      expect(text).toMatch(
        /^(🟠|🔴) REPORTE INCOMPLETO.*no pude consultar en Culqi/,
      )
      expect(text).not.toContain("sin cobro en Culqi")
    })

    it("matches a charge without metadata by its id and warns", async () => {
      const charge = culqi.addCharge({ at: now - HOUR, metadata: {} })
      paidOrder(charge.id)
      const text = await sent()
      expect(text).toContain("1 cobro de las últimas 48 horas")
      expect(text).toContain("(metadata) en 1 cobro;")
      expect(text).not.toContain("Sin datos de la tienda")
      expect(text).not.toContain("Cobro sin")
    })

    it("accepts a charge just outside the window of its payment", async () => {
      const charge = culqi.addCharge({
        at: now - 48 * HOUR - 1000,
        metadata: { medusa_session_id: "payses_edge" },
      })
      paidOrder(charge.id, now - 48 * HOUR + 1000)
      const text = await sent()
      expect(text).toContain("todo en orden")
      expect(text).toContain("0 cobros")
    })

    it("accepts a payment made seconds ago", async () => {
      checkout("a", { at: now - 5000 })
      const text = await sent()
      expect(text).toContain("todo en orden")
      expect(text).toContain("menos de 30 minutos: 1")
    })

    it("lists a payment made seconds ago without any charge", async () => {
      paidOrder("chr_test_a", now - 5000)
      expect(await sent()).toContain("Pedido pagado sin cobro en Culqi")
    })

    it("reads only Culqi payments of the last 48 hours, in pages", async () => {
      record("chr_test_old", { at: now - 48 * HOUR - 1000 })
      record("chr_test_other", { provider: "pp_system_default" })
      for (let index = 0; index < 60; index++) checkout(`page_${index}`)
      const text = await sent()
      expect(text).toContain("todo en orden")
      const pages = asked.filter((args) => args.entity === "payment")
      expect(pages.map((args) => args.pagination?.skip)).toEqual([0, 50])
      expect(pages[0].filters).toEqual({
        provider_id: "pp_culqi_culqi",
        created_at: { $gte: new Date(now - 48 * HOUR) },
      })
    })

    it("says when there are more payments than it reads", async () => {
      const charge = culqi.addCharge({ at: now - HOUR })
      for (let index = 0; index < 1000; index++) record(charge.id)
      expect(await sent()).toMatch(
        /^(🟠|🔴) REPORTE INCOMPLETO.*más pagos en la tienda/,
      )
    })

    it("is incomplete when the payments cannot be read", async () => {
      failing = "payment"
      const text = await sent()
      expect(text).toMatch(
        /^(🟠|🔴) REPORTE INCOMPLETO.*no pude leer los pagos de la tienda/,
      )
      expect(logger.error).toHaveBeenCalled()
    })
  })

  it("logs an error and throws when the message cannot be sent", async () => {
    mockSend.mockRejectedValue(new Error("Telegram is down"))
    await expect(runPaymentReport(container, { now })).rejects.toThrow(
      "Telegram is down",
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("payment_report_not_sent"),
    )
  })

  it("still says something when building the report breaks", async () => {
    const broken = {
      resolve: (key: string) => {
        if (key === ContainerRegistrationKeys.QUERY) throw new Error("no query")
        return logger
      },
    } as never
    await runPaymentReport(broken, { now })
    expect(mockSend.mock.calls[0][1].text).toMatch(
      /^🔴 REPORTE INCOMPLETO.*no pude armar el reporte/,
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("payment_report_failed"),
    )
  })

  describe("the job", () => {
    beforeEach(() => mockRun.mockReset().mockResolvedValue(undefined))

    const run = (time: string) =>
      dailyPaymentReport(container, { scheduledFor: new Date(time) })

    it("ticks on the schedule that was proven to hit 09:00 Lima", () => {
      expect(config.schedule).toBe(REPORT_CRON)
    })

    it("tries again on the next ticks when Telegram fails, then stops", async () => {
      mockRun.mockRejectedValueOnce(new Error("Telegram is down"))
      await run("2026-12-10T14:00:00.000Z")
      await run("2026-12-10T14:15:00.000Z")
      await run("2026-12-10T14:30:00.000Z")
      expect(mockRun).toHaveBeenCalledTimes(2)
    })

    it("gives up after four retries, until the next day", async () => {
      mockRun.mockRejectedValue(new Error("Telegram is down"))
      for (const time of [
        "14:00",
        "14:15",
        "14:30",
        "14:45",
        "15:00",
        "15:15",
      ]) {
        await run(`2026-12-11T${time}:00.000Z`)
      }
      expect(mockRun).toHaveBeenCalledTimes(5)
      await run("2026-12-12T14:00:00.000Z")
      expect(mockRun).toHaveBeenCalledTimes(6)
      mockRun.mockReset().mockResolvedValue(undefined)
      await run("2026-12-12T14:15:00.000Z")
    })

    it("does nothing outside 09:00 Lima", async () => {
      await run("2026-12-25T09:00:00.000Z")
      expect(mockSend).not.toHaveBeenCalled()
      expect(culqi.requests).toEqual([])
      expect(logger.info).not.toHaveBeenCalled()
    })

    it("starts one report per day even when a tick runs twice", async () => {
      delete process.env.CULQI_SECRET_KEY
      await run("2026-12-20T13:59:59.999Z")
      await run("2026-12-20T14:00:00.000Z")
      expect(logger.info).toHaveBeenCalledTimes(1)
      await run("2026-12-21T14:00:00.000Z")
      expect(logger.info).toHaveBeenCalledTimes(2)
    })

    it("logs one line and sends nothing without Culqi", async () => {
      delete process.env.CULQI_SECRET_KEY
      await run("2026-12-25T14:00:00.000Z")
      expect(mockSend).not.toHaveBeenCalled()
      expect(logger.info).toHaveBeenCalledTimes(1)
    })
  })
})
