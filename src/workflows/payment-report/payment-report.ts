import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { runPaymentReport } from "./run"

export type PaymentReportInput = {
  /** Epoch milliseconds; the current time when absent. */
  now?: number
}

export const sendPaymentReportStep = createStep(
  "send-payment-report",
  async (input: PaymentReportInput, { container }) => {
    await runPaymentReport(container, input)
    return new StepResponse(undefined)
  },
)

/** The daily payment report to the owner (ADR 0009, M20 and M21). */
export const paymentReportWorkflow = createWorkflow(
  "payment-report",
  (input: PaymentReportInput) => {
    sendPaymentReportStep(input)
    return new WorkflowResponse(undefined)
  },
)
