import { verificationEmail } from "../../../emails/verification-email"
import DevEmailNotificationService from "../service"

const setup = () => {
  const lines: string[] = []
  const logger = { info: (line: string) => lines.push(line) }
  return {
    lines,
    provider: new DevEmailNotificationService({ logger } as never),
  }
}

const environment = process.env.NODE_ENV
afterEach(() => {
  process.env.NODE_ENV = environment
})

describe("dev-email provider", () => {
  it("logs the recipient, the subject and the links of the email", async () => {
    const { lines, provider } = setup()

    await provider.send({
      to: "ana@example.com",
      channel: "email",
      template: "customer-verification",
      content: verificationEmail({
        baseUrl: "http://localhost:3000",
        code: "abc 1",
      }),
    })

    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("ana@example.com")
    expect(lines[0]).toContain("Confirma tu cuenta en Migeanje")
    expect(lines[0]).toContain(
      "http://localhost:3000/cuenta/verificar?code=abc%201",
    )
  })

  it("logs neither the text nor the data, which can hold personal details", async () => {
    const { lines, provider } = setup()

    await provider.send({
      to: "ana@example.com",
      channel: "email",
      template: "complaint-copy",
      content: { subject: "Copia", text: "DNI 45879632", html: "" },
      data: { document: "45879632" },
    })

    expect(lines[0]).toContain("Copia")
    expect(lines[0]).not.toContain("45879632")
  })

  it("refuses to exist in production, where the links are credentials", () => {
    process.env.NODE_ENV = "production"

    expect(setup).toThrow("development only")
  })
})
