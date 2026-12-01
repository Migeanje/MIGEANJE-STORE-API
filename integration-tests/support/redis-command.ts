import { connect } from "node:net"

/**
 * Sends one Redis command and returns its integer reply. Speaks RESP over a
 * plain socket so the tests need no Redis client dependency.
 */
export const redisInteger = (
  redisUrl: string,
  ...args: string[]
): Promise<number> => {
  const { hostname, port } = new URL(redisUrl)
  const command = `*${args.length}\r\n${args
    .map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`)
    .join("")}`

  return new Promise((resolve, reject) => {
    const socket = connect(Number(port || 6379), hostname, () => {
      socket.write(command)
    })
    let reply = ""
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) {
        return
      }
      settled = true
      fn()
    }
    socket.on("data", (chunk) => {
      if (settled) {
        return
      }
      reply += chunk.toString()
      if (!reply.endsWith("\r\n")) {
        return
      }
      socket.end()
      if (reply.startsWith(":")) {
        settle(() => resolve(Number(reply.slice(1, -2))))
      } else {
        settle(() =>
          reject(new Error(`Unexpected Redis reply: ${reply.trim()}`)),
        )
      }
    })
    socket.on("error", (error) => settle(() => reject(error)))
    socket.on("close", () =>
      settle(() =>
        reject(
          new Error(
            `Redis connection closed before a complete reply (got: ${JSON.stringify(reply)})`,
          ),
        ),
      ),
    )
  })
}
