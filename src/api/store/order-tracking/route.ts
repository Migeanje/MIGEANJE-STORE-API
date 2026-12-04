import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { parseOrderNumber } from "../../../lib/order-number"
import { trackOrderWorkflow } from "../../../workflows/track-order"
import {
  ORDER_NOT_FOUND_MESSAGE,
  recordTrackingFailure,
  sendTooManyRequests,
  type TrackOrderBodyType,
} from "../../middleware-routes/order-guards"

/**
 * Guest order tracking (ADR 0002, decisions 3–5). Every mismatch (bad format,
 * unknown number, wrong year, wrong email) is the same 404 and counts as one
 * failure. The email is never echoed back.
 */
export const POST = async (
  req: MedusaRequest<TrackOrderBodyType>,
  res: MedusaResponse,
) => {
  const parsed = parseOrderNumber(req.validatedBody.number)
  const order = parsed
    ? (
        await trackOrderWorkflow(req.scope).run({
          input: {
            displayId: parsed.displayId,
            year: parsed.year,
            email: req.validatedBody.email,
          },
        })
      ).result
    : null

  if (!order) {
    if (!(await recordTrackingFailure(res))) {
      return sendTooManyRequests(res)
    }
    throw new MedusaError(MedusaError.Types.NOT_FOUND, ORDER_NOT_FOUND_MESSAGE)
  }
  res.status(200).json({ order })
}
