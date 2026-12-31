import type { MedusaContainer } from "@medusajs/framework/types"
import { settleUnknownPaymentsWorkflow } from "../../workflows/settle-payment/settle-unknown-payments"
import job, { config } from "../settle-unknown-payments"

jest.mock("../../workflows/settle-payment/settle-unknown-payments", () => ({
  settleUnknownPaymentsWorkflow: jest.fn(),
}))

const logger = { error: jest.fn() }
const container = { resolve: () => logger } as unknown as MedusaContainer
const run = jest.fn()
const env = { ...process.env }

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(settleUnknownPaymentsWorkflow).mockReturnValue({ run } as never)
  process.env.CULQI_SECRET_KEY = "sk_test_simulated"
  process.env.CULQI_API_URL = "http://127.0.0.1:1"
})
afterAll(() => {
  process.env = env
})

describe("the job that settles unknown payments", () => {
  it("runs every 5 minutes", async () => {
    await job(container)

    expect(config.schedule).toBe("*/5 * * * *")
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("does nothing without Culqi configured", async () => {
    delete process.env.CULQI_SECRET_KEY

    await job(container)

    expect(run).not.toHaveBeenCalled()
  })

  it("logs a run that failed instead of throwing", async () => {
    run.mockRejectedValueOnce(new Error("database down"))

    await expect(job(container)).resolves.toBeUndefined()

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("settle_unknown_payments_failed"),
    )
  })
})
