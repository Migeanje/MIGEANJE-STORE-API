import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { settleUnknownPayments } from "./run"

const settleUnknownPaymentsStep = createStep(
  "settle-unknown-payments",
  async (_input: undefined, { container }) => {
    await settleUnknownPayments(container)
    return new StepResponse(undefined)
  },
)

export const settleUnknownPaymentsWorkflow = createWorkflow(
  "settle-unknown-payments",
  () => {
    settleUnknownPaymentsStep()
    return new WorkflowResponse(undefined)
  },
)
