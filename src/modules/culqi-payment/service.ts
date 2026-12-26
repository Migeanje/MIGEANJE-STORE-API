/**
 * The Culqi payment provider, `pp_culqi_culqi` (ADR 0005). It keeps no records
 * of its own: everything lives in the session and payment data.
 */
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"
import { AbstractPaymentProvider, MedusaError } from "@medusajs/framework/utils"
import {
  type CulqiClient,
  createCulqiClient,
  isApprovedCharge,
  toCentimos,
  toChargeCentimos,
} from "../../lib/culqi"
import { authorize } from "./authorize"
import { logRefundFailure } from "./log"
import { cancel, RefundGate, refund } from "./money-back"
import { assertCulqiOptions, type CulqiProviderOptions } from "./options"
import { ownedData, RESET } from "./session"
import { logWebhook } from "./webhook"

type Dependencies = { logger: Logger }

const invalid = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

const chargeAmount = (amount: unknown) => {
  try {
    return toChargeCentimos(amount)
  } catch {
    return invalid("Culqi cannot charge this amount")
  }
}

export default class CulqiPaymentProviderService extends AbstractPaymentProvider<CulqiProviderOptions> {
  static identifier = "culqi"

  static validateOptions(options: Record<string, unknown>): void {
    assertCulqiOptions(
      options as Partial<CulqiProviderOptions>,
      process.env.NODE_ENV,
    )
  }

  private readonly logger_: Logger
  private readonly client_: CulqiClient
  private readonly yapeEnabled_: boolean
  private readonly refundGate_ = new RefundGate()
  private readonly unanswered_ = new Map<string, number>()

  constructor(container: Dependencies, options: CulqiProviderOptions) {
    super(container as unknown as Record<string, unknown>, options)
    this.logger_ = container.logger
    this.client_ = createCulqiClient({
      secretKey: options.secretKey,
      baseUrl: options.baseUrl,
    })
    this.yapeEnabled_ = options.yapeEnabled === true
  }

  /** Calls nothing at Culqi, and trusts no owned key the caller sent. */
  async initiatePayment({
    amount,
    currency_code,
    data,
  }: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const collection = data?.payment_collection_id
    if (typeof collection !== "string" || !collection) {
      return invalid("A Culqi session needs its payment collection id")
    }
    return {
      id: String(data?.session_id ?? collection),
      status: "pending",
      data: {
        ...RESET,
        payment_collection_id: collection,
        amount_cents: chargeAmount(amount),
        currency_code: currency_code.toLowerCase(),
      },
    }
  }

  /**
   * Returns only what changes, so a concurrent authorization is never written
   * over. `client` is passed back as received, or Medusa would not store it.
   */
  async updatePayment({
    amount,
    currency_code,
    data,
  }: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    return {
      status: "pending",
      data: {
        amount_cents: chargeAmount(amount),
        currency_code: currency_code.toLowerCase(),
        ...(data?.client === undefined ? {} : { client: data.client }),
      },
    }
  }

  async authorizePayment({
    data,
    context,
  }: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    return authorize(
      {
        client: this.client_,
        logger: this.logger_,
        yapeEnabled: this.yapeEnabled_,
        unanswered: this.unanswered_,
      },
      data,
      context?.idempotency_key ?? "",
    )
  }

  /** Charges are captured when they are created (decision 6). */
  async capturePayment({
    data,
  }: CapturePaymentInput): Promise<CapturePaymentOutput> {
    if (ownedData(data).charge_status !== "captured") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "There is no captured Culqi charge",
      )
    }
    return { data }
  }

  async refundPayment({
    data,
    amount,
  }: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const cents = toCentimos(amount)
    return {
      data: await this.logged_("refund", data, cents, () =>
        refund(this.client_, this.refundGate_, data ?? {}, cents),
      ),
    }
  }

  async cancelPayment({
    data,
  }: CancelPaymentInput): Promise<CancelPaymentOutput> {
    return {
      data: await this.logged_("cancel", data, undefined, () =>
        cancel(this.client_, this.refundGate_, data ?? {}),
      ),
    }
  }

  async deletePayment({
    data,
  }: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return { data }
  }

  async retrievePayment({
    data,
  }: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    const owned = ownedData(data)
    if (owned.charge_id && !(await this.readCharge_(owned.charge_id))) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Culqi charge unreadable",
      )
    }
    return { data: { ...owned } }
  }

  async getPaymentStatus({
    data,
  }: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const { charge_id, charge_status } = ownedData(data)
    if (charge_id && charge_status !== "unknown") {
      const charge = await this.readCharge_(charge_id)
      if (!charge) return { status: "pending" }
      return { status: isApprovedCharge(charge) ? "captured" : "error" }
    }
    switch (charge_status) {
      case "captured":
        return { status: "captured" }
      case "requires_3ds":
        return { status: "requires_more" }
      case "declined":
      case "failed":
      case "unknown":
        return { status: "error" }
      default:
        return { status: "pending" }
    }
  }

  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"],
  ): Promise<WebhookActionResult> {
    logWebhook(this.logger_, payload?.data)
    return { action: "not_supported" }
  }

  /** Medusa cancels an order even when this fails: leave a trace of it. */
  private async logged_<T>(
    operation: "refund" | "cancel",
    data: Record<string, unknown> | undefined,
    amount_cents: number | undefined,
    action: () => Promise<T>,
  ): Promise<T> {
    try {
      return await action()
    } catch (error) {
      logRefundFailure(this.logger_, {
        operation,
        charge_id: ownedData(data).charge_id,
        amount_cents,
        reason: error instanceof Error ? error.message : "unknown",
      })
      throw error
    }
  }

  private async readCharge_(id: string): Promise<unknown> {
    const answer = await this.client_.getCharge(id)
    return answer.kind === "response" && answer.status === 200
      ? answer.body
      : undefined
  }
}
