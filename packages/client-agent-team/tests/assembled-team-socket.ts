/**
 * The fixture's WebSocket carrier: the served page's own upgrade, with the browser cookie the Host
 * admits, over this process's `node:http`.
 *
 * Why hand-rolled: the Host's multiplexed stream upgrade authenticates with the browser cookie, and
 * the only WebSocket constructors available in a jsdom worker either cannot send a cookie (the WHATWG
 * client) or live in another checkout's dependency tree. The frame layer is the small, boring subset
 * the mux uses - masked client text frames, unmasked server text/close/ping frames, fragmentation
 * included - and nothing else is claimed.
 */
import { randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { Socket } from 'node:net'

/** One text-only client socket with the event surface a carrier consumes. */
export interface FixtureSocket {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(
    event: 'open' | 'error' | 'close' | 'message',
    listener: (event: { data: unknown }) => void,
    options?: { readonly once?: boolean },
  ): void
  removeEventListener(event: 'open' | 'error' | 'close' | 'message', listener: (event: { data: unknown }) => void): void
}

const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

type SocketEvent = 'open' | 'error' | 'close' | 'message'
type Listener = (event: { data: unknown }) => void

/** Encode one client frame: client-to-server frames are always masked. */
function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.byteLength
  const header = length < 126
    ? Buffer.from([0x80 | opcode, 0x80 | length])
    : length < 65_536
      ? Buffer.from([0x80 | opcode, 0x80 | 126, length >> 8, length & 0xff])
      : (() => {
        const bytes = Buffer.alloc(10)
        bytes[0] = 0x80 | opcode
        bytes[1] = 0x80 | 127
        bytes.writeBigUInt64BE(BigInt(length), 2)
        return bytes
      })()
  const mask = randomBytes(4)
  const masked = Buffer.alloc(length)
  for (let index = 0; index < length; index += 1) masked[index] = payload[index]! ^ mask[index % 4]!
  return Buffer.concat([header, mask, masked])
}

/**
 * Open one authenticated text WebSocket to the Host's stream mux.
 * @param url - absolute `ws://` URL the carrier resolved from the Host origin.
 * @param cookie - the browser cookie the launch-token redirect minted.
 * @returns the socket, already connecting.
 */
export function openFixtureSocket(url: string, cookie: string): FixtureSocket {
  const target = new URL(url)
  const listeners = new Map<SocketEvent, Set<Listener>>()
  let readyState = CONNECTING
  let socket: Socket | undefined
  let buffer = Buffer.alloc(0)
  let fragments: Buffer[] = []
  let fragmentsOpcode = 0

  const emit = (event: SocketEvent, payload: { data: unknown }): void => {
    for (const listener of [...listeners.get(event) ?? []]) listener(payload)
  }
  const settle = (state: number, event: SocketEvent, payload: { data: unknown }): void => {
    if (readyState === state) return
    readyState = state
    emit(event, payload)
  }

  /** Consume whole frames out of the inbound buffer. */
  const readFrames = (): void => {
    for (;;) {
      if (buffer.byteLength < 2) return
      const first = buffer[0]!
      const second = buffer[1]!
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffer.byteLength < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.byteLength < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      const maskLength = masked ? 4 : 0
      if (buffer.byteLength < offset + maskLength + length) return
      const mask = masked ? buffer.subarray(offset, offset + 4) : undefined
      const payload = Buffer.from(buffer.subarray(offset + maskLength, offset + maskLength + length))
      if (mask !== undefined) {
        for (let index = 0; index < payload.byteLength; index += 1) payload[index] = payload[index]! ^ mask[index % 4]!
      }
      buffer = buffer.subarray(offset + maskLength + length)
      if (opcode === 0x8) {
        socket?.end()
        settle(CLOSED, 'close', { data: undefined })
        return
      }
      if (opcode === 0x9) {
        // Ping: the peer only needs the pong to keep its liveness probe satisfied.
        socket?.write(encodeFrame(0xa, payload))
        continue
      }
      if (opcode === 0xa) continue
      if (opcode === 0x0) {
        fragments.push(payload)
      } else {
        fragments = [payload]
        fragmentsOpcode = opcode
      }
      if (!fin) continue
      const complete = Buffer.concat(fragments)
      fragments = []
      if (fragmentsOpcode === 0x1) emit('message', { data: complete.toString('utf8') })
    }
  }

  const key = randomBytes(16).toString('base64')
  const request = target.protocol === 'wss:' ? httpsRequest : httpRequest
  const outgoing = request({
    host: target.hostname,
    port: target.port === '' ? (target.protocol === 'wss:' ? 443 : 80) : Number(target.port),
    path: `${target.pathname}${target.search}`,
    headers: {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': key,
      cookie,
    },
  })
  outgoing.on('upgrade', (response, upgraded: Socket, head: Buffer) => {
    if (response.statusCode !== 101) {
      upgraded.destroy()
      settle(CLOSED, 'error', { data: new Error(`fixture socket: upgrade refused with HTTP ${String(response.statusCode)}`) })
      return
    }
    socket = upgraded
    readyState = OPEN
    emit('open', { data: undefined })
    buffer = Buffer.from(head)
    readFrames()
    upgraded.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      readFrames()
    })
    upgraded.on('error', (error: Error) => { settle(CLOSED, 'error', { data: error }) })
    upgraded.on('close', () => { settle(CLOSED, 'close', { data: undefined }) })
  })
  outgoing.on('response', (response) => {
    // No upgrade: the Host answered one ordinary HTTP response and closed the channel.
    response.resume()
    settle(CLOSED, 'error', { data: new Error(`fixture socket: no upgrade, HTTP ${String(response.statusCode)}`) })
  })
  outgoing.on('error', (error: Error) => { settle(CLOSED, 'error', { data: error }) })
  outgoing.end()

  return {
    get readyState() { return readyState },
    send(data: string) {
      if (readyState !== OPEN) throw new Error('fixture socket: send() before the socket is open')
      socket?.write(encodeFrame(0x1, Buffer.from(data, 'utf8')))
    },
    close(code = 1000, reason = '') {
      if (readyState >= CLOSING) return
      readyState = CLOSING
      socket?.write(encodeFrame(0x8, Buffer.concat([
        Buffer.from([(code >> 8) & 0xff, code & 0xff]), Buffer.from(reason, 'utf8'),
      ])))
      socket?.end()
    },
    addEventListener(event: SocketEvent, listener: Listener): void {
      const bucket = listeners.get(event) ?? new Set<Listener>()
      listeners.set(event, bucket)
      bucket.add(listener)
    },
    removeEventListener(event: SocketEvent, listener: Listener): void {
      listeners.get(event)?.delete(listener)
    },
  }
}
