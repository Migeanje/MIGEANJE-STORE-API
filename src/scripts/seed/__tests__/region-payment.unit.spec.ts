import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { otherProvidersCheck } from "../region-payment"
import { ensureRegion } from "../setup"

describe("region Perú without the Culqi provider registered", () => {
  it("keeps the region, says so and continues", async () => {
    const info = jest.fn()
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: {
        graph: async () => ({
          data: [{ id: "reg_1", countries: [{ iso_2: "pe" }] }],
        }),
      },
      [ContainerRegistrationKeys.LOGGER]: { info },
      [Modules.PAYMENT]: { listPaymentProviders: async () => [] },
    }
    const container = {
      resolve: (name: string) => services[name],
    } as unknown as MedusaContainer

    expect(await ensureRegion(container)).toBe("reg_1")
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("pp_culqi_culqi is not registered"),
    )
  })
})

describe("the region takes no unpaid provider", () => {
  it.each([[[]], [["pp_culqi_culqi"]]])("passes with %p", (providers) => {
    expect(otherProvidersCheck(providers).status).toBe("pass")
  })

  it("fails on any other provider and says why", () => {
    expect(
      otherProvidersCheck(["pp_culqi_culqi", "pp_system_default"]),
    ).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/pp_system_default.*without paying/),
    })
  })
})
