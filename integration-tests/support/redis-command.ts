import { connect } from "node:net"

const encode = (args: string[]): string =>
  `*${args.length}\r\n${args
    .map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`)
    .join("")}`

/**
 * Sends one Redis command and returns its integer reply. Speaks RESP over a
 * plain socket so the tests need no Redis client dependency.
 *
 * Honors the credentials and database of `redisUrl`: when it carries a
 * password (and optionally a username) the helper sends `AUTH` first, and
 * when it names a database (`/<n>`) it sends `SELECT <n>`. Each reply is read
 * in order before the next command. TLS (`rediss:`) is not supported.
 */
export const redisInteger = (
  redisUrl: string,
  ...args: string[]
): Promise<number> => {
  const url = new URL(redisUrl)
  if (url.protocol === "rediss:") {
    return Promise.reject(
      new Error("TLS Redis URLs are not supported by this test helper"),
    )
  }

  const password = decodeURIComponent(url.password)
  const username = decodeURIComponent(url.username)
  const database = url.pathname.replace(/^\//, "")
  const commands: string[][] = []
  if (password) {
    commands.push(username ? ["AUTH", username, password] : ["AUTH", password])
  }
  if (database) {
    commands.push(["SELECT", database])
  }
  commands.push(args)

  return new Promise((resolve, reject) => {
    const socket = connect(Number(url.port || 6379), url.hostname, () => {
      socket.write(commands.map(encode).join(""))
    })
    let received = ""
    let replies = 0
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) {
        return
      }
      settled = true
      socket.destroy()
      fn()
    }
    socket.on("data", (chunk) => {
      if (settled) {
        return
      }
      received += chunk.toString()
      // Every command in this helper gets a single-line reply, so each full
      // line is one reply, in command order.
      const lines = received.split("\r\n")
      lines.pop()
      while (replies < lines.length) {
        const line = lines[replies]
        const isLast = replies === commands.length - 1
        replies += 1
        if (isLast) {
          if (line.startsWith(":")) {
            settle(() => resolve(Number(line.slice(1))))
          } else {
            settle(() => reject(new Error(`Unexpected Redis reply: ${line}`)))
          }
          return
        }
        if (!line.startsWith("+")) {
          settle(() =>
            reject(
              new Error(
                `Redis refused ${commands[replies - 1][0]}: ${line.trim()}`,
              ),
            ),
          )
          return
        }
      }
    })
    socket.on("error", (error) => settle(() => reject(error)))
    socket.on("close", () =>
      settle(() =>
        reject(
          new Error(
            `Redis connection closed before a complete reply (got: ${JSON.stringify(received)})`,
          ),
        ),
      ),
    )
  })
}
