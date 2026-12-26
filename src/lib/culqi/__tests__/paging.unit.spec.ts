import { walkNewestFirst } from "../paging"

const page = (data: unknown[], next?: string) => ({
  kind: "response" as const,
  status: 200,
  body: { data, paging: { next } },
})
const visit = async () => ({ createdAt: 1 })

describe("walkNewestFirst", () => {
  // `after` may mean the other direction: the same page again is no end.
  it("fails on a repeated item", async () => {
    const list = async () => page([{ id: "chr_1" }], "more")
    expect(await walkNewestFirst({ list, visit })).toBe("repeated_item")
  })

  it.each([[null], [{}], [{ id: 7 }], ["chr_1"]])(
    "fails on an unreadable item %j",
    async (item) => {
      const list = async () => page([item])
      expect(await walkNewestFirst({ list, visit })).toBe("unreadable_item")
    },
  )
})
