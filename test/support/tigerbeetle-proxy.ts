import { connect, createServer, type AddressInfo, type Socket } from 'node:net'

/**
 * A stand-in for the network between a client and TigerBeetle: it counts
 * the requests that pass, and can lose what is sent or hold it back.
 *
 * Every message starts with 256 bytes that hold its size, what it is and
 * the id of the client that sent it (`message_header.zig`, 0.18.1).
 */
const HEADER = 256
const SIZE_AT = 96
const COMMAND_AT = 114
const CLIENT_AT = 160
const REQUEST = 5

export interface TigerBeetleProxy {
  /** What a client connects to. */
  address: string
  /** Requests that clients sent, a client's first hello included. */
  requests: number
  /** Ids of the clients that sent them. */
  clients: Set<string>
  /**
   * `answers`: clients connected now hear nothing more, though TigerBeetle
   * gets what they send. `everything`: nothing passes for anybody.
   */
  lose(what: 'answers' | 'everything' | 'nothing'): void
  /** Keeps what clients send from here on, as a slow network does. */
  hold(): void
  /** Lets TigerBeetle have it. */
  release(): void
  close(): Promise<void>
}

export async function startProxy(target: string): Promise<TigerBeetleProxy> {
  const [host, port] = target.split(':')
  const sockets = new Set<Socket>()
  let deaf = new Set<Socket>()
  let down = false
  let held: (() => void)[] | null = null

  const server = createServer((client) => {
    const upstream = connect(Number(port), host)
    let unread = Buffer.alloc(0)

    client.on('data', (chunk) => {
      if (down) return
      if (held) held.push(() => upstream.write(chunk))
      else upstream.write(chunk)
      unread = Buffer.concat([unread, chunk])
      while (unread.length >= HEADER) {
        const size = unread.readUInt32LE(SIZE_AT)
        if (unread.length < size) break
        if (unread[COMMAND_AT] === REQUEST) {
          proxy.requests += 1
          proxy.clients.add(unread.toString('hex', CLIENT_AT, CLIENT_AT + 16))
        }
        unread = unread.subarray(size)
      }
    })
    upstream.on('data', (chunk) => {
      if (!down && !deaf.has(client)) client.write(chunk)
    })
    for (const [socket, other] of [
      [client, upstream],
      [upstream, client],
    ]) {
      sockets.add(socket)
      // A client that is closed drops its connection, which is expected
      socket.on('error', () => {})
      socket.on('close', () => {
        sockets.delete(socket)
        other.destroy()
      })
    }
  })
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  )

  const proxy: TigerBeetleProxy = {
    address: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests: 0,
    clients: new Set(),
    lose(what) {
      down = what === 'everything'
      deaf = what === 'answers' ? new Set(sockets) : new Set()
    },
    hold() {
      held = []
    },
    release() {
      for (const pass of held ?? []) pass()
      held = null
    },
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
  return proxy
}
