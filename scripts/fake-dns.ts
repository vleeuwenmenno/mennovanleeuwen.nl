// Made-up DNS for checks that need "a server on the internet" without the internet. Importing this
// replaces Node's own lookups in this process (the server has no switch for it): names answer only
// what `names` says, and a connection to PUBLIC_IP lands on PUBLIC_HOST, a loopback address of its
// own, so a stand-in listening there is the public server and one on 127.0.0.1 is the LAN. Any
// other address outside loopback is refused, so nothing leaves the machine.
//
// A check that starts the real server as a child process loads it there too:
//   NODE_OPTIONS=`--import ${import.meta.resolve('./fake-dns.ts')}`, FAKE_DNS='{"ai.example.com":["93.184.216.34"]}'

import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'

export const PUBLIC_IP = '93.184.216.34'
export const PUBLIC_HOST = '127.0.0.2'

/** A name's addresses, or a function that says them anew for each lookup (DNS rebinding). */
export const names: Record<string, string[] | (() => string[])> = process.env.FAKE_DNS ? JSON.parse(process.env.FAKE_DNS) : {}

type Found = { address: string; family: number }
function find(host: string): Found[] {
  if (net.isIP(host)) return [{ address: host, family: net.isIP(host) }]
  if (host === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
  const of = names[host]
  const found = typeof of === 'function' ? of() : (of ?? [])
  if (!found.length) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host })
  return found.map((address) => ({ address, family: net.isIP(address) }))
}

type Options = { all?: boolean } | number
type Done = (err: Error | null, address?: string | Found[], family?: number) => void
const answer = (found: Found[], options: Options, done: Done) => (typeof options === 'object' && options?.all ? done(null, found) : done(null, found[0].address, found[0].family))

dns.lookup = ((host: string, options: Options | Done, done?: Done) => {
  const cb = typeof options === 'function' ? options : done!
  let found: Found[]
  try {
    found = find(host)
  } catch (e) {
    return void process.nextTick(cb, e)
  }
  process.nextTick(() => answer(found, typeof options === 'function' ? {} : options, cb))
}) as unknown as typeof dns.lookup
dns.promises.lookup = (async (host: string, options?: { all?: boolean }) => (options?.all ? find(host) : find(host)[0])) as unknown as typeof dns.promises.lookup
const resolve = (family: number) =>
  async function (host: string) {
    return find(host).filter((a) => a.family === family).map((a) => a.address)
  }
dns.promises.Resolver.prototype.resolve4 = resolve(4) as typeof dns.promises.Resolver.prototype.resolve4
dns.promises.Resolver.prototype.resolve6 = resolve(6) as typeof dns.promises.Resolver.prototype.resolve6

// Every TCP connection of this process, fetch's included, ends up in Socket.connect.
function land(a: Found): Found {
  if (a.address === PUBLIC_IP) return { address: PUBLIC_HOST, family: 4 }
  if (a.address === '::1' || a.address.startsWith('127.')) return a
  throw Object.assign(new Error(`${a.address} is not reachable in this check`), { code: 'ENETUNREACH' })
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const options = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; path?: string; lookup?: (host: string, options: object, done: Done) => void } | undefined
  if (options && typeof options === 'object' && options.host && !options.path) {
    if (net.isIP(options.host)) options.host = land({ address: options.host, family: 4 }).address
    else {
      const look = options.lookup ?? (dns.lookup as unknown as NonNullable<typeof options.lookup>)
      options.lookup = (host, o, done) =>
        look(host, { ...o, all: true }, (err, found) => {
          if (err) return done(err)
          try {
            answer((found as Found[]).map(land), o, done)
          } catch (e) {
            done(e as Error)
          }
        })
    }
  }
  return Reflect.apply(connect, this, args)
} as typeof connect

syncBuiltinESMExports()
