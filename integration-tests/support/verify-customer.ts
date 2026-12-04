import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"

/**
 * Marks a registered customer's email as verified, the way the demo seed
 * does: request a verification through the auth module service, then confirm
 * it with the returned code. The service emits no event (the
 * `auth.verification_requested` event comes from the core-flows workflow
 * behind `POST /auth/verification/request`), so no email is sent.
 */
export async function verifyCustomerEmail(
  container: MedusaContainer,
  email: string,
): Promise<void> {
  const auth = container.resolve(Modules.AUTH)
  const [identity] = await auth.listProviderIdentities({
    entity_id: email,
    provider: "emailpass",
  })
  if (!identity?.auth_identity_id) {
    throw new Error(`No emailpass identity is registered for ${email}`)
  }

  const verification = (await auth.requestAuthVerification({
    auth_identity_id: identity.auth_identity_id,
    entity_id: email,
    entity_type: "email",
    code_provider: "token",
  })) as { code?: string }
  if (!verification.code) {
    throw new Error(`No verification code was issued for ${email}`)
  }
  await auth.confirmAuthVerification({ code: verification.code })
}
