/**
 * The owner's messages about unknown payments, in Spanish and without personal
 * data: the session, the amount and the Culqi charge id only.
 */
export type AlertedPayment = {
  sessionId: string
  amountCents?: number | null
  chargeId?: string | null
}

const describe = ({ sessionId, amountCents, chargeId }: AlertedPayment) =>
  [
    `sesión ${sessionId}`,
    ...(amountCents ? [`S/ ${(amountCents / 100).toFixed(2)}`] : []),
    ...(chargeId ? [`cargo ${chargeId}`] : []),
  ].join(", ")

export const foundChargeAlert = (payment: AlertedPayment): string =>
  `Migeanje Store: un pago sin confirmar puede tener un cargo en Culqi (${describe(payment)}). No se cambió nada: revísalo en el CulqiPanel.`

export const searchFailingAlert = (payment: AlertedPayment): string =>
  `Migeanje Store: hace una hora que no se puede revisar un pago sin confirmar (${describe(payment)}). No se cambió nada: revísalo en el CulqiPanel.`

export const emailFailedAlert = (payment: AlertedPayment): string =>
  `Migeanje Store: se liberó un pago sin cargo encontrado, pero no salió el correo al cliente (${describe(payment)}). Avísale que ya puede volver a pagar.`
