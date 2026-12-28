import { MedusaError, Modules } from "@medusajs/framework/utils"
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import {
  acquireLockStep,
  createRemoteLinkStep,
  releaseLockStep,
} from "@medusajs/medusa/core-flows"
import { SUNAT_BILLING_MODULE } from "../../modules/sunat-billing"
import type { ReceiptInput } from "../../modules/sunat-billing/domain/receipt"
import type SunatBillingModuleService from "../../modules/sunat-billing/service"
import type { ReceiptRequestRow } from "../../modules/sunat-billing/service"
import { cartWithReceipt } from "./read-cart-receipt"

export type UpsertCartReceiptInput = {
  cart_id: string
  receipt: ReceiptInput
}

/** The cart's request, if any, of a cart that can still change. */
export const readOpenCartReceiptStep = createStep(
  "read-open-cart-receipt",
  async (cartId: string, { container }) => {
    const cart = await cartWithReceipt(container, cartId)
    if (cart.completed_at) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "The cart is already completed",
      )
    }
    return new StepResponse({ request: cart.receipt_request ?? null })
  },
)

type Undo = { created: string } | { previous: ReceiptRequestRow }

export const upsertReceiptRequestStep = createStep(
  "upsert-receipt-request",
  async (
    input: { request: ReceiptRequestRow | null; receipt: ReceiptInput },
    { container },
  ) => {
    const billing =
      container.resolve<SunatBillingModuleService>(SUNAT_BILLING_MODULE)
    const { request } = input
    const saved = await billing.upsertReceiptRequest(
      request?.id ?? null,
      input.receipt,
    )
    const undo: Undo = request ? { previous: request } : { created: saved.id }
    return new StepResponse({ id: saved.id, created: !request }, undo)
  },
  async (undo: Undo | undefined, { container }) => {
    if (!undo) {
      return
    }
    const billing =
      container.resolve<SunatBillingModuleService>(SUNAT_BILLING_MODULE)
    if ("created" in undo) {
      await billing.deleteReceiptRequests(undo.created)
    } else {
      const { previous } = undo
      await billing.updateReceiptRequests({
        id: previous.id,
        type: previous.type,
        document_type: previous.document_type,
        document_number: previous.document_number,
        customer_name: previous.customer_name,
        fiscal_address: previous.fiscal_address,
      })
    }
  },
)

/**
 * One checkout step of the cart's receipt. It holds the lock core's cart
 * workflows and `completeCartWorkflow` take, keyed by the cart id, so a change
 * cannot interleave with completion or with another first post.
 */
export const upsertCartReceiptWorkflow = createWorkflow(
  "upsert-cart-receipt",
  (input: UpsertCartReceiptInput) => {
    // A completion can hold the lock while it charges; wait as long as core
    // does before it gives up.
    acquireLockStep({ key: input.cart_id, timeout: 30, ttl: 30 })

    const { request } = readOpenCartReceiptStep(input.cart_id)
    const saved = upsertReceiptRequestStep({ request, receipt: input.receipt })

    // `createRemoteLinkStep` with an empty list does nothing.
    const links = transform({ input, saved }, ({ input, saved }) =>
      saved.created
        ? [
            {
              [Modules.CART]: { cart_id: input.cart_id },
              [SUNAT_BILLING_MODULE]: { receipt_request_id: saved.id },
            },
          ]
        : [],
    )
    createRemoteLinkStep(links)

    releaseLockStep({ key: input.cart_id })

    return new WorkflowResponse(saved)
  },
)
