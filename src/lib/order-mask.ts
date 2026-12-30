/**
 * The masks of the buyer data a public order view shows (F1 rules). They count
 * code points, so a surrogate pair is never split.
 */

/** The letters a word starts with; none for an email typed as a name. */
const leadingLetters = (value: string | null | undefined): string => {
  const [word] = (value ?? "").trim().split(/\s+/)
  if (word.includes("@")) return ""
  return word.match(/^\p{L}[\p{L}\p{M}'’-]*/u)?.[0] ?? ""
}

/**
 * "Ana P.": the first word of the first name and the initial of the last name.
 * Null without a first name.
 */
export const maskRecipient = (
  firstName: string | null | undefined,
  lastName: string | null | undefined,
): string | null => {
  const first = leadingLetters(firstName)
  if (!first) return null
  const [initial] = leadingLetters(lastName)
  return initial ? `${first} ${initial}.` : first
}

/**
 * At most half of the street line, up to six characters, then "…". Null when
 * that leaves nothing to show.
 */
export const maskStreet = (line: string | null | undefined): string | null => {
  const characters = [...(line ?? "").trim()]
  const shown = Math.min(6, Math.floor(characters.length / 2))
  const start = characters.slice(0, shown).join("").trimEnd()
  return start ? `${start}…` : null
}
