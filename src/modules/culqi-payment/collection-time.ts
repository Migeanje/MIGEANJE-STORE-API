/**
 * When a payment collection was created, read from its id: `pay_col_` plus a
 * ULID, whose first 10 characters are the time in milliseconds. No charge of a
 * checkout is older than its collection, so a lookup that starts there needs no
 * stored state.
 */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
// 26 Crockford base32 characters; the first is at most 7 (a 48-bit time).
const COLLECTION_ID = /^pay_col_([0-7][0-9A-HJKMNP-TV-Z]{25})$/i

/** `undefined` for an id that cannot be read or claims a time after `now`. */
export function collectionCreatedAt(
  id: string,
  now: number,
): number | undefined {
  const ulid = COLLECTION_ID.exec(id)?.[1]
  if (!ulid) return undefined
  let time = 0
  for (const character of ulid.slice(0, 10).toUpperCase()) {
    time = time * 32 + CROCKFORD.indexOf(character)
  }
  return time <= now ? time : undefined
}
