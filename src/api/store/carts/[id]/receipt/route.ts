import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { readCartReceipt } from "../../../../../workflows/receipt/read-cart-receipt"
import { upsertCartReceiptWorkflow } from "../../../../../workflows/receipt/upsert-cart-receipt"

// Shapes only; the module validates the contents. One strict shape per step,
// checked inline as the favorites route does.
const ReceiptBody = z.union([
  z
    .object({
      type: z.null(),
      document_type: z.enum(["dni", "ce"]),
      document_number: z.string(),
      customer_name: z.string(),
    })
    .strict(),
  z.object({ type: z.literal("boleta") }).strict(),
  z
    .object({
      type: z.literal("factura"),
      document_number: z.string(),
      customer_name: z.string(),
      fiscal_address: z.string(),
    })
    .strict(),
])

// The cart id is the credential, as in core's store cart routes.
export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  res
    .status(200)
    .json({ receipt: await readCartReceipt(req.scope, req.params.id) })
}

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const parsed = ReceiptBody.safeParse(req.body)
  if (!parsed.success) {
    // Never the parser's message: it can quote what was sent.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid receipt fields",
    )
  }
  await upsertCartReceiptWorkflow(req.scope).run({
    input: { cart_id: req.params.id, receipt: parsed.data },
  })
  res
    .status(200)
    .json({ receipt: await readCartReceipt(req.scope, req.params.id) })
}
