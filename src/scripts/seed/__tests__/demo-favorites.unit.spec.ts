import { favoritedAtFor } from "../demo"

const NOW = Date.UTC(2026, 11, 1, 12, 0)
const MINUTE = 60_000

describe("favoritedAtFor", () => {
  it("dates a fresh seed one minute apart, first slug newest", () => {
    expect(favoritedAtFor(0, new Map(), NOW)).toBe(NOW)
    expect(favoritedAtFor(1, new Map([[0, NOW]]), NOW)).toBe(NOW - MINUTE)
  })

  it("puts a re-added second slug behind an old first slug", () => {
    const first = NOW - 10 * MINUTE

    const at = favoritedAtFor(1, new Map([[0, first]]), NOW)

    expect(at).toBeLessThan(first)
  })

  it("puts a re-added first slug ahead of an existing second slug", () => {
    const second = NOW + 5 * MINUTE

    const at = favoritedAtFor(0, new Map([[1, second]]), NOW)

    expect(at).toBeGreaterThan(second)
  })

  it("lands between its neighbours when both exist", () => {
    const newer = NOW - 10 * MINUTE
    const older = newer - 30_000

    const at = favoritedAtFor(
      1,
      new Map([
        [0, newer],
        [2, older],
      ]),
      NOW,
    )

    expect(at).toBeLessThan(newer)
    expect(at).toBeGreaterThan(older)
  })
})
