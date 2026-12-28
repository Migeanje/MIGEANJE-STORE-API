import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { UBIGEO_SHIPPING_MODULE } from "../../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../../modules/ubigeo-shipping/service"

export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  const ubigeo = req.scope.resolve<UbigeoShippingModuleService>(
    UBIGEO_SHIPPING_MODULE,
  )
  res.status(200).json({ ubigeo: await ubigeo.tree() })
}
