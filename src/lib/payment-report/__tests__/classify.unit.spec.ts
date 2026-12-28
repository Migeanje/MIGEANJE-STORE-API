import { classify } from "../classify"
import type { Checkout, Facts, ReportCharge, ReportRefund } from "../facts"
import { writeReport } from "../message"

const NOW = Date.UTC(2026, 11, 25, 14, 0)
const HOUR = 3_600_000

const charge = (id: string, over: Partial<ReportCharge> = {}) => ({
  id,
  createdAt: NOW - HOUR,
  amountCents: 12990,
  currency: "PEN",
  amountRefunded: 0,
  ...over,
})

const refund = (over: Partial<ReportRefund> = {}): ReportRefund => ({
  id: "ref_1",
  chargeId: "chr_1",
  amountCents: 12990,
  status: "completa",
  createdAt: NOW - HOUR / 2,
  ...over,
})

const order = (chargeIds: string[], canceled = false): Checkout => ({
  kind: "order",
  order: { number: "MG-2026-000007", canceled, chargeIds },
})

const facts = (over: Partial<Facts> = {}): Facts => ({
  now: NOW,
  charges: [],
  olderCharges: [],
  unmarked: 0,
  refunds: [],
  checkouts: new Map(),
  canceled: [],
  missing: [],
  noMetadata: 0,
  problems: [],
  ...over,
})

const one = (checkout: Checkout | undefined, over: Partial<Facts> = {}) =>
  classify(
    facts({
      charges: [charge("chr_1")],
      checkouts: new Map(checkout ? [["chr_1", checkout]] : []),
      ...over,
    }),
  )

const kinds = (report: ReturnType<typeof classify>) =>
  report.items.map((item) => item.kind)

describe("classify", () => {
  it("matches a charge that a payment of its order holds", () => {
    const report = one(order(["chr_other", "chr_1"]))
    expect(report).toMatchObject({ matched: 1, items: [] })
  })

  it("calls a second charge of a paid order a duplicate", () => {
    const report = one(order(["chr_other"]))
    expect(report.matched).toBe(0)
    expect(report.items).toEqual([
      {
        kind: "duplicate",
        chargeId: "chr_1",
        amountCents: 12990,
        currency: "PEN",
        at: NOW - HOUR,
        orderNumber: "MG-2026-000007",
        returnedCents: 0,
        openRefund: false,
      },
    ])
  })

  it("calls a charge without an order an orphan", () => {
    const report = one({ kind: "no_order" })
    expect(kinds(report)).toEqual(["orphan"])
    expect(report.items[0].orderNumber).toBeUndefined()
  })

  it("calls an order without payment an orphan, with its number", () => {
    const report = one(order([]))
    expect(report.items).toMatchObject([
      { kind: "orphan", orderNumber: "MG-2026-000007" },
    ])
  })

  it("calls a charge whose checkout does not exist unresolved", () => {
    expect(kinds(one({ kind: "not_found" }))).toEqual(["unresolved"])
  })

  it("never matches a charge when the store could not be read", () => {
    const report = one(undefined)
    expect(report.matched).toBe(0)
    expect(kinds(report)).toEqual(["unchecked"])
  })

  it("leaves a charge younger than 30 minutes for the next report", () => {
    const report = classify(
      facts({
        charges: [charge("chr_1", { createdAt: NOW - 29 * 60_000 })],
        checkouts: new Map([["chr_1", { kind: "no_order" }]]),
      }),
    )
    expect(report).toMatchObject({ recent: 1, matched: 0, items: [] })
  })

  it("needs no action for a fully refunded orphan", () => {
    const report = one(
      { kind: "no_order" },
      {
        charges: [charge("chr_1", { amountRefunded: 12990 })],
        refunds: [refund()],
      },
    )
    expect(report).toMatchObject({ items: [], matched: 0 })
  })

  it("says what was already returned of a partly refunded orphan", () => {
    const report = one(
      { kind: "no_order" },
      {
        charges: [charge("chr_1", { amountRefunded: 1000 })],
        refunds: [refund({ amountCents: 1000 })],
      },
    )
    expect(report.items).toMatchObject([
      { kind: "orphan", returnedCents: 1000, openRefund: false },
    ])
  })

  it("marks a charge with a pending refund as open, in one item", () => {
    const report = one(
      { kind: "no_order" },
      { refunds: [refund({ status: "pendiente" })] },
    )
    expect(report.items).toMatchObject([{ kind: "orphan", openRefund: true }])
    expect(report.items).toHaveLength(1)
  })

  it.each([
    ["pendiente", "refund_pending"],
    ["rechazado", "refund_rejected"],
    ["unknown", "refund_unknown"],
  ] as const)("lists a %s refund of a matched charge", (status, kind) => {
    const report = one(order(["chr_1"]), {
      refunds: [refund({ status, amountCents: 500 })],
    })
    expect(report.matched).toBe(1)
    expect(report.items).toEqual([
      {
        kind,
        chargeId: "chr_1",
        amountCents: 500,
        currency: "PEN",
        at: NOW - HOUR / 2,
        orderNumber: "MG-2026-000007",
        returnedCents: 0,
        openRefund: status !== "rechazado",
      },
    ])
  })

  it("drops a rejected refund that a completed one already covered", () => {
    const report = one(
      { kind: "no_order" },
      {
        charges: [charge("chr_1", { amountRefunded: 12990 })],
        refunds: [refund(), refund({ id: "ref_2", status: "rechazado" })],
      },
    )
    expect(report.items).toEqual([])
  })

  // The owner acts by hand on this text: a wrong "devuélvelo" pays twice.
  describe("never asks for money that is back or on its way", () => {
    const text = (over: Partial<Facts>, checkout = order(["chr_1"])) =>
      writeReport(one(checkout, over), NOW)
    const rejected = (id: string, minutes: number) =>
      refund({
        id,
        amountCents: 1000,
        status: "rechazado",
        createdAt: NOW - minutes * 60_000,
      })

    it("drops a rejected refund that a later one replaced", () => {
      const report = text({
        charges: [charge("chr_1", { amountRefunded: 1000 })],
        refunds: [
          rejected("ref_1", 50),
          refund({ id: "ref_2", amountCents: 1000 }),
        ],
      })
      expect(report).toContain("todo en orden")
    })

    it("keeps a rejected refund that is newer than the completed one", () => {
      const report = one(order(["chr_1"]), {
        charges: [charge("chr_1", { amountRefunded: 1000 })],
        refunds: [
          rejected("ref_2", 5),
          refund({ id: "ref_1", amountCents: 1000 }),
        ],
      })
      expect(kinds(report)).toEqual(["refund_rejected"])
    })

    it("speaks only of the open refund when a retry is pending", () => {
      const report = text({
        refunds: [
          rejected("ref_1", 50),
          refund({ id: "ref_2", amountCents: 1000, status: "pendiente" }),
        ],
      })
      expect(report).toContain("no pidas otra")
      expect(report).not.toContain("devuélvelo")
    })

    it("lists two rejected attempts of one refund once", () => {
      const report = one(order(["chr_1"]), {
        refunds: [rejected("ref_1", 50), rejected("ref_2", 40)],
      })
      expect(kinds(report)).toEqual(["refund_rejected"])
    })

    it.each([
      ["one completion for two rejections", [1000, 1000], 1000],
      ["a completion of another amount", [1000], 1500],
      ["a smaller completion", [2000], 1000],
    ])("asks to check after %s", (_name, amounts, completed) => {
      const report = text({
        charges: [charge("chr_1", { amountRefunded: completed })],
        refunds: [
          ...amounts.map((amountCents, index) => ({
            ...rejected(`ref_${index}`, 50 - index),
            amountCents,
          })),
          refund({ id: "ref_9", amountCents: completed }),
        ],
      })
      expect(report).not.toContain("todo en orden")
      expect(report).toContain("antes de devolver nada")
      expect(report).not.toContain("devuélvelo")
    })

    it("keeps a rejected refund larger than the pending one", () => {
      const report = one(order(["chr_1"]), {
        refunds: [
          { ...rejected("ref_1", 50), amountCents: 10000 },
          refund({ id: "ref_2", amountCents: 1000, status: "pendiente" }),
        ],
      })
      expect(report.items).toMatchObject([
        { kind: "refund_rejected", amountCents: 10000, checkFirst: true },
        { kind: "refund_pending" },
      ])
      expect(writeReport(report, NOW)).toContain("no pidas otra")
    })

    it("lists rejected refunds of different amounts, each to be checked", () => {
      const report = one(order(["chr_1"]), {
        refunds: [
          { ...rejected("ref_1", 50), amountCents: 1500 },
          rejected("ref_2", 40),
        ],
      })
      expect(report.items).toMatchObject([
        { kind: "refund_rejected", amountCents: 1500, checkFirst: true },
        { kind: "refund_rejected", amountCents: 1000, checkFirst: true },
      ])
    })

    it("keeps the rejected refund that the pending one does not cover", () => {
      const report = one(order(["chr_1"]), {
        refunds: [
          { ...rejected("ref_1", 50), amountCents: 1500 },
          rejected("ref_2", 40),
          refund({ id: "ref_3", amountCents: 1500, status: "pendiente" }),
        ],
      })
      expect(report.items).toMatchObject([
        { kind: "refund_rejected", amountCents: 1000, checkFirst: true },
        { kind: "refund_pending", amountCents: 1500 },
      ])
    })

    it("speaks only of the pending refund that retries two attempts", () => {
      const report = one(order(["chr_1"]), {
        refunds: [
          rejected("ref_1", 50),
          rejected("ref_2", 40),
          refund({ id: "ref_3", amountCents: 1000, status: "pendiente" }),
        ],
      })
      expect(kinds(report)).toEqual(["refund_pending"])
    })

    it("does not take a pending refund made before the rejection for its retry", () => {
      const report = one(order(["chr_1"]), {
        refunds: [
          refund({
            id: "ref_1",
            amountCents: 2000,
            status: "pendiente",
            createdAt: NOW - 50 * 60_000,
          }),
          rejected("ref_2", 40),
        ],
      })
      expect(report.items).toMatchObject([
        { kind: "refund_rejected", amountCents: 1000, checkFirst: true },
        { kind: "refund_pending", amountCents: 2000 },
      ])
    })

    // Culqi lists the newest first, so the order of the list varies here.
    it.each([
      ["newest first", ["ref_4", "ref_3", "ref_2", "ref_1"]],
      ["oldest first", ["ref_1", "ref_2", "ref_3", "ref_4"]],
    ])("matches each rejection with its own retry, %s", (_name, ids) => {
      const minutes: Record<string, number> = {
        ref_1: 50,
        ref_2: 40,
        ref_3: 30,
        ref_4: 20,
      }
      const report = one(order(["chr_1"]), {
        charges: [charge("chr_1", { amountRefunded: 2000 })],
        refunds: ids.map((id) => ({
          ...rejected(id, minutes[id]),
          status: ["ref_1", "ref_3"].includes(id) ? "rechazado" : "completa",
        })),
      })
      expect(report.items).toEqual([])
    })

    it("asks to check when the charge shows a refund the list lacks", () => {
      const report = text({
        charges: [charge("chr_1", { amountRefunded: 1000 })],
        refunds: [rejected("ref_1", 50)],
      })
      expect(report).toContain("antes de devolver nada")
      expect(report).not.toContain("devuélvelo")
    })

    it("asks to check when the charge of a rejected refund is unknown", () => {
      const report = writeReport(
        classify(facts({ refunds: [rejected("ref_1", 50)] })),
        NOW,
      )
      expect(report).toContain("antes de devolver nada")
    })

    it("lists a canceled order with a rejected refund once", () => {
      const report = one(order(["chr_1"], true), {
        refunds: [refund({ status: "rechazado" })],
      })
      expect(kinds(report)).toEqual(["canceled"])
    })

    it.each([
      "refunds_unread",
      "refunds_partial",
      "refunds_limit",
      "refund_unreadable",
    ] as const)("asks to check first after %s", (code) => {
      const problems = [{ code }]
      for (const checkout of [
        order(["chr_1"], true),
        order([]),
        order(["chr_2"]),
        { kind: "no_order" } as const,
        { kind: "not_found" } as const,
      ]) {
        const report = text({ problems }, checkout)
        expect(report).toContain("antes de devolver nada")
        expect(report).not.toMatch(/devuélvelo|devuelve S\//)
      }
    })

    it("asks to check first when Culqi shows more returned than its refunds", () => {
      const report = text(
        { charges: [charge("chr_1", { amountRefunded: 12990 })] },
        order([]),
      )
      expect(report).toContain("antes de devolver nada")
      expect(report).not.toContain("devuélvelo")
    })
  })

  it("lists a refund of a charge it could not read", () => {
    const report = classify(
      facts({ refunds: [refund({ status: "rechazado" })] }),
    )
    expect(report.items).toMatchObject([
      { kind: "refund_rejected", amountCents: 12990 },
    ])
  })

  it("lists a canceled order whose money was returned only in part", () => {
    const report = classify(
      facts({
        olderCharges: [charge("chr_1", { amountRefunded: 1000 })],
        refunds: [refund({ amountCents: 1000 })],
        canceled: [
          {
            orderNumber: "MG-2026-000007",
            canceledAt: NOW - 5 * HOUR,
            chargeId: "chr_1",
          },
        ],
      }),
    )
    expect(report.items).toMatchObject([
      {
        kind: "canceled",
        orderNumber: "MG-2026-000007",
        amountCents: 12990,
        returnedCents: 1000,
        at: NOW - 5 * HOUR,
      },
    ])
  })

  it("lists a canceled order whose charge it could not read", () => {
    const report = classify(
      facts({
        canceled: [
          { orderNumber: "MG-2026-000007", canceledAt: NOW, chargeId: "chr_1" },
        ],
      }),
    )
    expect(report.items).toMatchObject([{ kind: "canceled" }])
    expect(report.items[0].amountCents).toBeUndefined()
  })

  it("ignores a canceled order whose money was returned in full", () => {
    const report = classify(
      facts({
        olderCharges: [charge("chr_1", { amountRefunded: 12990 })],
        refunds: [refund()],
        canceled: [
          { orderNumber: "MG-2026-000007", canceledAt: NOW, chargeId: "chr_1" },
        ],
      }),
    )
    expect(report.items).toEqual([])
  })

  it("lists a canceled order of the window once, never as matched", () => {
    const report = one(order(["chr_1"], true), {
      canceled: [
        {
          orderNumber: "MG-2026-000007",
          canceledAt: NOW - 100,
          chargeId: "chr_1",
        },
      ],
    })
    expect(report.matched).toBe(0)
    expect(kinds(report)).toEqual(["canceled"])
  })

  it("sorts the most urgent first and, within a kind, the oldest", () => {
    const report = classify(
      facts({
        charges: [
          charge("chr_unresolved"),
          charge("chr_new"),
          charge("chr_old", { createdAt: NOW - 3 * HOUR }),
          charge("chr_duplicate"),
        ],
        checkouts: new Map<string, Checkout>([
          ["chr_unresolved", { kind: "not_found" }],
          ["chr_new", { kind: "no_order" }],
          ["chr_old", { kind: "no_order" }],
          ["chr_duplicate", order(["chr_x"])],
        ]),
        refunds: [
          refund({ chargeId: "chr_a", status: "pendiente" }),
          refund({ chargeId: "chr_b", status: "rechazado" }),
        ],
      }),
    )
    expect(report.items.map((item) => item.chargeId)).toEqual([
      "chr_old",
      "chr_new",
      "chr_duplicate",
      "chr_b",
      "chr_unresolved",
      "chr_a",
    ])
  })

  const missing = {
    chargeId: "chr_gone",
    amountCents: 12990,
    currency: "PEN",
    createdAt: NOW - 100,
  }

  it("puts a payment without a charge at Culqi before everything", () => {
    const report = classify(
      facts({
        charges: [charge("chr_1")],
        missing: [missing],
        checkouts: new Map<string, Checkout>([
          ["chr_1", { kind: "no_order" }],
          ["chr_gone", order(["chr_gone"])],
        ]),
      }),
    )
    expect(report.items[0]).toEqual({
      kind: "missing_charge",
      chargeId: "chr_gone",
      amountCents: 12990,
      currency: "PEN",
      at: NOW - 100,
      orderNumber: "MG-2026-000007",
      returnedCents: 0,
      openRefund: false,
    })
    expect(kinds(report)).toEqual(["missing_charge", "orphan"])
  })

  it("lists a canceled order's missing charge once", () => {
    const report = classify(
      facts({
        missing: [missing],
        canceled: [
          {
            orderNumber: "MG-2026-000007",
            canceledAt: NOW,
            chargeId: "chr_gone",
          },
        ],
      }),
    )
    expect(kinds(report)).toEqual(["missing_charge"])
  })

  it("passes on how many charges came without metadata", () => {
    expect(classify(facts({ noMetadata: 2 })).noMetadata).toBe(2)
  })

  it("passes on the unmarked count and the problems", () => {
    const report = classify(
      facts({ unmarked: 2, problems: [{ code: "charges_unread" }] }),
    )
    expect(report).toMatchObject({
      unmarked: 2,
      problems: [{ code: "charges_unread" }],
    })
  })
})
