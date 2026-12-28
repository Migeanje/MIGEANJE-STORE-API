import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listShippingRates } from "../../../workflows/shipping/list-shipping-rates"

export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  res.status(200).json({
    shipping_rates: await listShippingRates(req.scope),
  })
}
