import { maskRecipient, maskStreet } from "../order-mask"

describe("maskRecipient (S13.4, F1 rule)", () => {
  it("shows the first name and the initial of the last name", () => {
    expect(maskRecipient("Ana", "Pérez")).toBe("Ana P.")
    expect(maskRecipient("  Ana ", "  Pérez Soto ")).toBe("Ana P.")
  })

  it("shows only the first word of the first name", () => {
    expect(maskRecipient("Ana María", "Pérez")).toBe("Ana P.")
  })

  it("shows only the first name without a last name", () => {
    for (const lastName of [null, undefined, "", "   "]) {
      expect(maskRecipient("Ana", lastName)).toBe("Ana")
    }
  })

  it("is null without a first name", () => {
    for (const firstName of [null, undefined, "", "  "]) {
      expect(maskRecipient(firstName, null)).toBeNull()
      expect(maskRecipient(firstName, "Pérez")).toBeNull()
    }
  })

  it("shows only the letters of the first word, and never an email", () => {
    expect(maskRecipient("Ana,Pérez", "Pérez")).toBe("Ana P.")
    expect(maskRecipient("Ana-María", "Pérez")).toBe("Ana-María P.")
    expect(maskRecipient("D'Angelo", "Pérez")).toBe("D'Angelo P.")
    expect(maskRecipient("ana.perez@mail.com", "Pérez")).toBeNull()
    expect(maskRecipient("987654321", "Pérez")).toBeNull()
    expect(maskRecipient("Ana", "@perez")).toBe("Ana")
  })

  it("does not split a surrogate pair", () => {
    expect(maskRecipient("Ana", "𠮷田")).toBe("Ana 𠮷.")
  })
})

describe("maskStreet (S13.4, F1 rule)", () => {
  it("shows up to six characters and an ellipsis", () => {
    expect(maskStreet("Av. Arequipa 100")).toBe("Av. Ar…")
  })

  it("never shows more than half of a short line", () => {
    expect(maskStreet("Jr. Ica")).toBe("Jr.…")
    expect(maskStreet("Lima")).toBe("Li…")
  })

  it("trims the end of the shown part", () => {
    expect(maskStreet("Calle Los Pinos")).toBe("Calle…")
  })

  it("is null when nothing can be shown", () => {
    for (const line of [null, undefined, "", "   ", "A"]) {
      expect(maskStreet(line)).toBeNull()
    }
  })

  it("does not split a surrogate pair", () => {
    expect(maskStreet("𠮷𠮷𠮷𠮷")).toBe("𠮷𠮷…")
  })
})
