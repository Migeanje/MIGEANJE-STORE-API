import type Redis from "ioredis"
import { setRedisClient } from "../redis-client"
import { revokeCustomerSessions } from "../session-revocation"

type Store = Record<string, string>

// A fake that honors only what the revoker uses: cursor-based SCAN with
// MATCH/COUNT (two keys per page), MGET and DEL. `keys` must never be called.
const fakeRedis = (store: Store) => {
  const calls = { scan: [] as unknown[][], del: [] as string[][] }
  // Real SCAN keeps its position while keys are deleted; a snapshot taken on
  // the first call (cursor 0) gives the fake the same property.
  let snapshot: string[] = []
  const client = {
    keys: jest.fn(() => {
      throw new Error("KEYS is forbidden")
    }),
    scan: jest.fn(async (cursor: string, ...args: unknown[]) => {
      calls.scan.push([cursor, ...args])
      const pattern = String(args[args.indexOf("MATCH") + 1])
      const prefix = pattern.replace(/\\(.)/g, "$1").replace(/\*$/, "")
      if (cursor === "0") {
        snapshot = Object.keys(store).filter((key) => key.startsWith(prefix))
      }
      const all = snapshot
      const start = Number(cursor)
      const page = all.slice(start, start + 2)
      const next = start + 2 >= all.length ? "0" : String(start + 2)
      return [next, page]
    }),
    mget: jest.fn(async (...keys: string[]) =>
      keys.map((key) => store[key] ?? null),
    ),
    del: jest.fn(async (...keys: string[]) => {
      calls.del.push(keys)
      for (const key of keys) {
        delete store[key]
      }
      return keys.length
    }),
  }
  return { client, calls }
}

const session = (actorId: string | null) =>
  JSON.stringify(
    actorId === null
      ? { cookie: {} }
      : {
          cookie: {},
          auth_context: { actor_id: actorId, actor_type: "customer" },
        },
  )

describe("revokeCustomerSessions (ADR 0004 point 8, M3)", () => {
  afterEach(() => setRedisClient(null))

  it("deletes only the sessions whose actor is the customer, across scan pages", async () => {
    const store: Store = {
      "sess:a": session("cus_1"),
      "sess:b": session("cus_2"),
      "sess:c": session("cus_1"),
      "sess:d": session(null),
      "sess:e": "{not json",
      "sess:f": session("cus_1"),
      "other:g": session("cus_1"),
    }
    const { client } = fakeRedis(store)
    setRedisClient(client as unknown as Redis)

    await expect(revokeCustomerSessions("cus_1")).resolves.toBe(3)

    expect(Object.keys(store).sort()).toEqual([
      "other:g",
      "sess:b",
      "sess:d",
      "sess:e",
    ])
    expect(client.keys).not.toHaveBeenCalled()
  })

  it("scans with MATCH and COUNT and honors the Redis prefix", async () => {
    const store: Store = {
      "app1:sess:a": session("cus_1"),
      "sess:b": session("cus_1"),
    }
    const { client, calls } = fakeRedis(store)
    setRedisClient(client as unknown as Redis)

    await expect(revokeCustomerSessions("cus_1", "app1:")).resolves.toBe(1)

    expect(calls.scan[0]).toEqual(["0", "MATCH", "app1:sess:*", "COUNT", 200])
    expect(store).toEqual({ "sess:b": session("cus_1") })
  })

  it("escapes glob characters in the prefix", async () => {
    const { client, calls } = fakeRedis({})
    setRedisClient(client as unknown as Redis)

    await revokeCustomerSessions("cus_1", "a*b[c]:")

    expect(calls.scan[0][2]).toEqual("a\\*b\\[c\\]:sess:*")
  })

  it("returns 0 and deletes nothing when no session matches", async () => {
    const { client, calls } = fakeRedis({ "sess:a": session("cus_2") })
    setRedisClient(client as unknown as Redis)

    await expect(revokeCustomerSessions("cus_1")).resolves.toBe(0)
    expect(calls.del).toEqual([])
  })

  it("refuses an empty customer id so it can never match anonymous sessions", async () => {
    const { client } = fakeRedis({ "sess:a": session("") })
    setRedisClient(client as unknown as Redis)

    await expect(revokeCustomerSessions("")).resolves.toBe(0)
    expect(client.scan).not.toHaveBeenCalled()
  })
})
