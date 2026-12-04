import { createHash } from "node:crypto"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { Modules } from "@medusajs/framework/utils"
import { storefrontBaseUrl } from "../config/notification"
import { verificationEmail } from "../emails/verification-email"

type VerificationRequested = {
  entity_id: string
  entity_type: string
  auth_identity_id?: string
  code: string
}

/**
 * Sends the account verification email (ADR 0004 point 5, ADR 0009 M2).
 *
 * The event carries the one-time code. It goes into the email content, which
 * the notification module does not persist, never into `data` or a log. The
 * idempotency key uses a digest of the code, so a retry of this subscriber
 * reuses the notification record (and the provider's `Idempotency-Key`)
 * instead of sending a second email. A failure throws so the event bus retries.
 */
export default async function authVerificationRequestedHandler({
  event: { data },
  container,
}: SubscriberArgs<VerificationRequested>) {
  if (data.entity_type !== "email") {
    return
  }

  const content = verificationEmail({
    baseUrl: storefrontBaseUrl(process.env),
    code: data.code,
  })
  const digest = createHash("sha256")
    .update(data.code)
    .digest("hex")
    .slice(0, 32)

  await container.resolve(Modules.NOTIFICATION).createNotifications({
    to: data.entity_id,
    channel: "email",
    template: "customer-verification",
    content,
    trigger_type: "auth.verification_requested",
    idempotency_key: `verification/${data.auth_identity_id ?? "unknown"}/${digest}`,
  })
}

export const config: SubscriberConfig = {
  event: "auth.verification_requested",
}
