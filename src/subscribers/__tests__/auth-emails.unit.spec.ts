import { Modules } from "@medusajs/framework/utils"
import passwordReset, {
  config as passwordResetConfig,
} from "../auth-password-reset"
import verificationRequested, {
  config as verificationConfig,
} from "../auth-verification-requested"

const env = process.env
const createNotifications = jest.fn()
const container = {
  resolve: (key: string) => {
    if (key === Modules.NOTIFICATION) {
      return { createNotifications }
    }
    throw new Error(`unexpected resolve ${key}`)
  },
} as never

beforeEach(() => {
  process.env = { ...env, STOREFRONT_URL: "https://migeanje.pe" }
  createNotifications.mockReset().mockResolvedValue({})
})

afterAll(() => {
  process.env = env
})

describe("auth.verification_requested subscriber", () => {
  const data = {
    entity_id: "ana@example.com",
    entity_type: "email",
    code_provider: "token",
    auth_identity_id: "authid_01",
    code: "code-123",
    expires_at: new Date(),
    metadata: {},
  }

  it("listens to the event", () => {
    expect(verificationConfig.event).toEqual("auth.verification_requested")
  })

  it("sends the verification email with the code link, without persisting the code", async () => {
    await verificationRequested({ event: { data }, container } as never)

    expect(createNotifications).toHaveBeenCalledTimes(1)
    const sent = createNotifications.mock.calls[0][0]
    expect(sent).toMatchObject({
      to: "ana@example.com",
      channel: "email",
      template: "customer-verification",
      trigger_type: "auth.verification_requested",
    })
    expect(sent.content.subject).toEqual("Confirma tu cuenta en Migeanje")
    expect(sent.content.html).toContain(
      "https://migeanje.pe/cuenta/verificar?code=code-123",
    )
    // The notification table keeps `data` and `idempotency_key`; neither may hold the code.
    expect(sent.data ?? null).toBeNull()
    expect(sent.idempotency_key).toEqual(expect.any(String))
    expect(sent.idempotency_key).not.toContain("code-123")
  })

  it("uses the same idempotency key for the same code, so a retry does not resend", async () => {
    await verificationRequested({ event: { data }, container } as never)
    await verificationRequested({ event: { data }, container } as never)
    await verificationRequested({
      event: { data: { ...data, code: "other" } },
      container,
    } as never)

    const keys = createNotifications.mock.calls.map((c) => c[0].idempotency_key)
    expect(keys[0]).toEqual(keys[1])
    expect(keys[2]).not.toEqual(keys[0])
  })

  it("ignores entity types other than email", async () => {
    await verificationRequested({
      event: { data: { ...data, entity_type: "phone" } },
      container,
    } as never)

    expect(createNotifications).not.toHaveBeenCalled()
  })

  it("propagates a sending failure so the event bus retries", async () => {
    createNotifications.mockRejectedValue(new Error("Resend answered 500"))

    await expect(
      verificationRequested({ event: { data }, container } as never),
    ).rejects.toThrow("Resend answered 500")
  })
})

describe("auth.password_reset subscriber", () => {
  const data = {
    entity_id: "ana@example.com",
    actor_type: "customer",
    token: "reset-token",
    metadata: {},
  }

  it("listens to the event", () => {
    expect(passwordResetConfig.event).toEqual("auth.password_reset")
  })

  it("sends the reset email with the storefront link for a customer", async () => {
    await passwordReset({ event: { data }, container } as never)

    const sent = createNotifications.mock.calls[0][0]
    expect(sent).toMatchObject({
      to: "ana@example.com",
      channel: "email",
      template: "customer-password-reset",
      trigger_type: "auth.password_reset",
    })
    expect(sent.content.html).toContain("15 minutos")
    expect(sent.content.text).toContain(
      "https://migeanje.pe/cuenta/restablecer?token=reset-token&email=ana%40example.com",
    )
    expect(sent.data ?? null).toBeNull()
    expect(sent.idempotency_key).not.toContain("reset-token")
  })

  it("sends nothing for other actor types", async () => {
    await passwordReset({
      event: { data: { ...data, actor_type: "user" } },
      container,
    } as never)

    expect(createNotifications).not.toHaveBeenCalled()
  })
})
