// TES-399 (0.79): the reachability probe (src/lib/reach-probe.ts), the module the Separe route POST /v1/reach-probe and
// the website's /api/reach share. Server-side request forgery refusals (private, reserved, IPv4-mapped and other
// embedded IPv6 forms, mixed record sets, DNS rebinding, local names), the redirect rule, the body cap, the timeout,
// the HTTP handler (method, media type, size, input) and the rate limits. Every connection goes to a local server:
// a fake resolver answers public addresses and `dial` sends the connection to 127.0.0.1.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createServer as createTlsServer } from 'node:https'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import {
  isPublicAddress, parseProbeHost, parseProbeBody, probeReach, handleReachProbe, createProbeLimits, createRateLimiter, clientKey,
  sameCheckPathOverHttps, hasIpv6Route, BODY_CAP, CHECK_PATH, type ProbeDeps,
} from '../src/lib/reach-probe.ts'

const TOKEN = 'abcDEF123_-token'
const PUBLIC4 = '93.184.215.14', PUBLIC6 = '2606:2800:21f:cb07:6820:80da:af6b:8b2c'

type Handler = (req: IncomingMessage, res: ServerResponse) => void
const servers: Server[] = []
async function listen(handler: Handler): Promise<number> {
  const s = createServer(handler)
  servers.push(s)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return (s.address() as AddressInfo).port
}
const tmp = mkdtempSync(join(tmpdir(), 'separe-reach-'))
after(() => { for (const s of servers) s.close(); rmSync(tmp, { recursive: true, force: true }) })

/** Deps for a host whose A record is PUBLIC4 (and AAAA PUBLIC6 when `v6`), served by local ports. */
function deps(o: { http: number; https?: number; v4?: string[]; v6?: string[]; timeoutMs?: number }): ProbeDeps & { dialed: string[]; lookups: number } {
  const d = {
    dialed: [] as string[], lookups: 0,
    resolve4: async () => { d.lookups++; return o.v4 ?? [PUBLIC4] },
    resolve6: async () => { d.lookups++; return o.v6 ?? [] },
    dial: (address: string, port: number) => { d.dialed.push(`${address}:${port}`); return { host: '127.0.0.1', port: port === 443 ? o.https ?? 1 : o.http } },
    ipv6Route: async () => true,
    timeoutMs: o.timeoutMs,
  }
  return d
}
const input = (host = 'cms.example.net', token = TOKEN) => parseProbeBody({ host, token })

test('only public addresses pass: special IPv4 ranges, IPv6 outside global unicast, embedded IPv4 forms', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', PUBLIC4, '2001:4860:4860::8888', '2606:4700::1111', PUBLIC6]) assert.equal(isPublicAddress(ip), true, ip)
  const refused = [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.170', '192.0.2.1',
    '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.51.100.7', '203.0.113.7', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:8.8.8.8', '::ffff:a00:1', '::7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::808:808',
    '2002:7f00:1::', '2002:808:808::', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '3fff::1', '100::1', 'fc00::1', 'fd12:3456::1',
    'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', '[2001:4860:4860::8888]', '010.0.0.1', '0x7f.0.0.1', '127.1', '2130706433', 'localhost', '', 'example.com',
  ]
  for (const ip of refused) assert.equal(isPublicAddress(ip), false, ip)
  assert.equal(isPublicAddress(null), false)
  assert.equal(isPublicAddress(42), false)
})

test('the host is a name or an IP literal: no URLs, ports, paths, local or reserved names', () => {
  assert.deepEqual(parseProbeHost('CMS.Example.com.'), { host: 'cms.example.com', literal: 0 })
  assert.deepEqual(parseProbeHost('203.0.113.7'), { host: '203.0.113.7', literal: 4 }) // classified later (not public)
  assert.deepEqual(parseProbeHost('[2001:4860:4860::8888]'), { host: '2001:4860:4860::8888', literal: 6 })
  assert.deepEqual(parseProbeHost('2001:4860:4860:0000:0:0:0:8888'), { host: '2001:4860:4860::8888', literal: 6 }, 'one spelling')
  for (const odd of ['fe80::1%eth0', '[::ffff:10.0.0.1]']) {
    try { const r = parseProbeHost(odd); assert.equal(isPublicAddress(r.host), false, odd) } catch (e) { assert.equal((e as { code?: string }).code, 'invalid_host', odd) }
  }
  assert.deepEqual(parseProbeHost('xn--bcher-kva.example.de'), { host: 'xn--bcher-kva.example.de', literal: 0 })
  for (const bad of [
    'http://cms.example.com', 'cms.example.com:8080', 'cms.example.com/x', 'user@cms.example.com', 'cms', 'localhost', 'a.localhost', 'printer.local',
    'db.internal', 'x.home.arpa', '1.0.0.127.in-addr.arpa', 'x.invalid', 'x.test', 'abc.onion', '127.1', '1.2.3', 'cms.123', '[10.0.0.1]', '[cms.example.com]',
    '-a.example.com', 'a_b.example.com', `${'a'.repeat(64)}.example.com`, `${'a.'.repeat(130)}com`, ' ', 42, null, undefined, ['cms.example.com'],
  ]) assert.throws(() => parseProbeHost(bad), (e: { code?: string }) => e.code === 'invalid_host', String(bad))
  assert.throws(() => parseProbeBody({ host: 'cms.example.com', token: 'short' }), (e: { code?: string }) => e.code === 'invalid_token')
  assert.throws(() => parseProbeBody({ host: 'cms.example.com', token: '../../etc/passwd' }), (e: { code?: string }) => e.code === 'invalid_token')
  assert.throws(() => parseProbeBody({ host: 'cms.example.com', token: TOKEN, port: 22 }), (e: { code?: string }) => e.code === 'bad_request')
  assert.throws(() => parseProbeBody([]), (e: { code?: string }) => e.code === 'bad_request')
})

test('a round-trip: the token comes back over IPv4; no AAAA record is not tested; only these fields are answered', async () => {
  const seen: { url?: string; host?: string }[] = []
  const port = await listen((req, res) => { seen.push({ url: req.url, host: req.headers.host }); res.end(req.url === `${CHECK_PATH}${TOKEN}` ? `${TOKEN}\n` : 'no') })
  const d = deps({ http: port })
  const r = await probeReach(input(), d)
  assert.equal(r.results.length, 2)
  const [v4, v6] = r.results
  assert.deepEqual(Object.keys(v4).sort(), ['error', 'family', 'ms', 'status', 'tokenMatched'])
  assert.deepEqual({ ...v4, ms: 0 }, { family: 4, status: 200, tokenMatched: true, error: null, ms: 0 })
  assert.deepEqual({ ...v6, ms: 0 }, { family: 6, status: null, tokenMatched: false, error: 'no_address', ms: 0 })
  assert.deepEqual(d.dialed, [`${PUBLIC4}:80`], 'port 80 of the checked address, nothing else')
  assert.deepEqual(seen, [{ url: `${CHECK_PATH}${TOKEN}`, host: 'cms.example.net' }])
  assert.equal(d.lookups, 2, 'one A and one AAAA lookup')

  // Another server answers: the status, no match, never the body.
  const other = await listen((_q, res) => { res.writeHead(404); res.end('<html>secret page</html>') })
  const o = await probeReach(input(), deps({ http: other }))
  assert.deepEqual({ ...o.results[0], ms: 0 }, { family: 4, status: 404, tokenMatched: false, error: null, ms: 0 })
  assert.doesNotMatch(JSON.stringify(o), /secret/)

  // IPv6: the AAAA record's address, the same rules.
  const both = deps({ http: port, v6: [PUBLIC6] })
  const b = await probeReach(input(), both)
  assert.equal(b.results[1].tokenMatched, true)
  assert.ok(both.dialed.includes(`${PUBLIC6}:80`))
})

test('server-side request forgery: private, mapped and mixed answers are never contacted; DNS is asked once (no rebinding)', async () => {
  const port = await listen((_q, res) => res.end(TOKEN))
  const cases: [string, Partial<{ v4: string[]; v6: string[] }>][] = [
    ['loopback A', { v4: ['127.0.0.1'] }],
    ['private A', { v4: ['10.0.0.5'] }],
    ['metadata A', { v4: ['169.254.169.254'] }],
    ['mixed A', { v4: [PUBLIC4, '192.168.1.1'] }],
    ['private first', { v4: ['192.168.1.1', PUBLIC4] }],
  ]
  for (const [name, c] of cases) {
    const d = deps({ http: port, ...c })
    const r = await probeReach(input(), d)
    assert.equal(r.results[0].error, 'not_public', name)
    assert.equal(r.results[0].tokenMatched, false, name)
    assert.deepEqual(d.dialed, [], `${name}: nothing was dialed`)
  }
  for (const v6 of [['::1'], ['::ffff:127.0.0.1'], ['::ffff:7f00:1'], ['64:ff9b::a00:1'], ['2002:a00:1::1'], ['fd00::1'], ['fe80::1'], [PUBLIC6, 'fc00::1'], ['10.0.0.1']]) {
    const d = deps({ http: port, v4: [], v6 })
    const r = await probeReach(input(), d)
    assert.equal(r.results[1].error, 'not_public', v6.join(','))
    assert.deepEqual(d.dialed, [], v6.join(','))
  }
  // An IPv6 answer in the A list (a broken resolver) is refused too.
  const wrongFamily = deps({ http: port, v4: [PUBLIC6] })
  assert.equal((await probeReach(input(), wrongFamily)).results[0].error, 'not_public')

  // Rebinding: the resolver answers a public address first and loopback afterwards. The probe resolves once and
  // connects to the address it checked.
  let n = 0
  const dialed: string[] = []
  const rebind: ProbeDeps = {
    resolve4: async () => (n++ === 0 ? [PUBLIC4] : ['127.0.0.1']), resolve6: async () => [],
    dial: (address, p) => { dialed.push(address); return { host: '127.0.0.1', port: p === 80 ? port : 1 } },
  }
  const r = await probeReach(input(), rebind)
  assert.equal(n, 1)
  assert.deepEqual(dialed, [PUBLIC4])
  assert.equal(r.results[0].tokenMatched, true)

  // IP literals: classified directly, no lookup.
  assert.throws(() => input('[::ffff:127.0.0.1]'), (e: { code?: string }) => e.code === 'invalid_host', 'a dotted IPv4 tail is refused as input')
  for (const host of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '[::1]', '[::ffff:7f00:1]', '[fe80::1]', '203.0.113.7']) {
    const d = deps({ http: port })
    const res = await probeReach(input(host), d)
    const fam = host.startsWith('[') ? 1 : 0
    assert.equal(res.results[fam].error, 'not_public', host)
    assert.equal(res.results[1 - fam].error, 'no_address', host)
    assert.equal(d.lookups, 0, `${host}: no DNS for a literal`)
    assert.deepEqual(d.dialed, [], host)
  }
  const lit = deps({ http: port })
  assert.equal((await probeReach(input(PUBLIC4), lit)).results[0].tokenMatched, true)
  assert.deepEqual(lit.dialed, [`${PUBLIC4}:80`])

  // No record and DNS failures.
  const nx: ProbeDeps = { resolve4: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }, resolve6: async () => { throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }) } }
  const res = await probeReach(input(), nx)
  assert.deepEqual(res.results.map((x) => x.error), ['no_address', 'dns'])
})

test('redirects: only to the same check path over HTTPS on the same host, port 443, to the checked address; never a second one', async (t) => {
  assert.equal(sameCheckPathOverHttps(`https://cms.example.net${CHECK_PATH}${TOKEN}`, 'cms.example.net', 0, TOKEN), `${CHECK_PATH}${TOKEN}`)
  assert.equal(sameCheckPathOverHttps(`https://CMS.example.net.${CHECK_PATH}${TOKEN}?x=1`, 'cms.example.net', 0, TOKEN), `${CHECK_PATH}${TOKEN}`)
  assert.equal(sameCheckPathOverHttps(`https://[2001:4860:4860::8888]${CHECK_PATH}${TOKEN}`, '2001:4860:4860::8888', 6, TOKEN), `${CHECK_PATH}${TOKEN}`)
  for (const bad of [
    `http://cms.example.net${CHECK_PATH}${TOKEN}`, `https://other.example.net${CHECK_PATH}${TOKEN}`, `https://cms.example.net:8443${CHECK_PATH}${TOKEN}`,
    `https://cms.example.net:443.evil.test${CHECK_PATH}${TOKEN}`, `https://cms.example.net${CHECK_PATH}other-token-1`, `https://cms.example.net/admin/`,
    `https://user:pw@cms.example.net${CHECK_PATH}${TOKEN}`, `//127.0.0.1${CHECK_PATH}${TOKEN}`, `/other`, `https://127.0.0.1${CHECK_PATH}${TOKEN}`, 'javascript:alert(1)', '',
  ]) assert.equal(sameCheckPathOverHttps(bad, 'cms.example.net', 0, TOKEN), null, bad)

  // Refused redirects: the status, no match, and only port 80 was dialed.
  const elsewhere = await listen((_q, res) => { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end() })
  const d = deps({ http: elsewhere })
  const r = await probeReach(input(), d)
  assert.deepEqual({ ...r.results[0], ms: 0 }, { family: 4, status: 302, tokenMatched: false, error: 'redirect_refused', ms: 0 })
  assert.deepEqual(d.dialed, [`${PUBLIC4}:80`])

  // The allowed redirect, to a local HTTPS server with a throwaway certificate.
  const key = join(tmp, 'key.pem'), cert = join(tmp, 'cert.pem')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=cms.example.net'], { stdio: 'ignore' })
  if (made.status !== 0) { t.skip('openssl not available'); return }
  let tls = 0
  const https = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    tls++
    if (req.url === `${CHECK_PATH}${TOKEN}`) res.end(TOKEN)
    else { res.writeHead(301, { location: `https://cms.example.net${CHECK_PATH}${TOKEN}` }); res.end() }
  })
  servers.push(https as unknown as Server)
  await new Promise<void>((r2) => https.listen(0, '127.0.0.1', r2))
  const httpsPort = (https.address() as AddressInfo).port
  const port = await listen((_q, res) => { res.writeHead(308, { location: `https://cms.example.net${CHECK_PATH}${TOKEN}` }); res.end() })
  const ok = deps({ http: port, https: httpsPort })
  const followed = await probeReach(input(), ok)
  assert.deepEqual({ ...followed.results[0], ms: 0 }, { family: 4, status: 200, tokenMatched: true, error: null, ms: 0 })
  assert.deepEqual(ok.dialed, [`${PUBLIC4}:80`, `${PUBLIC4}:443`], 'the same checked address, port 443')
  // A second redirect (HTTPS answering 301 again) is not followed.
  const twice = await listen((_q, res) => { res.writeHead(301, { location: `https://cms.example.net${CHECK_PATH}${TOKEN}` }); res.end() })
  const tlsLoop = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_q, res) => { res.writeHead(301, { location: `https://cms.example.net${CHECK_PATH}${TOKEN}` }); res.end() })
  servers.push(tlsLoop as unknown as Server)
  await new Promise<void>((r2) => tlsLoop.listen(0, '127.0.0.1', r2))
  const d2 = deps({ http: twice, https: (tlsLoop.address() as AddressInfo).port })
  const second = await probeReach(input(), d2)
  assert.deepEqual({ ...second.results[0], ms: 0 }, { family: 4, status: 301, tokenMatched: false, error: null, ms: 0 })
  assert.equal(d2.dialed.length, 2)
  assert.ok(tls >= 1)
})

test('the body: read up to 128 bytes, a longer one is not a token; the timeout and refused connections', async () => {
  const exact = await listen((_q, res) => res.end(TOKEN + ' '.repeat(BODY_CAP - TOKEN.length)))
  assert.equal((await probeReach(input(), deps({ http: exact }))).results[0].tokenMatched, true)
  const declared = await listen((_q, res) => { res.writeHead(200, { 'content-length': String(BODY_CAP + 1) }); res.end(TOKEN + ' '.repeat(BODY_CAP + 1 - TOKEN.length)) })
  assert.deepEqual({ ...(await probeReach(input(), deps({ http: declared }))).results[0], ms: 0 }, { family: 4, status: 200, tokenMatched: false, error: 'too_large', ms: 0 })
  let sent = 0
  const chunked = await listen((_q, res) => {
    res.writeHead(200)
    const timer = setInterval(() => { sent += 64; if (!res.write(TOKEN.padEnd(64, 'x'))) { /* back-pressure */ } if (sent > 64 * 1024) { clearInterval(timer); res.end() } }, 1)
    res.on('close', () => clearInterval(timer))
  })
  const big = await probeReach(input(), deps({ http: chunked }))
  assert.equal(big.results[0].error, 'too_large')
  assert.ok(sent < 64 * 1024, 'the probe stopped reading long before the end')

  const hang = await listen(() => { /* never answers */ })
  const t0 = Date.now()
  const slow = await probeReach(input(), deps({ http: hang, timeoutMs: 300 }))
  assert.equal(slow.results[0].error, 'timeout')
  assert.ok(Date.now() - t0 < 2000)
  // A slow body counts against the same budget.
  const drip = await listen((_q, res) => { res.writeHead(200); res.write(TOKEN.slice(0, 4)) })
  assert.equal((await probeReach(input(), deps({ http: drip, timeoutMs: 300 }))).results[0].error, 'timeout')

  const closed = await listen(() => {})
  servers.at(-1)!.close()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal((await probeReach(input(), deps({ http: closed }))).results[0].error, 'refused')

  const garbage = createServer()
  garbage.on('connection', (s) => s.end('NOT HTTP\r\n\r\n'))
  servers.push(garbage)
  await new Promise<void>((r) => garbage.listen(0, '127.0.0.1', r))
  assert.equal((await probeReach(input(), deps({ http: (garbage.address() as AddressInfo).port }))).results[0].error, 'bad_response')
})

const post = (body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }, method = 'POST') =>
  new Request('http://probe.test/api/reach', { method, headers, ...(method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })

test('the handler: POST with JSON only, a small body, exact fields; no body or address in the answer', async () => {
  const port = await listen((_q, res) => res.end(TOKEN))
  const limits = createProbeLimits()
  const call = (req: Request, ip = '198.51.100.1') => handleReachProbe(req, { clientIp: ip, limits, deps: deps({ http: port }) })
  const get = await call(post(null, {}, 'GET'))
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal((await call(post({ host: 'cms.example.net', token: TOKEN }, { 'content-type': 'text/plain' }))).status, 415, 'a simple cross-site form post is refused')
  assert.equal((await call(post('x'.repeat(2000)))).status, 413)
  assert.equal((await call(post('{nope'))).status, 400)
  const bad = await call(post({ host: 'http://169.254.169.254/', token: TOKEN }))
  assert.equal(bad.status, 422)
  assert.equal((await bad.json()).error.code, 'invalid_host')
  const ok = await call(post({ host: 'cms.example.net', token: TOKEN }))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  const text = await ok.text()
  assert.deepEqual(Object.keys(JSON.parse(text)), ['results'])
  assert.doesNotMatch(text, new RegExp(`${PUBLIC4.replace(/\./g, '\\.')}|127\\.0\\.0\\.1|${TOKEN}`), 'neither the address nor the body')
})

/** A throwaway certificate for cms.example.net (null without openssl). */
function cert(): { key: Buffer; cert: Buffer } | null {
  const key = join(tmp, 'sni-key.pem'), crt = join(tmp, 'sni-cert.pem')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '1', '-subj', '/CN=cms.example.net'], { stdio: 'ignore' })
  return made.status === 0 ? { key: readFileSync(key), cert: readFileSync(crt) } : null
}

test('without a dial stub the connection goes to the checked address: Host and SNI carry the name', async (t) => {
  const c = cert()
  if (!c) { t.skip('openssl not available'); return }
  const sni: (string | false)[] = []
  const tls = createTlsServer(c, (_q, res) => res.end(TOKEN))
  tls.on('secureConnection', (sock) => sni.push((sock as unknown as { servername: string | false }).servername))
  servers.push(tls as unknown as Server)
  await new Promise<void>((r) => tls.listen(0, '127.0.0.1', r))
  const tlsPort = (tls.address() as AddressInfo).port
  const hosts: (string | undefined)[] = []
  const http = await listen((q, res) => { hosts.push(q.headers.host); res.writeHead(301, { location: `https://cms.example.net${CHECK_PATH}${TOKEN}` }); res.end() })
  // The probe builds the options; this stand-in only moves the socket to the local servers and records what it got.
  const seen: Record<string, unknown>[] = []
  const request: ProbeDeps['request'] = (https, options, onResponse) => {
    seen.push({ https, ...options })
    const local = { ...options, host: '127.0.0.1', port: https ? tlsPort : http }
    return (https ? httpsRequest : httpRequest)(local as never, onResponse)
  }
  const r = await probeReach(input(), { resolve4: async () => [PUBLIC4], resolve6: async () => [], request, ipv6Route: async () => true })
  assert.equal(r.results[0].tokenMatched, true)
  assert.deepEqual(seen.map((o) => [o.https, o.host, o.port, (o.headers as Record<string, string>).host, o.servername ?? null]), [
    [false, PUBLIC4, 80, 'cms.example.net', null],
    [true, PUBLIC4, 443, 'cms.example.net', 'cms.example.net'],
  ])
  assert.ok(seen.every((o) => typeof o.lookup === 'function'), 'any lookup is refused')
  assert.deepEqual(hosts, ['cms.example.net'])
  assert.deepEqual(sni, ['cms.example.net'], 'the TLS step sends the name as SNI')
})

test('DNS counts in the 5 s of a family, at most its own share; a resolver that never answers costs only that', async () => {
  const hang = () => new Promise<string[]>(() => {})
  const t0 = Date.now()
  const r = await probeReach(input(), { resolve4: hang, resolve6: hang, ipv6Route: async () => true, dnsTimeoutMs: 200 })
  assert.deepEqual(r.results.map((x) => x.error), ['dns', 'dns'])
  assert.ok(Date.now() - t0 < 700, `took ${Date.now() - t0} ms`)
  // A slow answer uses up the family's time: 300 ms of DNS plus a server that never answers ends at 500 ms, not 800.
  const silent = await listen(() => { /* never answers */ })
  const slow = async () => { await new Promise((x) => setTimeout(x, 300)); return [PUBLIC4] }
  const t1 = Date.now()
  const s2 = await probeReach(input(), { ...deps({ http: silent, timeoutMs: 500 }), resolve4: slow, dnsTimeoutMs: 400 })
  assert.equal(s2.results[0].error, 'timeout')
  assert.ok(Date.now() - t1 < 750, `took ${Date.now() - t1} ms`)
  assert.ok(s2.results[0].ms >= 450, 'ms counts from before the lookup')
})

test('IPv6: without a route to the IPv6 internet the family is not tested (probe_no_ipv6), never "fix the AAAA record"', async () => {
  // hasIpv6Route asks the kernel with a UDP connect (no packet is sent); stubbed sockets stand in for the kernel.
  const sock = (behaviour: 'route' | 'none' | 'throw') => () => {
    const handlers: { error?: (e: Error) => void } = {}
    return {
      once: (_e: 'error', cb: (e: Error) => void) => { handlers.error = cb },
      connect: (_p: number, _a: string, cb?: () => void) => {
        if (behaviour === 'throw') throw Object.assign(new Error('x'), { code: 'EAFNOSUPPORT' })
        setImmediate(() => behaviour === 'route' ? cb?.() : handlers.error?.(Object.assign(new Error('x'), { code: 'ENETUNREACH' })))
      },
      close: () => {},
    }
  }
  assert.equal(await hasIpv6Route(sock('route')), true)
  assert.equal(await hasIpv6Route(sock('none')), false)
  assert.equal(await hasIpv6Route(sock('throw')), false)
  const port = await listen((_q, res) => res.end(TOKEN))
  const d = { ...deps({ http: port, v6: [PUBLIC6] }), ipv6Route: async () => false }
  const r = await probeReach(input(), d)
  assert.equal(r.results[0].tokenMatched, true)
  assert.deepEqual({ ...r.results[1], ms: 0 }, { family: 6, status: null, tokenMatched: false, error: 'probe_no_ipv6', ms: 0 })
  assert.deepEqual(d.dialed, [`${PUBLIC4}:80`], 'IPv6 was never dialed')
  // A not-public AAAA record is still named as such.
  assert.equal((await probeReach(input(), { ...d, resolve6: async () => ['fd00::1'] })).results[1].error, 'not_public')
})

test('a local route with no way out (AWS Lambda): an IPv6 connect that fails with ENETUNREACH is probe_no_ipv6, unless real IPv6 leaves the probe', async () => {
  const port = await listen((_q, res) => res.end(TOKEN))
  // IPv6 connects fail at once with the kernel's "no route", as on separe.dev's Vercel function in 0.81.1.
  const request: ProbeDeps['request'] = (https, options, onResponse) => {
    if (options.family === 6) {
      const req = httpRequest({ host: '127.0.0.1', port, path: '/', lookup: () => {} } as never)
      queueMicrotask(() => req.destroy(Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' })))
      return req
    }
    return httpRequest({ ...options, host: '127.0.0.1', port } as never, onResponse)
  }
  const base = { resolve4: async () => [PUBLIC4], resolve6: async () => [PUBLIC6], request, ipv6Route: async () => true }
  const noWayOut = await probeReach(input(), { ...base, ipv6Egress: async () => false })
  assert.equal(noWayOut.results[0].tokenMatched, true)
  assert.equal(noWayOut.results[1].error, 'probe_no_ipv6', 'the probe has no IPv6: never blamed on the AAAA record')
  // With real IPv6 out of the probe, the same failure is the checked host's network.
  assert.equal((await probeReach(input(), { ...base, ipv6Egress: async () => true })).results[1].error, 'unreachable')
  // A refused connection is the host's answer: the egress check is not asked.
  let asked = 0
  const refusing: ProbeDeps['request'] = (https, options, onResponse) => {
    if (options.family !== 6) return httpRequest({ ...options, host: '127.0.0.1', port } as never, onResponse)
    const req = httpRequest({ host: '127.0.0.1', port, path: '/' } as never)
    queueMicrotask(() => req.destroy(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })))
    return req
  }
  const refused = await probeReach(input(), { ...base, request: refusing, ipv6Egress: async () => { asked++; return false } })
  assert.equal(refused.results[1].error, 'refused')
  assert.equal(asked, 0)
})

test('rate limits per client network (IPv6 by /64); busy refusals are not charged; no client address is refused', async () => {
  const port = await listen((_q, res) => res.end(TOKEN))
  const limits = createProbeLimits()
  const call = (ip: string | null, host = 'cms.example.net', l = limits) => handleReachProbe(post({ host, token: TOKEN }), { clientIp: ip, limits: l, deps: deps({ http: port }) })
  for (let i = 0; i < 10; i++) assert.equal((await call('2001:4860:1:2::1', `h${i}.example.net`)).status, 200)
  const limited = await call('2001:4860:1:2:ffff::9', 'h99.example.net') // the same /64
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  assert.equal((await call('2001:4860:1:3::1', 'h98.example.net')).status, 200, 'another /64')
  // No client address: refused, never one shared bucket.
  const none = await call(null)
  assert.equal(none.status, 400)
  assert.equal((await none.json()).error.code, 'no_client_address')
  // Busy (16 at once): 503 probe_busy, and not charged to the client.
  const busy = createProbeLimits()
  busy.inFlight.n = busy.inFlight.max
  for (let i = 0; i < 15; i++) {
    const b = await call('8.8.8.8', 'cms.example.net', busy)
    assert.equal(b.status, 503)
    assert.equal((await b.json()).error.code, 'probe_busy')
  }
  busy.inFlight.n = 0
  assert.equal((await call('8.8.8.8', 'cms.example.net', busy)).status, 200, 'the busy answers cost nothing')
  assert.equal(clientKey('2001:4860:0001:0002:0:0:0:1'), clientKey('2001:4860:1:2::ffff'))
  assert.equal(clientKey('::ffff:8.8.8.8'), '8.8.8.8')
  assert.equal(clientKey(null), 'unknown')
})

test('the per-address limit: many names that resolve to one address share its 20 connections', async () => {
  const port = await listen((_q, res) => res.end('x'))
  const limits = createProbeLimits()
  const d = deps({ http: port })
  let passed = 0, limited = 0
  for (let i = 0; i < 40; i++) {
    const res = await handleReachProbe(post({ host: `n${i}.attacker.example.org`, token: TOKEN }), { clientIp: `2001:4860:${i}::1`, limits, deps: d })
    assert.equal(res.status, 200)
    const v4 = (await res.json()).results[0]
    if (v4.error === 'rate_limited') limited++; else passed++
  }
  assert.equal(passed, 20)
  assert.equal(limited, 20)
  assert.equal(d.dialed.length, 20, 'the victim address got 20 connections, not 40')
  // IPv6 addresses count by /64.
  const l6 = createProbeLimits()
  const d6 = { ...deps({ http: port, v4: [] }), resolve6: async () => [`2606:2800:21f:cb07::${Math.floor(Math.random() * 9000) + 1}`] }
  const results: string[] = []
  for (let i = 0; i < 21; i++) results.push((await (await handleReachProbe(post({ host: `m${i}.attacker.example.org`, token: TOKEN }), { clientIp: `8.8.${i}.1`, limits: l6, deps: d6 })).json()).results[1].error)
  assert.equal(results.filter((e) => e === 'rate_limited').length, 1, 'the 21st connection to the same /64 is refused')
})

test('the limiter never drops a key inside its window: a full table refuses new keys (503 probe_busy), uncharged', async () => {
  const rl = createRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 3 })
  assert.equal(rl.take('victim', 0), 0)
  assert.equal(rl.take('victim', 0), 0)
  assert.ok(rl.take('victim', 0) > 0)
  assert.equal(rl.take('b', 0), 0)
  assert.equal(rl.take('c', 0), 0)
  for (let i = 0; i < 100; i++) assert.equal(rl.take(`flood${i}`, 10), -1, 'no room for new keys')
  assert.ok(rl.take('victim', 20) > 0, 'the victim is still limited')
  assert.equal(rl.take('d', 1500), 0, 'expired keys make room')
  // The handler: an address table full of live keys answers 503 probe_busy and charges the client nothing.
  const port = await listen((_q, res) => res.end(TOKEN))
  const limits = createProbeLimits({ maxKeys: 2 })
  limits.address.take('192.0.2.1')
  limits.address.take('192.0.2.2')
  for (let i = 0; i < 12; i++) {
    const r = await handleReachProbe(post({ host: 'cms.example.net', token: TOKEN }), { clientIp: '8.8.4.4', limits, deps: deps({ http: port }) })
    assert.equal(r.status, 503, `request ${i}`)
    assert.equal((await r.json()).error.code, 'probe_busy')
  }
  limits.address = createRateLimiter({ limit: 20, windowMs: 600_000 })
  assert.equal((await handleReachProbe(post({ host: 'cms.example.net', token: TOKEN }), { clientIp: '8.8.4.4', limits, deps: deps({ http: port }) })).status, 200, 'not charged')
})
