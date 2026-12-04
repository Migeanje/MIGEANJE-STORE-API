import { type EmailContent, renderEmail } from "./layout"
import { storefrontLink, VERIFY_ACCOUNT_PATH } from "./links"

/** Medusa's default verification code lifetime is 900 seconds. */
export const verificationEmail = (input: {
  baseUrl: string
  code: string
}): EmailContent => ({
  subject: "Confirma tu cuenta en Migeanje",
  ...renderEmail({
    title: "Confirma tu cuenta",
    intro:
      "Te enviamos un correo para confirmar tu cuenta. Ábrelo para iniciar sesión. El enlace vence en 15 minutos.",
    buttonLabel: "Confirmar mi cuenta",
    link: storefrontLink(input.baseUrl, VERIFY_ACCOUNT_PATH, {
      code: input.code,
    }),
    outro:
      "Si no creaste una cuenta en Migeanje, ignora este correo. Si el enlace venció, intenta iniciar sesión y te enviaremos uno nuevo.",
  }),
})
