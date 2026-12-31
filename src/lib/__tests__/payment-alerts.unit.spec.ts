import type { MedusaContainer } from "@medusajs/framework/types"
import { sendAdminAlert } from "../admin-alert"
import { alertOncePerSession } from "../payment-alerts/alerts"
import {
  emailFailedAlert,
  foundChargeAlert,
  searchFailingAlert,
} from "../payment-alerts/message"

jest.mock("../admin-alert", () => ({ sendAdminAlert: jest.fn() }))

const logger = { error: jest.fn() }
const container = { resolve: () => logger } as unknown as MedusaContainer
const send = jest.mocked(sendAdminAlert)

beforeEach(() => jest.clearAllMocks())

describe("alertOncePerSession", () => {
  it("sends a key once per process", async () => {
    await alertOncePerSession(container, "a", "uno")
    await alertOncePerSession(container, "a", "dos")
    await alertOncePerSession(container, "b", "tres")

    expect(send.mock.calls.map(([, message]) => message.text)).toEqual([
      "uno",
      "tres",
    ])
  })

  it("tries again after a delivery that failed, and never throws", async () => {
    send.mockRejectedValueOnce(new Error("down"))

    await alertOncePerSession(container, "c", "uno")
    await alertOncePerSession(container, "c", "dos")

    expect(send).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})

describe("the messages", () => {
  const payment = { sessionId: "payses_1", amountCents: 12990 }

  it("name the session, the amount and the charge", () => {
    const text = foundChargeAlert({ ...payment, chargeId: "chr_1" })

    expect(text).toContain("payses_1")
    expect(text).toContain("S/ 129.90")
    expect(text).toContain("chr_1")
    expect(text).toContain("No se cambió nada")
  })

  it("do without what is not known", () => {
    for (const text of [
      foundChargeAlert({ sessionId: "payses_1" }),
      searchFailingAlert({ sessionId: "payses_1" }),
      emailFailedAlert(payment),
    ]) {
      expect(text).toContain("payses_1")
      expect(text).not.toContain("undefined")
    }
  })
})
