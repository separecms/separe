// TES-464: SEPARE_TRUSTED_PROXIES (off by default) decides whose X-Forwarded-For / X-Real-IP / X-Forwarded-Host /
// X-Forwarded-Proto and CDN geo headers count: client IP (firewall, rate limits, activity, analytics), host (project
// hosts, the previous site address, same-origin checks) and protocol. Spoofed headers are ignored by default.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { clientIp, geoCountry, isTrustedProxy, requestHost, requestOrigin, requestProto, trustedProxies } from '../src/identity/request.ts'

const prev = process.env.SEPARE_TRUSTED_PROXIES
test.after(() => { if (prev === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = prev })

test('the list: addresses, CIDR ranges, loopback and private; invalid entries ignored', () => {
  const warn = console.warn
  const logged: string[] = []
  console.warn = (m: string) => { logged.push(String(m)) }
  try {
    const p = trustedProxies('loopback, 203.0.113.0/24 2001:db8::/32 198.51.100.7, nonsense, 10.0.0.0/99')
    assert.deepEqual(p.invalid, ['nonsense', '10.0.0.0/99'])
    assert.equal(logged.length, 1)
    for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '203.0.113.200', '2001:db8::1', '198.51.100.7']) assert.ok(isTrustedProxy(a, p), a)
    for (const a of ['198.51.100.8', '10.1.2.3', '8.8.8.8', 'garbage']) assert.ok(!isTrustedProxy(a, p), a)
    const priv = trustedProxies('private')
    for (const a of ['10.1.2.3', '172.18.0.4', '192.168.1.1', 'fd00::1', '::ffff:172.20.0.2']) assert.ok(isTrustedProxy(a, priv), a)
    for (const a of ['127.0.0.1', '172.32.0.1', '100.64.0.1']) assert.ok(!isTrustedProxy(a, priv), a)
    // Unset: nothing is trusted, not even in-process requests.
    assert.ok(!isTrustedProxy(undefined, trustedProxies('')))
    assert.ok(isTrustedProxy(undefined, trustedProxies('loopback')), 'in-process requests are loopback peers')
  } finally { console.warn = warn }
})

// ------------------------------------------------------------------------------------------------ through the server
const dir = mkdtempSync(join(tmpdir(), 'separe-proxies-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))
http.get('/__whoami', (c) => c.json({ ip: clientIp(c), host: requestHost(c), proto: requestProto(c), origin: requestOrigin(c), country: geoCountry(c) }))
const SPOOF = { 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '7.7.7.7', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https', 'cf-ipcountry': 'KP' }
async function whoami(peer: string, headers: Record<string, string> = SPOOF) {
  const res = await http.request('http://cms.test/__whoami', { headers: { host: 'cms.test', ...headers } }, { incoming: { socket: { remoteAddress: peer } } } as never)
  return res.json() as Promise<{ ip: string; host: string; proto: string; origin: string; country: string | null }>
}

test('default (unset): spoofed X-Forwarded-* / X-Real-IP / geo headers are ignored', async () => {
  delete process.env.SEPARE_TRUSTED_PROXIES
  assert.deepEqual(await whoami('203.0.113.5'), { ip: '203.0.113.5', host: 'cms.test', proto: 'http', origin: 'http://cms.test', country: null })
  assert.equal((await whoami('127.0.0.1')).ip, '127.0.0.1', 'not even from loopback')
})

test('a peer in the list: its headers count; a peer outside it: ignored', async () => {
  process.env.SEPARE_TRUSTED_PROXIES = '172.16.0.0/12'
  assert.deepEqual(await whoami('172.18.0.3'), { ip: '6.6.6.6', host: 'evil.example', proto: 'https', origin: 'https://evil.example', country: 'KP' })
  assert.deepEqual(await whoami('::ffff:172.18.0.3'), { ip: '6.6.6.6', host: 'evil.example', proto: 'https', origin: 'https://evil.example', country: 'KP' })
  assert.deepEqual(await whoami('198.51.100.9'), { ip: '198.51.100.9', host: 'cms.test', proto: 'http', origin: 'http://cms.test', country: null })
  // X-Real-IP when there is no X-Forwarded-For.
  assert.equal((await whoami('172.18.0.3', { 'x-real-ip': '7.7.7.7' })).ip, '7.7.7.7')
})

test('chains: the rightmost untrusted hop is the client; a client-sent left part is never used', async () => {
  process.env.SEPARE_TRUSTED_PROXIES = '10.0.0.0/8, 192.168.0.0/16'
  // client → CDN edge (appends the client) → load balancer 10.0.0.9 (appends the edge) → Separe; the client prepended a fake.
  const r = await whoami('10.0.0.9', { 'x-forwarded-for': '6.6.6.6, 203.0.113.50, 192.168.4.4' })
  assert.equal(r.ip, '203.0.113.50')
  // Every hop trusted: the leftmost.
  assert.equal((await whoami('10.0.0.9', { 'x-forwarded-for': '10.1.1.1, 192.168.4.4' })).ip, '10.1.1.1')
  // Junk entries are skipped.
  assert.equal((await whoami('10.0.0.9', { 'x-forwarded-for': 'unknown, 203.0.113.51' })).ip, '203.0.113.51')
  // TES-993: a proxy that adds the port of the client (some load balancers do), for IPv4 and IPv6.
  assert.equal((await whoami('10.0.0.9', { 'x-forwarded-for': '6.6.6.6, 203.0.113.52:4711' })).ip, '203.0.113.52')
  assert.equal((await whoami('10.0.0.9', { 'x-forwarded-for': '6.6.6.6, [2001:db8::7]:4711' })).ip, '2001:db8::7')
  // An entry that is no address ends the search: the part left of it may be the client's own claim, and so may X-Real-IP.
  for (const last of ['unknown', 'unix:', '', '203.0.113.52:x']) {
    assert.equal((await whoami('10.0.0.9', { 'x-forwarded-for': `6.6.6.6, ${last}`, 'x-real-ip': '6.6.6.6' })).ip, '10.0.0.9', last)
    assert.equal((await whoami('10.0.0.9', { 'x-forwarded-for': `6.6.6.6, ${last}, 192.168.4.4` })).ip, '192.168.4.4', last)
  }
  // Several X-Forwarded-Host / -Proto values: the one the nearest proxy set (the last).
  const h = await whoami('10.0.0.9', { 'x-forwarded-host': 'spoofed.example, site.example', 'x-forwarded-proto': 'http, https' })
  assert.equal(h.host, 'site.example')
  assert.equal(h.proto, 'https')
})

test('a client rotating X-Forwarded-For stays one address (what the firewall and rate limits key on)', async () => {
  // Default: a client rotating X-Forwarded-For stays one address (the peer).
  delete process.env.SEPARE_TRUSTED_PROXIES
  const ips = new Set<string>()
  for (let i = 0; i < 5; i++) ips.add((await whoami('203.0.113.77', { 'x-forwarded-for': `9.9.9.${i}` })).ip)
  assert.deepEqual([...ips], ['203.0.113.77'])
})

// TES-529: the platform keywords. Fly.io and DigitalOcean App Platform put their own edge address at the right end of
// X-Forwarded-For and the visitor into a header of their own.
test('fly and digitalocean: the platform header from a trusted proxy; the socket address from anyone else', async () => {
  const fly = trustedProxies('fly')
  assert.deepEqual(fly.headers, ['fly-client-ip'])
  assert.deepEqual(fly.invalid, [])
  for (const a of ['172.19.4.2', 'fdaa:0:1::3', '10.0.0.1']) assert.ok(isTrustedProxy(a, fly), a)
  assert.ok(!isTrustedProxy('203.0.113.9', fly))
  assert.deepEqual(trustedProxies('DigitalOcean, 198.51.100.7').headers, ['do-connecting-ip'])

  process.env.SEPARE_TRUSTED_PROXIES = 'fly'
  const viaFly = { 'fly-client-ip': '203.0.113.60', 'x-forwarded-for': '203.0.113.60, 66.241.124.1' }
  assert.equal((await whoami('172.19.4.2', viaFly)).ip, '203.0.113.60', 'trusted proxy: the header, not the edge at the right of X-Forwarded-For')
  assert.equal((await whoami('fdaa:0:1::3', { 'fly-client-ip': '2001:db8::7' })).ip, '2001:db8::7')
  assert.equal((await whoami('203.0.113.9', viaFly)).ip, '203.0.113.9', 'untrusted peer: the socket address')
  assert.equal((await whoami('172.19.4.2', { 'fly-client-ip': 'not an ip', 'x-forwarded-for': '203.0.113.61' })).ip, '203.0.113.61', 'a junk header: X-Forwarded-For as before')
  assert.equal((await whoami('172.19.4.2', { 'do-connecting-ip': '6.6.6.6', 'x-forwarded-for': '203.0.113.62' })).ip, '203.0.113.62', 'another platform\'s header does not count')

  process.env.SEPARE_TRUSTED_PROXIES = 'digitalocean'
  const viaDo = { 'do-connecting-ip': '203.0.113.70', 'x-forwarded-for': '162.159.140.5' }
  assert.equal((await whoami('10.244.1.7', viaDo)).ip, '203.0.113.70')
  assert.equal((await whoami('198.51.100.20', viaDo)).ip, '198.51.100.20', 'untrusted peer: the socket address')
})

test('a platform header spoofed through a generic trusted proxy is ignored', async () => {
  // Caddy or Traefik on a private network pass a client-sent Fly-Client-IP through unchanged: without the keyword it
  // never counts, and X-Forwarded-For (which the proxy appends to) decides.
  process.env.SEPARE_TRUSTED_PROXIES = 'private'
  assert.deepEqual(trustedProxies('private').headers, [])
  const r = await whoami('172.18.0.3', { 'fly-client-ip': '6.6.6.6', 'do-connecting-ip': '7.7.7.7', 'x-forwarded-for': '203.0.113.80' })
  assert.equal(r.ip, '203.0.113.80')
  delete process.env.SEPARE_TRUSTED_PROXIES
  assert.equal((await whoami('203.0.113.81', { 'fly-client-ip': '6.6.6.6', 'do-connecting-ip': '7.7.7.7' })).ip, '203.0.113.81', 'unset: never')
})

