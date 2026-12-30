import { allowAgainIn } from "../../lib/throttle"
import canceled, {
  config as canceledConfig,
} from "../procurement-order-canceled"
import placed, { config as placedConfig } from "../procurement-order-placed"

const mockSend = jest.fn()
const mockOnce = jest.fn()
jest.mock("../../lib/admin-alert", () => ({
  sendAdminAlert: (...args: unknown[]) => mockSend(...args),
  alertOncePerHour: (...args: unknown[]) => mockOnce(...args),
}))

const mockCreate = jest.fn()
const mockCancel = jest.fn()
jest.mock("../../workflows/procurement/create-procurement-items", () => ({
  createProcurementItemsWorkflow: () => ({ run: mockCreate }),
}))
jest.mock("../../workflows/procurement/cancel-procurement-items", () => ({
  cancelProcurementItemsWorkflow: () => ({ run: mockCancel }),
}))

const mockFreeze = jest.fn()
jest.mock("../../workflows/shipping/freeze-delivery-estimate", () => ({
  freezeDeliveryEstimateWorkflow: () => ({ run: mockFreeze }),
}))

const graph = jest.fn()
const container = { resolve: () => ({ graph }) } as never
const args = { event: { data: { id: "order_1" } }, container } as never

const NUMBER = "MG-2026-000412"

beforeEach(() => {
  allowAgainIn("procurement-no-offer:order_1", 0)
  mockSend.mockReset().mockResolvedValue(undefined)
  mockOnce.mockReset()
  mockCreate.mockReset().mockResolvedValue({
    result: {
      order_number: NUMBER,
      unserved_lines: 0,
      missing_holiday_years: [],
    },
  })
  mockFreeze.mockReset().mockResolvedValue({
    result: { order_number: NUMBER, missing_holiday_years: [] },
  })
  mockCancel.mockReset().mockResolvedValue({
    result: { order_number: NUMBER, goods_coming: 0 },
  })
  graph.mockReset().mockResolvedValue({
    data: [{ display_id: 412, created_at: "2026-11-04T15:00:00.000Z" }],
  })
})

describe("order.placed subscriber for procurement", () => {
  it("creates the order's items and says nothing when all went well", async () => {
    await placed(args)

    expect(placedConfig.event).toBe("order.placed")
    expect(mockCreate).toHaveBeenCalledWith({ input: { order_id: "order_1" } })
    expect(mockSend).not.toHaveBeenCalled()
    expect(mockOnce).not.toHaveBeenCalled()
  })

  it("alerts the owner of the lines without an eligible offer", async () => {
    mockCreate.mockResolvedValue({
      result: {
        order_number: NUMBER,
        unserved_lines: 2,
        missing_holiday_years: [],
      },
    })

    await placed(args)

    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockSend).toHaveBeenCalledWith(container, {
      text: expect.stringContaining(`Pedido ${NUMBER}: 2 líneas`),
    })
  })

  it("alerts once when the holiday calendar misses a year", async () => {
    mockCreate.mockResolvedValue({
      result: {
        order_number: NUMBER,
        unserved_lines: 0,
        missing_holiday_years: ["2029"],
      },
    })

    await placed(args)

    expect(mockOnce).toHaveBeenCalledWith(
      container,
      "procurement-holidays:2029",
      expect.stringContaining("2029"),
    )
  })

  it("alerts once with the order number and throws when the workflow fails", async () => {
    mockCreate.mockRejectedValue(new Error("database down"))

    await expect(placed(args)).rejects.toThrow("database down")

    expect(mockOnce).toHaveBeenCalledWith(
      container,
      "procurement-placed:order_1",
      expect.stringContaining(`Pedido ${NUMBER}: falló`),
    )
  })

  it("names the order by id when its number cannot be read", async () => {
    mockCreate.mockRejectedValue(new Error("database down"))
    graph.mockRejectedValue(new Error("database down"))

    await expect(placed(args)).rejects.toThrow("database down")

    expect(mockOnce).toHaveBeenCalledWith(
      container,
      "procurement-placed:order_1",
      expect.stringContaining("Pedido order_1:"),
    )
  })

  it("throws when the no-offer alert cannot be delivered", async () => {
    mockCreate.mockResolvedValue({
      result: {
        order_number: NUMBER,
        unserved_lines: 1,
        missing_holiday_years: [],
      },
    })
    mockSend.mockRejectedValue(new Error("Telegram answered 500"))

    await expect(placed(args)).rejects.toThrow("Telegram answered 500")
  })
})

describe("order.placed subscriber, delivery estimate (S13.6, S13.7)", () => {
  it("freezes it after the items and their alerts", async () => {
    const steps: string[] = []
    mockCreate.mockImplementation(async () => {
      steps.push("items")
      return {
        result: {
          order_number: NUMBER,
          unserved_lines: 1,
          missing_holiday_years: [],
        },
      }
    })
    mockSend.mockImplementation(async () => {
      steps.push("alert")
    })
    mockFreeze.mockImplementation(async () => {
      steps.push("estimate")
      return {
        result: { order_number: NUMBER, missing_holiday_years: [] },
      }
    })

    await placed(args)

    expect(steps).toEqual(["items", "alert", "estimate"])
    expect(mockFreeze).toHaveBeenCalledWith({ input: { order_id: "order_1" } })
    expect(mockOnce).not.toHaveBeenCalled()
  })

  it("alerts once, without throwing, for a year without holidays", async () => {
    mockFreeze.mockResolvedValue({
      result: { order_number: NUMBER, missing_holiday_years: ["2029"] },
    })

    await placed(args)

    expect(mockOnce).toHaveBeenCalledTimes(1)
    expect(mockOnce).toHaveBeenCalledWith(
      container,
      "delivery-estimate-holidays:order_1",
      expect.stringContaining(`Pedido ${NUMBER}`),
    )
  })

  it("alerts and throws when it cannot be stored", async () => {
    mockCreate.mockResolvedValue({
      result: {
        order_number: NUMBER,
        unserved_lines: 1,
        missing_holiday_years: [],
      },
    })
    mockFreeze.mockRejectedValue(new Error("database down"))

    await expect(placed(args)).rejects.toThrow("database down")

    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockOnce).toHaveBeenCalledTimes(1)
    expect(mockOnce).toHaveBeenCalledWith(
      container,
      "delivery-estimate-failed:order_1",
      expect.stringContaining(`Pedido ${NUMBER}`),
    )
  })

  it("is frozen although the no-offer alert cannot be delivered", async () => {
    mockCreate.mockResolvedValue({
      result: {
        order_number: NUMBER,
        unserved_lines: 1,
        missing_holiday_years: [],
      },
    })
    mockSend.mockRejectedValue(new Error("Telegram down"))

    await expect(placed(args)).rejects.toThrow("Telegram down")

    expect(mockFreeze).toHaveBeenCalledTimes(1)
  })

  it("does not repeat a delivered no-offer alert on its redeliveries", async () => {
    mockCreate.mockResolvedValue({
      result: {
        order_number: NUMBER,
        unserved_lines: 1,
        missing_holiday_years: [],
      },
    })
    mockSend.mockRejectedValueOnce(new Error("Telegram down"))
    mockFreeze.mockRejectedValue(new Error("database down"))

    for (let delivery = 0; delivery < 3; delivery++) {
      await expect(placed(args)).rejects.toThrow()
    }

    // The first one failed, the second one arrived.
    expect(mockSend).toHaveBeenCalledTimes(2)
  })

  it("is left for the redelivery when the items fail", async () => {
    mockCreate.mockRejectedValue(new Error("database down"))

    await expect(placed(args)).rejects.toThrow("database down")

    expect(mockFreeze).not.toHaveBeenCalled()
  })
})

describe("order.canceled subscriber for procurement", () => {
  it("cancels the order's items quietly when nothing was bought", async () => {
    await canceled(args)

    expect(canceledConfig.event).toBe("order.canceled")
    expect(mockCancel).toHaveBeenCalledWith({ input: { order_id: "order_1" } })
    expect(mockSend).not.toHaveBeenCalled()
  })

  it("alerts the owner when bought goods are still coming", async () => {
    mockCancel.mockResolvedValue({
      result: { order_number: NUMBER, goods_coming: 1 },
    })

    await canceled(args)

    expect(mockSend).toHaveBeenCalledWith(container, {
      text: expect.stringContaining(`Pedido ${NUMBER} cancelado: 1 línea`),
    })
  })

  it("alerts once and throws when the workflow fails", async () => {
    mockCancel.mockRejectedValue(new Error("database down"))

    await expect(canceled(args)).rejects.toThrow("database down")

    expect(mockOnce).toHaveBeenCalledWith(
      container,
      "procurement-canceled:order_1",
      expect.stringContaining(`Pedido ${NUMBER} cancelado: falló`),
    )
  })
})
