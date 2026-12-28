import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { COMPLAINT_STATES } from "../../../modules/complaints/domain/state"
import { listComplaintsForAdmin } from "../../../workflows/complaints/complaint-admin-view"

const integer = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number)

const ListQuery = z
  .object({
    limit: integer.pipe(z.number().min(1).max(100)).default(20),
    offset: integer.default(0),
    state: z.enum(COMPLAINT_STATES).optional(),
    overdue: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    year: z
      .string()
      .regex(/^[1-9]\d{3}$/)
      .transform(Number)
      .optional(),
    q: z
      .string()
      .regex(/^[0-9-]{1,14}$/)
      .optional(),
  })
  .strict()

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) => {
  const parsed = ListQuery.safeParse(req.query)
  if (!parsed.success) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid filters")
  }
  res.status(200).json(await listComplaintsForAdmin(req.scope, parsed.data))
}
