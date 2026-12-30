import { paymentPendingEmail, paymentSettledEmail } from "../payment-emails"

const BASE = "https://migeanje.pe"
const LINK = `${BASE}/checkout`

describe("paymentPendingEmail", () => {
  it("says in Spanish that the payment is being confirmed, not to pay yet", async () => {
    const email = await paymentPendingEmail()

    expect(email.subject).toBe("Estamos confirmando tu pago en Migeanje")
    for (const body of [email.html, email.text]) {
      expect(body).toContain("Estamos confirmando tu pago")
      expect(body).toContain("No vuelvas a pagar todavía")
    }
    expect(email.html).toContain("<html")
    expect(email.text).not.toContain("<")
    expect(email.html).not.toContain(LINK)
  })
})

describe("paymentSettledEmail", () => {
  it("says no charge was found, links the checkout and asks to answer", async () => {
    const email = await paymentSettledEmail({ baseUrl: BASE })

    expect(email.subject).toBe("Ya puedes volver a pagar en Migeanje")
    for (const body of [email.html, email.text]) {
      expect(body).toContain("no encontramos ningún cobro vigente")
      expect(body).toContain("en el mismo dispositivo")
      expect(body).toContain("responde a este correo")
      // Never that there certainly was none.
      expect(body).not.toMatch(/no (se )?(hubo|hizo|realizó) (ningún )?cargo/i)
    }
    expect(email.html).toContain(`href="${LINK}"`)
    expect(email.text).toContain(LINK)
  })
})
