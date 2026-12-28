import { complaintsSetup } from "../complaints"

const env = {
  BUSINESS_LEGAL_NAME: "  Migeanje SAC  ",
  BUSINESS_RUC: " 20131312955 ",
  BUSINESS_ADDRESS: " Av. Arequipa 100 ",
}

describe("complaintsSetup (ADR 0006 decision 7)", () => {
  it("returns the trimmed provider identity", () => {
    expect(complaintsSetup({ ...env, NODE_ENV: "production" })).toEqual({
      provider: {
        trade_name: "Migeanje Store",
        legal_name: "Migeanje SAC",
        ruc: "20131312955",
        address: "Av. Arequipa 100",
      },
    })
  })

  it("stores null for what is missing or blank outside production", () => {
    expect(complaintsSetup({ BUSINESS_LEGAL_NAME: "   " })).toEqual({
      provider: {
        trade_name: "Migeanje Store",
        legal_name: null,
        ruc: null,
        address: null,
      },
    })
  })

  it.each(["BUSINESS_LEGAL_NAME", "BUSINESS_RUC", "BUSINESS_ADDRESS"] as const)(
    "refuses to boot in production without %s",
    (name) => {
      expect(() =>
        complaintsSetup({ ...env, NODE_ENV: "production", [name]: " " }),
      ).toThrow(name)
    },
  )

  it.each(["production", "development", "test", undefined])(
    "refuses an invalid RUC when NODE_ENV is %s, without echoing it",
    (NODE_ENV) => {
      const run = () =>
        complaintsSetup({ ...env, NODE_ENV, BUSINESS_RUC: "20131312954" })
      expect(run).toThrow("BUSINESS_RUC")
      expect(run).not.toThrow("20131312954")
    },
  )
})
