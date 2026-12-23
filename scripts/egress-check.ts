// Checks server/egress.ts's address rules: which IPv4 and IPv6 addresses count as private, IPv6
// forms that carry an IPv4 address inside (mapped, compatible, SIIT, NAT64, 6to4) judged by that
// address, and that URLs written with them are refused before anything is fetched. Then where an
// admin's requests may go from there: a configured server on a public address leads to public
// addresses only (redirects, mixed and changing DNS answers), one on a private address anywhere.
//
//   node scripts/egress-check.ts
//
// No network: literal addresses, and made-up names with stand-ins on loopback (scripts/fake-dns.ts).
// Exits 1 on any failure.

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { names, PUBLIC_HOST, PUBLIC_IP } from './fake-dns.ts'
import { guardedFetch, isPrivate, publicAddresses, resolveHost, v6Groups } from '../server/egress.ts'
import type { User } from '../server/auth.ts'

let failed = false
const check = (what: string, test: boolean, detail?: unknown) => {
  if (test) console.log('PASS', what)
  else {
    failed = true
    console.log('FAIL', what, detail ?? '')
  }
}

const privateOnes = [
  // IPv4
  '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.1',
  // IPv6 itself
  '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fd00::1', 'fc00::1', 'ff02::1', 'fec0::1', '2001:db8::1', '2001:0:4136:e378::1', '100::1',
  // IPv4-mapped, both ways of writing them (Node's URL parser writes the hex one)
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:c0a8:101', '::ffff:10.0.0.1', '::ffff:a00:1', '0:0:0:0:0:ffff:7f00:1', '::FFFF:7F00:1',
  // IPv4-compatible and SIIT
  '::127.0.0.1', '::7f00:1', '::ffff:0:7f00:1', '::ffff:0:192.168.0.1',
  // NAT64 and 6to4 around a private address, and NAT64's local-use prefix
  '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::8.8.8.8', '2002:7f00:1::1', '2002:c0a8:101::1', '2002:a9fe:a9fe::',
  // Not an address at all: refused
  'nonsense', '1.2.3', '::ffff:999.1.1.1', '1:2:3:4:5:6:7:8:9', '1::2::3',
]
const publicOnes = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2a00:1450:4001:82a::200e', '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::8.8.8.8', '2002:808:808::1']

for (const ip of privateOnes) check(`private: ${ip}`, isPrivate(ip) === true)
for (const ip of publicOnes) check(`public: ${ip}`, isPrivate(ip) === false)

check('v6Groups expands ::', JSON.stringify(v6Groups('::ffff:127.0.0.1')) === JSON.stringify([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]))
check('v6Groups reads hex and dotted alike', JSON.stringify(v6Groups('::ffff:7f00:1')) === JSON.stringify(v6Groups('::ffff:127.0.0.1')))

// Through the URL parser, as the server sees an address someone typed.
for (const raw of ['http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[::ffff:169.254.169.254]/latest/meta-data/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://[2002:7f00:1::1]/', 'http://[::1]/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://localhost/', 'http://app.localhost/']) {
  const url = new URL(raw)
  const refused = await publicAddresses(url).then(
    () => false,
    () => true,
  )
  check(`refused before fetching: ${raw} (${url.hostname})`, refused)
}

const local = await resolveHost('localhost')
check('localhost resolves to 127.0.0.1 without DNS', local.length === 1 && local[0].address === '127.0.0.1')
const aborted = await resolveHost('example.com', AbortSignal.abort())
check('an aborted lookup answers nothing', aborted.length === 0)

// --- an admin's configured server, and where its answers lead ---------------------------------------
// The LAN and the public server share a port, so only the address tells them apart.
let hits: string[] = []
const standIn = (name: string, log: boolean) =>
  createServer((req, res) => {
    if (log) hits.push(req.url ?? '')
    const to = new URL(req.url ?? '/', 'http://x').searchParams.get('to')
    if (to) res.writeHead(307, { Location: to }).end()
    else res.end(name)
  })
const lan = standIn('lan', true)
await new Promise<void>((r) => lan.listen(0, '127.0.0.1', r))
const port = (lan.address() as AddressInfo).port
const web = standIn('public', false)
await new Promise<void>((r) => web.listen(port, PUBLIC_HOST, r))

const admin = { id: 1, admin: true } as User
const member = { id: 2, admin: false } as User
names['mcp.example.com'] = [PUBLIC_IP]
names['other.example.com'] = [PUBLIC_IP]
names['lan.example.com'] = ['127.0.0.1']
names['mixed.example.com'] = [PUBLIC_IP, '127.0.0.1']
const go = async (user: User, host: string, to?: string) => {
  hits = []
  return guardedFetch(user, `http://${host}:${port}/${to ? `?to=${encodeURIComponent(to)}` : ''}`, { signal: AbortSignal.timeout(5000) }, 'configured').then((r) => r.text(), (e: Error) => `refused: ${e.message}`)
}
const inLan = `http://127.0.0.1:${port}/internal`
let said = await go(admin, 'mcp.example.com')
check('admin: a public server answers', said === 'public', said)
said = await go(admin, 'mcp.example.com', `http://other.example.com:${port}/`)
check('admin: a public server may redirect to another public one', said === 'public', said)
for (const [what, to] of [['an address', inLan], ['a name', `http://lan.example.com:${port}/internal`], ['a name with both', `http://mixed.example.com:${port}/internal`], ['localhost', `http://localhost:${port}/internal`], ['after a public hop', `http://other.example.com:${port}/?to=${encodeURIComponent(inLan)}`]]) {
  said = await go(admin, 'mcp.example.com', to)
  check(`admin: a public server redirecting to the LAN (${what}) is refused, nothing sent (${said})`, hits.length === 0 && /^refused: .* is not a public address$/.test(said), hits)
}
said = await go(admin, 'mixed.example.com')
check('admin: a configured server with public and private addresses is reached', said === 'public' || said === 'lan', said)
// Whichever of its addresses takes the first request redirects: only /internal counts.
said = await go(admin, 'mixed.example.com', inLan)
check(`admin: ...and counts as public for its redirects (${said})`, !hits.includes('/internal') && said.startsWith('refused: '), hits)
said = await go(admin, 'mixed.example.com', '/internal')
check(`admin: ...and a redirect on that host goes to its public address only (${said})`, !hits.includes('/internal') && said === 'public', hits)
// DNS rebinding: the first lookup says public, every later one private.
const rebind = () => {
  let asked = 0
  return () => (asked++ ? ['127.0.0.1'] : [PUBLIC_IP])
}
names['rebind.example.com'] = rebind()
said = await go(admin, 'rebind.example.com', '/internal')
check(`admin: DNS that turns private after the check: a redirect stays at the checked address (${said})`, hits.length === 0 && said === 'public', hits)
names['rebind.example.com'] = rebind()
said = await go(admin, 'rebind.example.com', inLan)
check(`admin: ...and that doesn't make the server a private one (${said})`, hits.length === 0 && said.startsWith('refused: '), hits)
said = await go(admin, 'gone.example.com')
check(`admin: a name that doesn't resolve (${said})`, said === `refused: gone.example.com:${port} does not exist`)
said = await go(admin, 'lan.example.com', inLan)
check('admin: a private server may redirect within the LAN', said === 'lan' && hits.includes('/internal'), said)
said = await go(admin, '127.0.0.1', `http://mcp.example.com:${port}/`)
check('admin: a private server may redirect to a public one', said === 'public', said)
hits = []
said = await guardedFetch(admin, `http://mcp.example.com:${port}/?to=${encodeURIComponent(inLan)}`).then((r) => r.text(), (e: Error) => e.message)
check('admin: a request without `trust` is as before', said === 'lan' && hits.length === 1, said)
said = await go(member, 'mcp.example.com')
check('not an admin: a public server answers', said === 'public', said)
for (const [host, to] of [['mcp.example.com', inLan], ['lan.example.com'], ['mixed.example.com'], ['127.0.0.1']]) {
  said = await go(member, host, to)
  check(`not an admin: refused${to ? ' on a redirect to the LAN' : ''}: ${host} (${said})`, hits.length === 0 && /is not a public address$/.test(said), hits)
}
lan.close()
web.close()

console.log(failed ? 'some checks failed' : 'all passed')
process.exit(failed ? 1 : 0)
