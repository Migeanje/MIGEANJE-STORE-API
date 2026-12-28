import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { estimateCartDelivery } from "../../../../../workflows/shipping/estimate-cart-delivery"

export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  res.status(200).json({
    delivery_estimate: await estimateCartDelivery(req.scope, req.params.id),
  })
}
