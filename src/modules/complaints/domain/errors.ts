/** A broken rule of the book. The message never carries personal data. */
export class ComplaintRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ComplaintRuleError"
  }
}
