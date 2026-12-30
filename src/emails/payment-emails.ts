/** A payment whose answer was lost (ADR 0005, F3c amendment). */
import { renderBaseEmail } from "./base"
import { CHECKOUT_PATH, storefrontLink } from "./links"

export const paymentPendingEmail = () =>
  renderBaseEmail({
    subject: "Estamos confirmando tu pago en Migeanje",
    title: "Estamos confirmando tu pago",
    paragraphs: [
      "No pudimos confirmar si el pago de tu compra se realizó y lo estamos revisando.",
      "No vuelvas a pagar todavía. Si necesitas ayuda, responde a este correo.",
    ],
  })

/** Never says there was certainly no charge: Culqi may list one late. */
export const paymentSettledEmail = ({ baseUrl }: { baseUrl: string }) =>
  renderBaseEmail({
    subject: "Ya puedes volver a pagar en Migeanje",
    title: "Ya puedes volver a pagar",
    paragraphs: [
      "Revisamos el pago que quedó sin confirmar y no encontramos ningún cobro vigente. Puedes intentar pagar de nuevo.",
      "Abre el enlace en el mismo dispositivo y navegador en el que hiciste tu compra.",
      "Si ves un cargo de esta compra en tu tarjeta o en tu estado de cuenta, responde a este correo antes de volver a pagar.",
    ],
    button: {
      label: "Volver a mi compra",
      link: storefrontLink(baseUrl, CHECKOUT_PATH),
    },
  })
