import {
  FORWARDED_FOR_HEADER,
  resolveClientKey,
  STOREFRONT_SECRET_HEADER,
} from "../client-ip"

const SECRET = "storefront-secret-value"

const resolve = (
  headers: Record<string, string | string[] | undefined>,
  remoteAddress: string | undefined = "203.0.113.9",
  secret: string | undefined = SECRET,
) => resolveClientKey({ headers, remoteAddress, secret })

describe("resolveClientKey (ADR 0004 point 8, C5 / D9)", () => {
  it("uses the forwarded IP when the storefront secret matches", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        [FORWARDED_FOR_HEADER]: "198.51.100.7",
      }),
    ).toEqual({ ip: "198.51.100.7", storefrontDefect: false })
  })

  it("takes the leftmost IP of a forwarded chain, ignoring what proxies append", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        [FORWARDED_FOR_HEADER]: "198.51.100.7, 10.0.0.1 ,203.0.113.50",
      }),
    ).toEqual({ ip: "198.51.100.7", storefrontDefect: false })
  })

  it("accepts a forwarded IPv6 address", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        [FORWARDED_FOR_HEADER]: "2001:DB8::1",
      }),
    ).toEqual({ ip: "2001:db8::1", storefrontDefect: false })
  })

  it("reports a storefront defect when the secret matches but the IP is missing", () => {
    expect(resolve({ [STOREFRONT_SECRET_HEADER]: SECRET })).toEqual({
      ip: null,
      storefrontDefect: true,
    })
  })

  it("reports a storefront defect when the secret matches but the IP is invalid", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        [FORWARDED_FOR_HEADER]: "not-an-ip",
      }),
    ).toEqual({ ip: null, storefrontDefect: true })
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        [FORWARDED_FOR_HEADER]: "garbage, 2.2.2.2",
      }),
    ).toEqual({ ip: null, storefrontDefect: true })
  })

  it("never keys on the storefront server address when the IP is missing", () => {
    const result = resolve({ [STOREFRONT_SECRET_HEADER]: SECRET }, "10.0.0.5")
    expect(result.ip).toBeNull()
  })

  it("ignores x-client-ip, which is not a trusted header", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        "x-client-ip": "198.51.100.7",
      }),
    ).toEqual({ ip: null, storefrontDefect: true })
  })

  it("ignores X-Forwarded-For without the secret and uses the socket address", () => {
    expect(
      resolve({
        [FORWARDED_FOR_HEADER]: "198.51.100.7",
      }),
    ).toEqual({ ip: "203.0.113.9", storefrontDefect: false })
  })

  it("ignores forwarded headers with a wrong secret", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: "wrong",
        [FORWARDED_FOR_HEADER]: "198.51.100.7",
      }),
    ).toEqual({ ip: "203.0.113.9", storefrontDefect: false })
  })

  it("compares secrets of different lengths without throwing", () => {
    for (const value of ["", "x", `${SECRET}${SECRET}`, SECRET.slice(0, -1)]) {
      expect(
        resolve({
          [STOREFRONT_SECRET_HEADER]: value,
          [FORWARDED_FOR_HEADER]: "198.51.100.7",
        }),
      ).toEqual({ ip: "203.0.113.9", storefrontDefect: false })
    }
  })

  it("trusts no request when the configured secret is empty or missing", () => {
    for (const secret of [undefined, ""]) {
      expect(
        resolve(
          {
            [STOREFRONT_SECRET_HEADER]: "",
            [FORWARDED_FOR_HEADER]: "198.51.100.7",
          },
          "203.0.113.9",
          secret,
        ),
      ).toEqual({ ip: "203.0.113.9", storefrontDefect: false })
      expect(
        resolve(
          { [FORWARDED_FOR_HEADER]: "198.51.100.7" },
          "203.0.113.9",
          secret,
        ),
      ).toEqual({ ip: "203.0.113.9", storefrontDefect: false })
    }
  })

  it("does not trust a repeated (array) secret header", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: [SECRET, SECRET],
        [FORWARDED_FOR_HEADER]: "198.51.100.7",
      }),
    ).toEqual({ ip: "203.0.113.9", storefrontDefect: false })
  })

  it("normalizes IPv4-mapped IPv6 socket addresses", () => {
    expect(resolve({}, "::ffff:203.0.113.9").ip).toBe("203.0.113.9")
    expect(resolve({}, "::FFFF:cb00:7109").ip).toBe("203.0.113.9")
  })

  it("normalizes IPv4-mapped IPv6 forwarded addresses", () => {
    expect(
      resolve({
        [STOREFRONT_SECRET_HEADER]: SECRET,
        [FORWARDED_FOR_HEADER]: "::ffff:198.51.100.7",
      }).ip,
    ).toBe("198.51.100.7")
  })

  it("returns a null IP when the socket address is missing or invalid", () => {
    const missing = resolveClientKey({
      headers: {},
      remoteAddress: undefined,
      secret: SECRET,
    })
    expect(missing).toEqual({ ip: null, storefrontDefect: false })
    expect(resolve({}, "garbage")).toEqual({
      ip: null,
      storefrontDefect: false,
    })
  })

  it("reads the secret from STOREFRONT_SERVER_SECRET by default", () => {
    const previous = process.env.STOREFRONT_SERVER_SECRET
    process.env.STOREFRONT_SERVER_SECRET = SECRET
    try {
      expect(
        resolveClientKey({
          headers: {
            [STOREFRONT_SECRET_HEADER]: SECRET,
            [FORWARDED_FOR_HEADER]: "198.51.100.7",
          },
          remoteAddress: "203.0.113.9",
        }).ip,
      ).toBe("198.51.100.7")
    } finally {
      if (previous === undefined) {
        delete process.env.STOREFRONT_SERVER_SECRET
      } else {
        process.env.STOREFRONT_SERVER_SECRET = previous
      }
    }
  })
})
