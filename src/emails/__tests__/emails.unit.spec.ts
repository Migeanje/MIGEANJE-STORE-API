import { storefrontLink } from "../links"
import { passwordResetEmail } from "../password-reset-email"
import { verificationEmail } from "../verification-email"

const BASE = "https://migeanje.pe"

describe("storefrontLink", () => {
  it("joins the base, the path and url-encoded parameters", () => {
    expect(
      storefrontLink(BASE, "/cuenta/verificar", { code: "a b&c=d" }),
    ).toEqual("https://migeanje.pe/cuenta/verificar?code=a%20b%26c%3Dd")
  })
})

describe("verificationEmail", () => {
  const email = verificationEmail({ baseUrl: BASE, code: "tok.en-123" })

  it("is Spanish with a subject, an html and a text body", () => {
    expect(email.subject).toEqual("Confirma tu cuenta en Migeanje")
    expect(email.text).toContain(
      "Te enviamos un correo para confirmar tu cuenta.",
    )
    expect(email.text).toContain("15 minutos")
  })

  it("carries the verification link in both bodies", () => {
    const link = "https://migeanje.pe/cuenta/verificar?code=tok.en-123"

    expect(email.text).toContain(link)
    expect(email.html).toContain(`href="${link}"`)
  })

  it("escapes values placed in html attributes", () => {
    const hostile = verificationEmail({
      baseUrl: BASE,
      code: `"><script>x</script>`,
    })

    expect(hostile.html).not.toContain("<script>")
  })
})

describe("passwordResetEmail", () => {
  const email = passwordResetEmail({
    baseUrl: BASE,
    email: "ana+1@example.com",
    token: "jwt.tok.en",
  })

  it("is Spanish and states the 15 minute lifetime", () => {
    expect(email.subject).toEqual("Restablece tu contraseña de Migeanje")
    expect(email.text).toContain("15 minutos")
    expect(email.html).toContain("15 minutos")
    expect(email.text).toContain("Si no fuiste tú")
  })

  it("links to the reset page with the token and the email", () => {
    const link =
      "https://migeanje.pe/cuenta/restablecer?token=jwt.tok.en&email=ana%2B1%40example.com"

    expect(email.text).toContain(link)
    expect(email.html).toContain(`href="${link.replaceAll("&", "&amp;")}"`)
  })
})
