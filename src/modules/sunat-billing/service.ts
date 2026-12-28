import { MedusaError, MedusaService } from "@medusajs/framework/utils"
import { SunatBillingRuleError } from "./domain/errors"
import {
  assertReceiptReady,
  nextReceipt,
  type ReceiptFields,
  type ReceiptInput,
  type ReceiptType,
} from "./domain/receipt"
import ReceiptRequest from "./models/receipt-request"

export type SunatBillingOptions = {
  /** The `facturas` regime flag (ADR 0008); off when absent. */
  facturas?: boolean
}

export type ReceiptRequestRow = ReceiptFields & { id: string }

/**
 * Turns a broken domain rule into a framework error: a refusal the storefront
 * maps keeps its code, anything else is `invalid_data`.
 */
function asMedusaError<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof SunatBillingRuleError) {
      throw new MedusaError(
        error.code
          ? MedusaError.Types.NOT_ALLOWED
          : MedusaError.Types.INVALID_DATA,
        error.message,
        error.code,
      )
    }
    throw error
  }
}

class SunatBillingModuleService extends MedusaService({
  ReceiptRequest,
}) {
  protected readonly facturas_: boolean

  // Medusa passes the module options as the second argument.
  constructor(...args: [container: object, options?: SunatBillingOptions]) {
    super(...args)
    this.facturas_ = args[1]?.facturas === true
  }

  /**
   * Applies one checkout step: creates the request when `requestId` is null,
   * else updates it in place.
   */
  async upsertReceiptRequest(
    requestId: string | null,
    input: ReceiptInput,
  ): Promise<ReceiptRequestRow> {
    const current = requestId
      ? ((await this.retrieveReceiptRequest(requestId)) as ReceiptRequestRow)
      : null
    const fields = asMedusaError(() =>
      nextReceipt(current, input, { facturas: this.facturas_ }),
    )
    const saved = current
      ? await this.updateReceiptRequests({ id: current.id, ...fields })
      : await this.createReceiptRequests(fields)
    return saved as ReceiptRequestRow
  }

  /** Throws `receipt_required` or `factura_not_enabled`. */
  async assertReceiptAllowsCompletion(type: ReceiptType | null): Promise<void> {
    asMedusaError(() => assertReceiptReady(type, { facturas: this.facturas_ }))
  }
}

export default SunatBillingModuleService
