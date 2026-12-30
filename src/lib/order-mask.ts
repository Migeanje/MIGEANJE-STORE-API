/**
 * The masks of the buyer data a public order view shows (F1 rules). They count
 * code points, so a surrogate pair is never split.
 */

/**
 * "Ana P.": the first word of the first name and the initial of the last name.
 * Null without a first name.
 */
export const maskRecipient = (
  firstName: string | null | undefined,
  lastName: string | null | undefined,
): string | null => {
  const [first] = (firstName ?? "").trim().split(/\s+/)
  if (!first) return null
  const [initial] = (lastName ?? "").trim()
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
