import { deliverComplaintEmail } from "../deliver-email"

const message = {
  to: "ana@example.com",
  template: "complaint-copy" as const,
  subject: "Asunto",
  text: "Texto",
  html: "<p>Texto</p>",
  data: { number: "000000001-2026" },
  idempotency_key: "complaint-copy:cmpl_1:1",
  resource_id: "cmpl_1",
}

const container = (stored: unknown[], failure?: Error) => {
  const notifications = {
    createNotifications: jest.fn(async () => {
      if (failure) throw failure
    }),
    listNotifications: jest.fn(async () => stored),
  }
  return {
    notifications,
    container: { resolve: () => notifications } as never,
  }
}

describe("deliverComplaintEmail", () => {
  it("sends the email with its proof and returns the notification", async () => {
    const fake = container([{ id: "noti_1", status: "success" }])

    await expect(
      deliverComplaintEmail(fake.container, message),
    ).resolves.toEqual({ notification_id: "noti_1" })

    expect(fake.notifications.createNotifications).toHaveBeenCalledWith(
      {
        to: "ana@example.com",
        channel: "email",
        template: "complaint-copy",
        content: { subject: "Asunto", text: "Texto", html: "<p>Texto</p>" },
        data: { number: "000000001-2026" },
        idempotency_key: "complaint-copy:cmpl_1:1",
        resource_id: "cmpl_1",
        resource_type: "complaint",
        trigger_type: "complaint-copy",
      },
      // Its own context: the events are not held back by a workflow group.
      { __type: "MedusaContext" },
    )
    expect(fake.notifications.listNotifications).toHaveBeenCalledWith({
      idempotency_key: "complaint-copy:cmpl_1:1",
    })
  })

  it.each([
    ["the key matches no notification", []],
    ["it is still pending", [{ id: "noti_1", status: "pending" }]],
    ["it failed", [{ id: "noti_1", status: "failure" }]],
  ])("throws when %s", async (_case, stored) => {
    await expect(
      deliverComplaintEmail(container(stored).container, message),
    ).rejects.toThrow("The complaints email was not sent")
  })

  it("throws the provider's failure", async () => {
    await expect(
      deliverComplaintEmail(
        container([], new Error("Resend answered 500")).container,
        message,
      ),
    ).rejects.toThrow("Resend answered 500")
  })
})
