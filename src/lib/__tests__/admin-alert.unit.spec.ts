import { alertOncePerHour, sendAdminAlert } from "../admin-alert"

const logger = { error: jest.fn() }
const createNotifications = jest.fn()
const container = {
  resolve: (name: string) =>
    name === "notification" ? { createNotifications } : logger,
} as never

const settle = () => new Promise((done) => setImmediate(done))

beforeEach(() => {
  createNotifications.mockReset().mockResolvedValue({})
  logger.error.mockClear()
})

afterEach(() => jest.restoreAllMocks())

describe("sendAdminAlert", () => {
  it("sends the text on the admin-alert channel, also as data for the local provider", async () => {
    await sendAdminAlert(container, { text: "Hola" })

    expect(createNotifications).toHaveBeenCalledWith({
      to: "owner",
      channel: "admin-alert",
      template: "admin-alert",
      content: { text: "Hola" },
      data: { text: "Hola" },
    })
  })

  it("throws when delivery fails", async () => {
    createNotifications.mockRejectedValue(new Error("not delivered"))

    await expect(sendAdminAlert(container, { text: "Hola" })).rejects.toThrow(
      "not delivered",
    )
  })
})

describe("alertOncePerHour", () => {
  it("sends one alert per cause per hour", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000)
    alertOncePerHour(container, "cause-a", "A")
    alertOncePerHour(container, "cause-a", "A")
    alertOncePerHour(container, "cause-b", "B")
    now.mockReturnValue(1_000_000 + 60 * 60_000)
    alertOncePerHour(container, "cause-a", "A")
    await settle()

    expect(createNotifications.mock.calls.map(([n]) => n.content.text)).toEqual(
      ["A", "B", "A"],
    )
  })

  it("does not wait for delivery and logs its failure", async () => {
    createNotifications.mockRejectedValue(new Error("not delivered"))

    expect(alertOncePerHour(container, "cause-c", "C")).toBeUndefined()
    await settle()

    expect(logger.error).toHaveBeenCalledWith(
      "Owner alert was not delivered (cause-c): not delivered",
    )
  })

  it("never throws at its caller", async () => {
    const broken = {
      resolve: (name: string) => {
        if (name === "notification") {
          throw new Error("no module")
        }
        return logger
      },
    } as never

    expect(() => alertOncePerHour(broken, "cause-d", "D")).not.toThrow()
    await settle()
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})
