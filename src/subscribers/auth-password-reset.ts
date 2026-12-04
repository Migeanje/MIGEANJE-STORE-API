import { createHash } from "node:crypto"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { Modules } from "@medusajs/framework/utils"
import { storefrontBaseUrl } from "../config/notification"
import { passwordResetEmail } from "../emails/password-reset-email"

type PasswordReset = {
  entity_id: string
  actor_type: string
  token: string
}

/**
 * Sends the customer password reset email (ADR 0004 point 7, ADR 0009 M3).
 * The token lives 15 minutes and works once. Like the verification
 * subscriber, the token goes only into the email content, and the idempotency
 * key holds a digest of it. Other actor types (admin users) are ignored.
 */
export default async function authPasswordResetHandler({
  event: { data },
  container,
}: SubscriberArgs<PasswordReset>) {
  if (data.actor_type !== "customer") {
    return
  }

  const content = passwordResetEmail({
    baseUrl: storefrontBaseUrl(process.env),
    email: data.entity_id,
    token: data.token,
  })
  const digest = createHash("sha256")
    .update(data.token)
    .digest("hex")
    .slice(0, 32)

  await container.resolve(Modules.NOTIFICATION).createNotifications({
    to: data.entity_id,
    channel: "email",
    template: "customer-password-reset",
    content,
    trigger_type: "auth.password_reset",
    idempotency_key: `password-reset/${digest}`,
  })
}

export const config: SubscriberConfig = {
  event: "auth.password_reset",
}
