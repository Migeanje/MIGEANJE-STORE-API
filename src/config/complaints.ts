import { MedusaError } from "@medusajs/framework/utils"
import { isValidRuc } from "../lib/ruc"
import type { ComplaintProvider } from "../modules/complaints/domain/sheet"

/**
 * The provider identity every Hoja de Reclamación prints (ADR 0006 decision 7).
 *
 * - `BUSINESS_LEGAL_NAME`, `BUSINESS_RUC` and `BUSINESS_ADDRESS` are required
 *   in production, so a live sheet never prints "Por definir". Elsewhere a
 *   missing one is stored as null.
 * - A RUC with a wrong check digit is a mistake in every environment.
 */
export type ComplaintsEnv = {
  NODE_ENV?: string
  BUSINESS_LEGAL_NAME?: string
  BUSINESS_RUC?: string
  BUSINESS_ADDRESS?: string
}

const TRADE_NAME = "Migeanje Store"

const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message)

export const complaintsSetup = (
  env: ComplaintsEnv,
): { provider: ComplaintProvider } => {
  const read = (
    name: "BUSINESS_LEGAL_NAME" | "BUSINESS_RUC" | "BUSINESS_ADDRESS",
  ): string | null => {
    const value = env[name]?.trim() || null
    if (!value && env.NODE_ENV === "production") {
      throw invalid(`${name} is required in production (ADR 0006)`)
    }
    return value
  }
  const provider = {
    trade_name: TRADE_NAME,
    legal_name: read("BUSINESS_LEGAL_NAME"),
    ruc: read("BUSINESS_RUC"),
    address: read("BUSINESS_ADDRESS"),
  }
  if (provider.ruc && !isValidRuc(provider.ruc)) {
    throw invalid("BUSINESS_RUC is not a valid RUC")
  }
  return { provider }
}
