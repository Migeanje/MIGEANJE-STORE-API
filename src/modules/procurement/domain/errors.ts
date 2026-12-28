/** A broken rule of procurement. */
export class ProcurementRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ProcurementRuleError"
  }
}
