// The WebSocket server's framing (server/ws.ts) over a real local socket, with frames no browser
// would send: how messages are cut up, and that a peer can't make the server hold more than the
// message limit. No dev server needed. (ComfyUI's reader is checked in scripts/agents-images.ts.)
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { acceptWebSocket, type WsConnection } from '../server/ws.ts'

const MAX = 16 * 1024
const TEXT = 1, BIN = 2, CONT = 0, PING = 9, PONG = 10

const accepted: { ws: WsConnection; socket: Duplex; messages: string[] }[] = []
const http = createServer()
http.on('upgrade', (req, socket, head) => {
  const ws = acceptWebSocket(req, socket, head, { maxMessage: MAX })!
  const messages: string[] = []
  ws.onMessage = (t) => messages.push(t)
  accepted.push({ ws, socket, messages })
})
await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))

/** One masked client frame. */
function frame(op: number, body: string | Buffer, fin = true) {
  const b = Buffer.from(body as string), mask = Buffer.from([1, 2, 3, 4])
  const head = b.length < 126 ? Buffer.from([0, 0x80 | b.length]) : Buffer.from([0, 0x80 | 126, b.length >> 8, b.length & 255])
  head[0] = (fin ? 0x80 : 0) | op
  return Buffer.concat([head, mask, Buffer.from(b.map((x, i) => x ^ mask[i & 3]))])
}
const times = (n: number, f: Buffer) => Buffer.concat(Array.from({ length: n }, () => f))

async function until(what: string, ok: () => boolean) {
  const end = Date.now() + 5000
  while (!ok()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

/** A raw peer that keeps its own side open after the server's FIN, as a hostile one would. */
async function peer() {
  const c = connect({ port: (http.address() as AddressInfo).port, host: '127.0.0.1', allowHalfOpen: true })
  c.on('error', () => {})
  let bytes = Buffer.alloc(0)
  c.on('data', (d) => { bytes = Buffer.concat([bytes, d]) })
  c.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: eA==\r\n\r\n')
  await until('upgrade', () => bytes.includes('\r\n\r\n'))
  bytes = bytes.subarray(bytes.indexOf('\r\n\r\n') + 4)
  /** What the server sent back so far (all of it small). */
  const frames = () => {
    const out: { op: number; body: Buffer }[] = []
    for (let at = 0; at + 2 <= bytes.length; at += 2 + bytes[at + 1]) out.push({ op: bytes[at] & 15, body: bytes.subarray(at + 2, at + 2 + bytes[at + 1]) })
    return out
  }
  return {
    ...accepted.at(-1)!,
    c,
    frames,
    async closed() {
      await until('close frame', () => frames().some((f) => f.op === 8))
      return frames().find((f) => f.op === 8)!.body.readUInt16BE(0)
    },
  }
}
type Peer = Awaited<ReturnType<typeof peer>>

let failed = 0
async function check(name: string, run: (p: Peer) => Promise<void>) {
  const p = await peer()
  try {
    await run(p)
    console.log(`PASS ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL ${name}: ${(e as Error).message}`)
  }
  p.c.destroy()
  p.socket.destroy()
}
/** Sends `sent` and expects exactly these messages, on a connection that stays open. */
const arrives = (sent: Buffer[], want: string[]) => async (p: Peer) => {
  for (const b of sent) p.c.write(b)
  await until('messages', () => p.messages.length >= want.length || !p.ws.open)
  assert.ok(p.ws.open, 'still open')
  assert.ok(p.messages.length === want.length && p.messages.every((m, i) => m === want[i]), 'the messages as sent')
}
/** Sends `sent` and expects the connection closed with `code`, and no message. */
const refused = (sent: Buffer, code: number) => async (p: Peer) => {
  p.c.write(sent)
  assert.equal(await p.closed(), code)
  assert.deepEqual(p.messages, [])
}

const parts = [frame(TEXT, 'one ', false), frame(CONT, 'two ', false), frame(CONT, '', false), frame(CONT, 'three')]
await check('a fragmented message arrives whole, and the next one too', arrives([...parts, frame(TEXT, 'next'), ...parts], ['one two three', 'next', 'one two three']))
await check('split over TCP packets anywhere', async (p) => {
  const all = Buffer.concat(parts)
  for (const byte of all) {
    p.c.write(Buffer.from([byte]))
    await new Promise((r) => setImmediate(r))
  }
  await until('message', () => p.messages.length > 0)
  assert.deepEqual(p.messages, ['one two three'])
})
const ship = Buffer.from('é🚀')
await check('a character split over fragments', arrives([...ship].map((b, i) => frame(i ? CONT : TEXT, Buffer.from([b]), i === ship.length - 1)), ['é🚀']))
await check('a binary message closes 1003 where nobody takes them', refused(frame(BIN, Buffer.from([1, 2])), 1003))
await check('and arrives whole where somebody does, in one frame or in pieces, text beside it', async (p) => {
  const got: string[] = []
  p.ws.onBinary = (d) => got.push(d.toString('hex'))
  p.c.write(Buffer.concat([frame(BIN, Buffer.from([1, 2, 255])), frame(BIN, Buffer.from([3]), false), frame(CONT, Buffer.from([4, 254])), frame(TEXT, 'text')]))
  await until('all three', () => got.length === 2 && p.messages.length === 1)
  assert.deepEqual([got, p.messages], [['0102ff', '0304fe'], ['text']])
  p.ws.sendBinary(Buffer.from([9, 8]))
  await until('one back', () => p.frames().some((f) => f.op === BIN && f.body.toString('hex') === '0908'))
})
await check('a ping between fragments is answered', async (p) => {
  await arrives([frame(TEXT, 'a', false), frame(PING, 'hi'), frame(CONT, 'b')], ['ab'])(p)
  await until('pong', () => p.frames().some((f) => f.op === PONG && f.body.toString() === 'hi'))
})
await check('a new text frame in the middle of a message closes 1002', refused(Buffer.concat([frame(TEXT, 'a', false), frame(TEXT, 'b')]), 1002))
await check('a continuation of nothing closes 1002', refused(frame(CONT, 'a'), 1002))

const half = 'x'.repeat(MAX / 2)
await check('a whole message exactly at the limit', arrives([frame(TEXT, half + half)], [half + half]))
await check('a fragmented message exactly at the limit', arrives([frame(TEXT, half, false), frame(CONT, half)], [half + half]))
await check('a whole message one byte over closes 1009', refused(frame(TEXT, `${half}${half}x`), 1009))
await check('a fragmented message one byte over closes 1009', refused(Buffer.concat([frame(TEXT, half, false), frame(CONT, half, false), frame(CONT, 'x')]), 1009))

await check('a flood of empty continuation frames closes 1008', refused(Buffer.concat([frame(TEXT, '', false), times(20_000, frame(CONT, '', false))]), 1008))
await check('a flood of 1-byte continuation frames closes 1008', refused(Buffer.concat([frame(TEXT, 'x', false), times(10_000, frame(CONT, 'x', false))]), 1008))

await check('pings whose pongs are never read queue only a few', async (p) => {
  p.c.pause()
  const pings = times(10_000, frame(PING, ''))
  let most = 0
  for (let i = 0; i < 200 && !p.socket.destroyed; i++) {
    p.c.write(pings)
    await new Promise((r) => setImmediate(r))
    most = Math.max(most, p.socket.writableLength)
  }
  await until('pings read', () => p.c.writableLength === 0 || p.socket.destroyed)
  most = Math.max(most, p.socket.writableLength)
  assert.ok(most < 16 * 1024, `${most} bytes of pongs queued`)
})
await check('nothing is kept of what arrives after the close', async (p) => {
  p.ws.close(1000)
  for (let i = 0; i < 20; i++) p.c.write(Buffer.alloc(64 * 1024))
  await until('all sent', () => p.c.writableLength === 0)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal((p.ws as unknown as { buf: Buffer }).buf.length, 0)
})
await check('a peer that ends its side without a close frame is let go', async (p) => {
  p.c.end()
  await until('the socket closed', () => p.socket.destroyed)
  assert.equal(p.ws.open, false)
})

http.close()
if (failed) process.exitCode = 1
console.log(failed ? `${failed} failed` : 'WebSocket framing: all passed')
