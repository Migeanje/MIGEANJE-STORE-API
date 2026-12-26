/** ADR 0005 decision 14: Culqi decline codes to the customer's category. */

export type DeclineReason = "declined" | "check_card" | "try_again"

// Every other code, known or not, is a plain decline.
const REASONS = new Map<string, DeclineReason>([
  ["expired_card", "check_card"],
  ["invalid_cvv", "check_card"],
  ["incorrect_cvv", "check_card"],
  ["invalid_card", "check_card"],
  ["issuer_not_available", "try_again"],
  ["processing_error", "try_again"],
])

export const declineReason = (code: string | undefined): DeclineReason =>
  REASONS.get(code ?? "") ?? "declined"
