import {
  decideAddFavorite,
  FAVORITES_LIMIT_MESSAGE,
  MAX_FAVORITES,
  toFavoriteList,
} from "../favorites/rules"

describe("decideAddFavorite", () => {
  const base = { published: true, alreadyFavorite: false, count: 0 }

  it("caps the list at 100, as the storefront does", () => {
    expect(MAX_FAVORITES).toEqual(100)
  })

  it("adds a published product to a list with room", () => {
    expect(decideAddFavorite(base)).toEqual("add")
    expect(decideAddFavorite({ ...base, count: 99 })).toEqual("add")
  })

  it("refuses a product that is missing or not published", () => {
    expect(decideAddFavorite({ ...base, published: false })).toEqual(
      "invalid_product",
    )
  })

  it("checks the product before anything else", () => {
    expect(
      decideAddFavorite({
        published: false,
        alreadyFavorite: true,
        count: 100,
      }),
    ).toEqual("invalid_product")
  })

  it("treats an existing favorite as a no-op, even with a full list", () => {
    expect(
      decideAddFavorite({ ...base, alreadyFavorite: true, count: 100 }),
    ).toEqual("already")
  })

  it("refuses the 101st favorite", () => {
    expect(decideAddFavorite({ ...base, count: 100 })).toEqual("limit")
    expect(decideAddFavorite({ ...base, count: 101 })).toEqual("limit")
  })

  it("uses the contract map's copy", () => {
    expect(FAVORITES_LIMIT_MESSAGE).toEqual(
      "Tu lista de favoritos está llena: quita uno para guardar otro.",
    )
  })
})

describe("toFavoriteList", () => {
  const row = (handle: string, status: string, at: string) => ({
    product_id: `prod_${handle}`,
    favorited_at: at,
    product: { id: `prod_${handle}`, handle, status },
  })

  it("keeps published products in the given order and shapes them", () => {
    expect(
      toFavoriteList([
        row("b", "published", "2026-01-02T00:00:00.000Z"),
        row("a", "published", new Date("2026-01-01T00:00:00.000Z") as never),
      ]),
    ).toEqual([
      {
        product_id: "prod_b",
        handle: "b",
        favorited_at: "2026-01-02T00:00:00.000Z",
      },
      {
        product_id: "prod_a",
        handle: "a",
        favorited_at: "2026-01-01T00:00:00.000Z",
      },
    ])
  })

  it("leaves out unpublished products and links without a product", () => {
    expect(
      toFavoriteList([
        row("draft", "draft", "2026-01-02T00:00:00.000Z"),
        {
          product_id: "gone",
          favorited_at: "2026-01-01T00:00:00.000Z",
          product: null,
        },
        row("ok", "published", "2026-01-01T00:00:00.000Z"),
      ]).map((favorite) => favorite.handle),
    ).toEqual(["ok"])
  })
})
