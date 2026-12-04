import { type EmailContent, renderEmail } from "./layout"
import { RESET_PASSWORD_PATH, storefrontLink } from "./links"

/** Medusa's reset token lives 15 minutes and works once. */
export const passwordResetEmail = (input: {
  baseUrl: string
  email: string
  token: string
}): EmailContent => ({
  subject: "Restablece tu contraseña de Migeanje",
  ...renderEmail({
    title: "Restablece tu contraseña",
    intro:
      "Recibimos una solicitud para restablecer la contraseña de tu cuenta. El enlace es válido por 15 minutos y solo se puede usar una vez.",
    buttonLabel: "Elegir una nueva contraseña",
    link: storefrontLink(input.baseUrl, RESET_PASSWORD_PATH, {
      token: input.token,
      email: input.email,
    }),
    outro: "Si no fuiste tú, ignora este correo: tu contraseña no cambiará.",
  }),
})
