import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaContextType } from "@medusajs/framework/utils"
import { sendCustomerEmail } from "../customer-email"

const EMAIL = {
  to: "ana@example.com",
  template: "payment-pending",
  subject: "s",
  html: "<p>h</p>",
  text: "t",
  data: {},
  idempotency_key: "payment-pending/payses_1",
  resource_id: "payses_1",
  resource_type: "payment_session",
}

const setup = (stored: { id: string; status: string }[]) => {
  const notifications = {
    createNotifications: jest.fn(async () => undefined),
    listNotifications: jest.fn(async () => stored),
  }
  const container = {
    resolve: () => notifications,
  } as unknown as MedusaContainer
  return { container, notifications }
}

describe("sendCustomerEmail", () => {
  it("sends through the Notification Module with its own context", async () => {
    const { container, notifications } = setup([
      { id: "noti_1", status: "success" },
    ])

    await expect(sendCustomerEmail(container, EMAIL)).resolves.toEqual({
      notification_id: "noti_1",
    })

    expect(notifications.createNotifications).toHaveBeenCalledWith(
      {
        to: "ana@example.com",
        channel: "email",
        template: "payment-pending",
        content: { subject: "s", html: "<p>h</p>", text: "t" },
        data: {},
        idempotency_key: "payment-pending/payses_1",
        resource_id: "payses_1",
        resource_type: "payment_session",
        trigger_type: "payment-pending",
      },
      { __type: MedusaContextType },
    )
    expect(notifications.listNotifications).toHaveBeenCalledWith({
      idempotency_key: "payment-pending/payses_1",
    })
  })

  it.each([[[]], [[{ id: "noti_1", status: "failure" }]]])(
    "throws unless the notification is stored as sent (%p)",
    async (stored) => {
      const { container } = setup(stored)

      await expect(sendCustomerEmail(container, EMAIL)).rejects.toThrow(
        "The email was not sent",
      )
    },
  )
})
