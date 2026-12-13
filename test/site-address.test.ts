// TES-396 (0.42): the site address as an instance setting. Precedence (env lock, stored, default) and the seed from
// SEPARE_PUBLIC_URL; the TLS ask endpoint (approves only this instance's hosts; refuses proxied and public requests);
// the check token; the reachability causes; a real round-trip against a listening server; the change (dry run with
// what it affects, checks, certificate warm-up, switch, 301/308 from the previous address, grace period); the
// first-run wizard's progress; permission denials; MCP tools and the CLI. Site address guard: re-authentication for changes.
delete process.env.SEPARE_PUBLIC_URL
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { inProcess } from './cli-helpers.ts'
import { instanceCli } from '../src/cli/instance.ts'
import { sha256 } from '../src/lib/ids.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { createHttpApp } from '../src/server/http.ts'
import {
  normalizeSiteAddress, checkSiteAddress, changeSiteAddress, readSiteAddress, writeSiteAddress, approvedHosts, siteAddressView, applySiteAddress,
  type CheckDeps, type CertificateResult,
} from '../src/setup/site-address.ts'

const h = await securityHarness({ publicUrl: 'http://cms.test' })
const { app, call, http, pid } = h
const PW = 'owner-password-1' // the harness owner's password: real changes ask for it (site address guard)
// A real listener for the round-trip (the server fetches http://127.0.0.1:<port>/.well-known/separe-check/<token>).
const server = serve({ fetch: http.fetch, port: 0, hostname: '127.0.0.1' })
await new Promise((r) => server.once('listening', r))
const PORT = (server.address() as AddressInfo).port
after(() => { server.close(); h.cleanup() })

const withEnv = async (vars: Record<string, string | undefined>, fn: () => Promise<void> | void) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { await fn() } finally { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}
const ask = (domain: string, init: { headers?: Record<string, string>; method?: string } = {}, env?: unknown) =>
  http.request(`http://separe:4400/internal/tls/ask?domain=${encodeURIComponent(domain)}`, { method: init.method ?? 'GET', headers: init.headers }, env as never)

test('addresses are normalized to an origin; paths, credentials and bad names are refused', () => {
  assert.equal(normalizeSiteAddress('cms.example.com'), 'https://cms.example.com')
  assert.equal(normalizeSiteAddress('https://CMS.Example.com/'), 'https://cms.example.com')
  assert.equal(normalizeSiteAddress('203.0.113.7'), 'https://203.0.113.7')
  assert.equal(normalizeSiteAddress('2001:db8::1'), 'https://[2001:db8::1]')
  assert.equal(normalizeSiteAddress('localhost:4400'), 'http://localhost:4400')
  assert.equal(normalizeSiteAddress('w1.167-233-172-60.sslip.io'), 'https://w1.167-233-172-60.sslip.io')
  for (const bad of ['', 'https://cms.example.com/admin', 'ftp://cms.example.com', 'https://u:p@cms.example.com', 'not a host', 'https://cms.example.com/?a=1', 'exa_mple.com']) {
    assert.throws(() => normalizeSiteAddress(bad), (e: any) => e.code === 'invalid_site_address', bad)
  }
})

test('precedence: the stored address replaces the default; SEPARE_PUBLIC_URL wins and locks it; the first start stores it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-site-'))
  try {
    const a1 = new App(loadConfig({ dataDir: dir }))
    assert.equal(siteAddressView(a1).source, 'default')
    writeSiteAddress(a1.admin.db, { url: 'https://stored.example.com', previous: null, pending: null, updatedAt: new Date().toISOString(), updatedBy: null })
    a1.admin.db.close()
    const a2 = new App(loadConfig({ dataDir: dir }))
    assert.equal(a2.config.publicUrl, 'https://stored.example.com')
    assert.equal(a2.identity.publicUrl, 'https://stored.example.com', 'links in emails use it')
    assert.equal(siteAddressView(a2).source, 'stored')
    a2.admin.db.close()
    await withEnv({ SEPARE_PUBLIC_URL: 'https://env.example.com' }, () => {
      const a3 = new App(loadConfig({ dataDir: dir }))
      assert.equal(a3.config.publicUrl, 'https://env.example.com')
      const v = siteAddressView(a3)
      assert.equal(v.source, 'env')
      assert.equal(v.locked, true)
      assert.match(v.lockHint!, /remove SEPARE_PUBLIC_URL/)
      a3.admin.db.close()
    })
    // The seed: a fresh database with SEPARE_PUBLIC_URL keeps that value as the setting (unlocking later keeps it).
    const dir2 = mkdtempSync(join(tmpdir(), 'separe-site-'))
    await withEnv({ SEPARE_PUBLIC_URL: 'https://seed.example.com' }, () => { const a = new App(loadConfig({ dataDir: dir2 })); assert.equal(readSiteAddress(a.admin.db)?.url, 'https://seed.example.com'); a.admin.db.close() })
    await withEnv({ SEPARE_PUBLIC_URL: 'http://localhost:4400' }, () => { const a = new App(loadConfig({ dataDir: dir })); a.admin.db.close() })
    const a4 = new App(loadConfig({ dataDir: dir2 }))
    assert.equal(a4.config.publicUrl, 'https://seed.example.com')
    a4.admin.db.close()
    rmSync(dir2, { recursive: true, force: true })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the ask endpoint approves only this instance\'s hosts and answers only direct requests from a private network', async () => {
  const yes = await ask('cms.test')
  assert.equal(yes.status, 200)
  assert.equal(await yes.text(), 'ok')
  assert.equal((await ask('CMS.test.')).status, 200, 'case and a trailing dot do not matter')
  const no = await ask('evil.example.com')
  assert.equal(no.status, 404)
  assert.equal((await ask('')).status, 404)
  // Not reachable from outside: through a proxy (Caddy adds X-Forwarded-For), from a public address, or another method.
  for (const headers of [{ 'x-forwarded-for': '198.51.100.4' }, { forwarded: 'for=198.51.100.4' }, { 'x-real-ip': '198.51.100.4' }, { 'x-forwarded-host': 'cms.test' }] as Record<string, string>[]) {
    const r = await ask('cms.test', { headers })
    assert.equal(r.status, 404, JSON.stringify(headers))
    assert.equal((await r.json()).error.code, 'not_found')
  }
  assert.equal((await ask('cms.test', {}, { incoming: { socket: { remoteAddress: '203.0.113.9' } } })).status, 404, 'a public peer')
  assert.equal((await ask('cms.test', {}, { incoming: { socket: { remoteAddress: '172.18.0.3' } } })).status, 200, 'Caddy on the Compose network')
  assert.equal((await ask('cms.test', {}, { incoming: { socket: { remoteAddress: '::ffff:10.0.0.4' } } })).status, 200)
  assert.equal((await ask('cms.test', { method: 'POST' })).status, 404)
  // Through the real listener with a proxy header, as a request that came through Caddy would arrive.
  const viaProxy = await fetch(`http://127.0.0.1:${PORT}/internal/tls/ask?domain=cms.test`, { headers: { 'x-forwarded-for': '198.51.100.4' } })
  assert.equal(viaProxy.status, 404)
  const direct = await fetch(`http://127.0.0.1:${PORT}/internal/tls/ask?domain=cms.test`)
  assert.equal(direct.status, 200)
})

test('approved hosts: current, previous during the grace period, pending, media hosts', async () => {
  const now = Date.now()
  const base = { url: 'http://cms.test', updatedAt: new Date().toISOString(), updatedBy: null }
  writeSiteAddress(app.admin.db, { ...base, previous: { url: 'https://old.example.com', until: new Date(now + 864e5).toISOString() }, pending: { url: 'https://next.example.com', since: new Date().toISOString() } })
  let hosts = approvedHosts(app)
  assert.ok(hosts.has('cms.test') && hosts.has('old.example.com') && hosts.has('next.example.com'))
  writeSiteAddress(app.admin.db, { ...base, previous: { url: 'https://old.example.com', until: new Date(now - 1000).toISOString() }, pending: null })
  hosts = approvedHosts(app)
  assert.ok(!hosts.has('old.example.com'), 'after the grace period')
  assert.ok(!hosts.has('next.example.com'))
  app.config.mediaUrl = 'https://media.example.com'
  try { assert.ok(approvedHosts(app).has('media.example.com')) } finally { app.config.mediaUrl = undefined }
  // The server's own addresses (the IP certificate is served to clients without SNI through default_sni).
  await withEnv({ SEPARE_IP_CERTIFICATE: '203.0.113.7', SEPARE_SERVER_IPS: '203.0.113.7 [2001:db8::7]' }, () => {
    const h2 = approvedHosts(app)
    assert.ok(h2.has('203.0.113.7') && h2.has('2001:db8::7'))
  })
  assert.ok(!approvedHosts(app).has('203.0.113.7'))
  writeSiteAddress(app.admin.db, null)
})

test('the check token is answered on any host while it is valid', async () => {
  const c = await checkSiteAddress(app, `http://127.0.0.1:${PORT}`)
  assert.equal(c.ok, true, JSON.stringify(c))
  assert.match(c.message, /reaches this server/)
  assert.equal(c.roundTrip.attempts[0].family, 4)
  assert.equal(c.dns.skipped, 'an IP address needs no DNS')
  assert.equal((await http.request('http://anything.example/.well-known/separe-check/not-a-token-123', { headers: { host: 'anything.example' } })).status, 404)
})

test('reachability causes: no DNS, wrong A, stale AAAA, Cloudflare, firewall, refused, another server', async () => {
  const ok = (body: string) => async () => ({ status: 200, body, headers: {}, address: '203.0.113.7' })
  const echo: CheckDeps['get'] = async (url) => ({ status: 200, body: url.split('/').pop()!, headers: {}, address: '203.0.113.7' })
  const err = (code: string) => async () => { throw Object.assign(new Error(code), { code }) }
  const dns = (a: string[], aaaa: string[] = []): CheckDeps => ({ resolve4: async (n) => (n === 'cms.test' ? [] : a), resolve6: async (n) => (n === 'cms.test' ? [] : aaaa) })
  await withEnv({ SEPARE_SERVER_IPS: '203.0.113.7 [2001:db8::7]' }, async () => {
    const run = (deps: CheckDeps) => checkSiteAddress(app, 'cms.example.com', deps)
    assert.equal((await run({ ...dns([]), get: echo })).cause, 'no_dns')
    const good = await run({ ...dns(['203.0.113.7'], ['2001:db8::7']), get: echo })
    assert.equal(good.ok, true, JSON.stringify(good))
    assert.equal(good.roundTrip.attempts.length, 2)
    const wrong = await run({ ...dns(['198.51.100.9']), get: async () => ({ status: 404, body: 'nginx', headers: {}, address: '198.51.100.9' }) })
    assert.equal(wrong.cause, 'wrong_a')
    assert.match(wrong.hint!, /from 198\.51\.100\.9 to 203\.0\.113\.7/)
    const stale = await run({ ...dns(['203.0.113.7'], ['2001:db8::dead']), get: async (url, fam) => fam === 4 ? echo(url, fam) : err('ETIMEDOUT')() })
    assert.equal(stale.cause, 'stale_aaaa')
    assert.match(stale.hint!, /2001:db8::dead/)
    const cf = await run({ ...dns(['104.16.1.1']), get: async () => ({ status: 403, body: 'blocked', headers: { 'cf-ray': '8a-AMS', server: 'cloudflare' }, address: '104.16.1.1' }) })
    assert.equal(cf.cause, 'cloudflare')
    assert.match(cf.hint!, /DNS only/)
    assert.equal((await run({ ...dns(['203.0.113.7']), get: err('ETIMEDOUT') })).cause, 'firewall')
    assert.equal((await run({ ...dns(['203.0.113.7']), get: err('ECONNREFUSED') })).cause, 'refused')
    const other = await run({ ...dns(['203.0.113.7']), get: ok('<html>old site</html>') })
    assert.equal(other.cause, 'other_server')
    // No IPv6 route from here (a Docker network without IPv6): the AAAA record is untested, not failed.
    const untested = await run({ ...dns(['203.0.113.7'], ['2001:db8::7']), get: async (url, fam) => fam === 4 ? echo(url, fam) : err('ENETUNREACH')() })
    assert.equal(untested.ok, true)
    assert.equal(untested.roundTrip.attempts[1].tested, false)
  })
})

test('PUT dry run: what the change affects and the checks, nothing changed; validation and the env lock', async () => {
  await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'http://cms.test' } })
  const dry = await call('PUT', '/v1/instance/site-address', { body: { url: `http://127.0.0.1:${PORT}`, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.changed, false)
  const ids = dry.json.affects.map((a: { id: string }) => a.id)
  for (const id of ['sessions', 'oauth', 'mcp', 'emails', 'websites', 'cors', 'webhooks', 'preview', 'assets', 'twoFactor']) assert.ok(ids.includes(id), id)
  assert.ok(dry.json.affects.find((a: { id: string }) => a.id === 'sessions').count >= 1)
  assert.equal(dry.json.checks.ok, true, JSON.stringify(dry.json.checks))
  assert.equal(app.config.publicUrl, 'http://cms.test')
  const bad = await call('PUT', '/v1/instance/site-address', { body: { url: 'https://cms.example.com/admin' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_site_address')
  assert.ok(bad.json.error.hint)
  assert.equal((await call('PUT', '/v1/instance/site-address', { body: { url: 'x.example.com', graceDays: 999, dryRun: true } })).json.error.code, 'invalid_site_address')
  await withEnv({ SEPARE_PUBLIC_URL: 'http://cms.test' }, async () => {
    const locked = await call('PUT', '/v1/instance/site-address', { body: { url: 'https://x.example.com' } })
    assert.equal(locked.status, 409)
    assert.equal(locked.json.error.code, 'site_address_locked')
    assert.match(locked.json.error.hint, /SEPARE_PUBLIC_URL/)
    const check = await call('POST', '/v1/instance/site-address/check', { body: { url: `http://127.0.0.1:${PORT}` } })
    assert.equal(check.status, 200, 'checks work while locked')
  })
})

test('an unreachable address is refused with the cause; nothing changes', async () => {
  const r = await call('PUT', '/v1/instance/site-address', { body: { url: 'http://127.0.0.1:1', currentPassword: PW } })
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.code, 'site_address_unreachable')
  assert.equal(r.json.error.details.cause, 'refused')
  assert.match(r.json.error.hint, /port 80|proxy/)
  assert.equal(app.config.publicUrl, 'http://cms.test')
})

test('certificate warm-up: a failed certificate clears the pending host and keeps the address; a good one switches', async () => {
  const probeFail = async (): Promise<CertificateResult> => ({ ok: false, trusted: false, staging: false, issuer: null, validTo: null, names: [], ms: 1, error: 'connect ECONNREFUSED' })
  const echo: CheckDeps['get'] = async (url) => ({ status: 200, body: url.split('/').pop()!, headers: {}, address: '203.0.113.7' })
  const deps = { resolve4: async () => ['203.0.113.7'], resolve6: async () => [], get: echo, warmupTimeoutMs: 1 }
  await assert.rejects(changeSiteAddress(app, 'https://new.example.com', { deps: { ...deps, probe: probeFail } }), (e: any) => e.code === 'site_address_certificate_failed' && e.status === 502 && !!e.hint)
  assert.equal(readSiteAddress(app.admin.db)?.pending ?? null, null)
  assert.equal(app.config.publicUrl, 'http://cms.test')
  let askedWhilePending = false
  const probeOk = async (host: string): Promise<CertificateResult> => {
    askedWhilePending = approvedHosts(app).has(host)
    return { ok: true, trusted: true, staging: false, issuer: "Let's Encrypt R13", validTo: new Date(Date.now() + 864e5 * 90).toISOString(), names: [host], ms: 5 }
  }
  const r = await changeSiteAddress(app, 'https://new.example.com', { graceDays: 7, deps: { ...deps, probe: probeOk } })
  assert.equal(askedWhilePending, true, 'the new host is approved for the certificate before the switch')
  assert.equal(r.changed, true)
  assert.equal(r.certificate?.issuer, "Let's Encrypt R13")
  assert.equal(app.config.publicUrl, 'https://new.example.com')
  assert.equal(r.previous?.url, 'http://cms.test')
  // Back for the next tests (no redirect needed).
  await changeSiteAddress(app, 'http://cms.test', { skipChecks: true, graceDays: 0 })
  writeSiteAddress(app.admin.db, null)
})

test('TES-440: a proxy that redirects port 80 to HTTPS: one redirect to the same host and check path is followed; anything else is not', async () => {
  const dns: CheckDeps = { resolve4: async (n) => (n === 'cms.test' ? [] : ['203.0.113.7']), resolve6: async () => [] }
  const tokenOf = (url: string) => url.split('/').pop()!
  const fetched: string[] = []
  /** Traefik as in Coolify and Dokploy: port 80 answers 308 to https://<host><path>; HTTPS passes the path to Separe. */
  const traefik = (location: (url: string) => string, https: { status?: number; trusted?: boolean } = {}): CheckDeps['get'] => async (url) => {
    fetched.push(url)
    if (url.startsWith('http:')) return { status: 308, body: '', headers: { location: location(url) }, address: '203.0.113.7' }
    return { status: https.status ?? 200, body: https.status && https.status !== 200 ? 'nope' : tokenOf(url), headers: {}, address: '203.0.113.7', trusted: https.trusted ?? true }
  }
  await withEnv({ SEPARE_SERVER_IPS: '203.0.113.7', SEPARE_TRUSTED_PROXIES: undefined }, async () => {
    const run = (get: CheckDeps['get']) => checkSiteAddress(app, 'cms.example.com', { ...dns, get })
    const viaHttps = await run(traefik((u) => u.replace('http:', 'https:')))
    assert.equal(viaHttps.ok, true, JSON.stringify(viaHttps))
    assert.equal(viaHttps.tlsByProxy, true)
    assert.match(viaHttps.message, /via HTTPS/)
    assert.equal(viaHttps.roundTrip.attempts[0].redirect?.ok, true)
    assert.match(viaHttps.roundTrip.attempts[0].redirect!.to, /^https:\/\/cms\.example\.com\/\.well-known\/separe-check\/<token>$/, 'the token is not echoed')
    assert.ok(viaHttps.warnings.some((w) => /Skip the certificate/.test(w)))
    assert.ok(viaHttps.warnings.some((w) => /SEPARE_TRUSTED_PROXIES/.test(w)), 'a hint to trust the proxy when it is not set')
    assert.deepEqual(fetched.map((u) => u.replace(/[^/]+$/, 'T')), ['http://cms.example.com/.well-known/separe-check/T', 'https://cms.example.com/.well-known/separe-check/T'])
    // A relative Location and an explicit :443 are the same place.
    assert.equal((await run(traefik((u) => new URL(u).pathname))).ok, false, 'a relative location stays on http: not followed')
    assert.equal((await run(traefik((u) => u.replace('http://cms.example.com', 'https://cms.example.com:443')))).ok, true)
    // An untrusted proxy certificate still proves the way in, with a warning.
    const selfSigned = await run(traefik((u) => u.replace('http:', 'https:'), { trusted: false }))
    assert.equal(selfSigned.ok, true)
    assert.ok(selfSigned.warnings.some((w) => /not trusted/.test(w)))
    await withEnv({ SEPARE_TRUSTED_PROXIES: 'private' }, async () => {
      assert.ok(!(await run(traefik((u) => u.replace('http:', 'https:')))).warnings.some((w) => /SEPARE_TRUSTED_PROXIES/.test(w)))
    })
    // Never followed: another host, another path, another token, another port, plain http, credentials (SSRF guard).
    for (const loc of [
      (u: string) => u.replace('http://cms.example.com', 'https://evil.example'),
      (u: string) => u.replace('http:', 'https:').replace('/.well-known/separe-check/', '/admin/'),
      (u: string) => u.replace('http:', 'https:').replace(/[^/]+$/, 'another-token-123'),
      (u: string) => u.replace('http://cms.example.com', 'https://cms.example.com:8443'),
      (u: string) => u.replace('http://cms.example.com', 'http://cms.example.com:8080'),
      (u: string) => u.replace('http://', 'https://user:pw@'),
    ]) {
      fetched.length = 0
      const r = await run(traefik(loc))
      assert.equal(r.ok, false, loc.toString())
      assert.equal(r.cause, 'other_server')
      assert.equal(fetched.length, 1, `only port 80 was fetched for ${loc}`)
    }
    // The HTTPS side does not pass the check path: the hint names the redirect.
    const blocked = await run(traefik((u) => u.replace('http:', 'https:'), { status: 404 }))
    assert.equal(blocked.cause, 'other_server')
    assert.match(blocked.hint!, /redirects to https:\/\/cms\.example\.com\/\.well-known\/separe-check\/<token>, which answered HTTP 404/)
    // Cloudflare's "Always Use HTTPS" stays the Cloudflare cause (its certificate step needs DNS only).
    const cf = await run(async (url) => ({ status: 301, body: '', headers: { location: url.replace('http:', 'https:'), 'cf-ray': '8a-AMS' }, address: '104.16.1.1' }))
    assert.equal(cf.cause, 'cloudflare')
  })
})

test('a change switches the address; the old one answers 301 (308 for writes) for the grace period; /healthz stays', async () => {
  const to = `http://127.0.0.1:${PORT}`
  const r = await call('PUT', '/v1/instance/site-address', { body: { url: to, graceDays: 3, currentPassword: PW } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.changed, true)
  assert.equal(r.json.to, to)
  assert.equal(r.json.checks.ok, true)
  assert.equal(r.json.certificate, null, 'http needs no certificate')
  assert.equal(r.json.siteAddress.source, 'stored')
  assert.equal(r.json.siteAddress.previous.url, 'http://cms.test')
  assert.equal(r.json.siteAddress.previous.redirecting, true)
  assert.equal(app.config.publicUrl, to)
  const get = await call('GET', '/v1/auth/status?x=1', { headers: { host: 'cms.test' } })
  assert.equal(get.status, 301)
  assert.equal(get.headers.get('location'), `${to}/v1/auth/status?x=1`)
  assert.equal((await call('POST', '/v1/auth/login', { headers: { host: 'cms.test' }, body: {} })).status, 308)
  assert.equal((await call('GET', '/healthz', { headers: { host: 'cms.test' } })).status, 200)
  assert.equal((await call('GET', '/v1/auth/status', { headers: { host: `127.0.0.1:${PORT}` } })).status, 200)
  const audit = JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'instance.site_address_changed'").all())
  assert.match(audit, /127\.0\.0\.1/)
  // The same address again changes nothing.
  const same = await call('PUT', '/v1/instance/site-address', { body: { url: to } })
  assert.equal(same.json.changed, false)
  // End the redirect early.
  const end = await call('DELETE', '/v1/instance/site-address/previous', { body: { currentPassword: PW } })
  assert.equal(end.status, 200)
  assert.equal(end.json.previous, null)
  assert.equal((await call('GET', '/v1/auth/status', { headers: { host: 'cms.test' } })).status, 200)
  // Restore for the remaining tests.
  writeSiteAddress(app.admin.db, null)
  app.config.publicUrl = 'http://cms.test'
  applySiteAddress(app)
})

test('TES-398: the sign-in handoff: one ticket for the person who changed the address, once, on the new host only, for 10 minutes', async () => {
  const to = `http://127.0.0.1:${PORT}`
  const newHost = `127.0.0.1:${PORT}`
  const redeem = (ticket: unknown, host = newHost, headers: Record<string, string> = {}) => call('POST', '/v1/auth/handoff', { anonymous: true, headers: { host, ...headers }, body: { ticket } })
  try {
    const r = await call('PUT', '/v1/instance/site-address', { body: { url: to, graceDays: 1, currentPassword: PW } })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    const { ticket, url, expiresAt } = r.json.handoff
    assert.equal(url, `${to}/admin/#handoff=${encodeURIComponent(ticket)}`, 'the ticket rides in the fragment')
    assert.ok(Math.abs(Date.parse(expiresAt) - Date.now() - 10 * 60_000) < 5000)
    // Stored hashed only, and kept out of the activity log.
    const raw = String((app.admin.db.prepare("SELECT value FROM meta WHERE key = 'instance.site_address.handoffs'").get() as { value: string }).value)
    assert.ok(!raw.includes(ticket))
    assert.ok(!JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all()).includes(ticket))
    // A foreign page cannot drive it (login CSRF); the attempt does not use the ticket up.
    const foreign = await redeem(ticket, newHost, { origin: 'https://evil.example' })
    assert.equal(foreign.status, 403)
    assert.equal(foreign.json.error.code, 'cross_origin')
    // On the new host: a session for the same person, with a CSRF token; the sign-in is recorded.
    const ok = await redeem(ticket)
    assert.equal(ok.status, 200, ok.text)
    assert.equal(ok.json.user.passwordHash, undefined)
    assert.ok(ok.json.csrfToken)
    const cookie = ok.headers.get('set-cookie')!.split(';')[0]
    const me = await call('GET', '/v1/auth/me', { cookie, headers: { host: newHost } })
    assert.equal(me.status, 200)
    assert.equal(me.json.user.email, ok.json.user.email)
    assert.match(JSON.stringify(app.admin.db.prepare("SELECT details FROM audit_log WHERE action = 'auth.login' ORDER BY ts DESC, id DESC LIMIT 1").get()), /site_address_handoff/)
    // Once only.
    const again = await redeem(ticket)
    assert.equal(again.status, 401)
    assert.equal(again.json.error.code, 'handoff_invalid')
    assert.ok(again.json.error.hint)
    // Another host (an attacker's own address, or the old one) is refused, and the ticket is gone afterwards.
    const { createHandoff } = await import('../src/setup/site-address.ts')
    const owner = { id: ok.json.user.id as string }
    const t2 = createHandoff(app, { userId: owner.id, to, remember: false }).ticket
    assert.equal((await redeem(t2, 'elsewhere.test')).status, 401)
    assert.equal((await redeem(t2)).status, 401, 'presented on the wrong host: used up')
    // Expired, unknown, malformed.
    const t3 = createHandoff(app, { userId: owner.id, to, remember: false }).ticket
    const list = JSON.parse(String((app.admin.db.prepare("SELECT value FROM meta WHERE key = 'instance.site_address.handoffs'").get() as { value: string }).value))
    for (const x of list) x.expires = Date.now() - 1
    app.admin.db.prepare("UPDATE meta SET value = ? WHERE key = 'instance.site_address.handoffs'").run(JSON.stringify(list))
    assert.equal((await redeem(t3)).status, 401)
    for (const bad of ['x'.repeat(43), '', 42, null, 'a'.repeat(500)]) assert.equal((await redeem(bad)).status, 401, String(bad))
    // A disabled account cannot use its ticket.
    const other = app.admin.createUser({ email: 'handoff-disabled@sec.test', name: 'S', isInstanceAdmin: true, status: 'active' })
    const t4 = createHandoff(app, { userId: other.id, to, remember: false }).ticket
    app.admin.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(other.id)
    assert.equal((await redeem(t4)).status, 401)
  } finally {
    writeSiteAddress(app.admin.db, null)
    app.config.publicUrl = 'http://cms.test'
    applySiteAddress(app)
  }
})

test('denials: members, project tokens and anonymous callers get nothing', async () => {
  const editor = await h.member('editor-site@sec.test', 'editor')
  const tok = await h.token(['admin'])
  for (const [method, path, body] of [['GET', '/v1/instance/site-address'], ['POST', '/v1/instance/site-address/check', { url: 'x.example.com' }], ['PUT', '/v1/instance/site-address', { url: 'x.example.com', dryRun: true }],
    ['DELETE', '/v1/instance/site-address/previous'], ['GET', '/v1/instance/setup'], ['PATCH', '/v1/instance/setup', { completed: true }]] as const) {
    const asEditor = await call(method, path, { cookie: editor.cookie, csrf: editor.csrf, body })
    assert.equal(asEditor.status, 403, `${method} ${path} as editor: ${asEditor.text}`)
    const asToken = await call(method, path, { token: tok, body })
    assert.ok(asToken.status === 401 || asToken.status === 403, `${method} ${path} with a project token: ${asToken.status}`)
    assert.equal((await call(method, path, { anonymous: true, body })).status, 401, `${method} ${path} anonymous`)
  }
})

test('the first-run wizard: token check, start with the Studio, steps, completion', async () => {
  // This harness was set up through the API without the wizard: it never opens.
  assert.equal((await call('GET', '/v1/instance/setup')).json.active, false)
  assert.equal((await call('POST', '/v1/auth/setup/check', { anonymous: true, body: { setupToken: 'x' } })).json.error.code, 'already_setup')
  const dir = mkdtempSync(join(tmpdir(), 'separe-wiz-'))
  try {
    const fresh = new App(loadConfig({ dataDir: dir, publicUrl: 'http://fresh.test' }))
    fresh.setupToken = 'fresh-setup-token-0123456789'
    const fh = createHttpApp(fresh)
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fh.request(`http://fresh.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    const wrong = await post('/v1/auth/setup/check', { setupToken: 'nope' })
    assert.equal(wrong.status, 403)
    assert.equal((await wrong.json() as any).error.code, 'invalid_setup_token')
    assert.equal((await post('/v1/auth/setup/check', { setupToken: fresh.setupToken }, { origin: 'https://evil.example' })).status, 403, 'not from another origin')
    assert.equal((await post('/v1/auth/setup/check', { setupToken: fresh.setupToken })).status, 200)
    const setup = await post('/v1/auth/setup', { setupToken: fresh.setupToken, email: 'first@fresh.test', password: 'first-password-123', wizard: true })
    assert.equal(setup.status, 201)
    const cookie = setup.headers.get('set-cookie')!.split(';')[0]
    const csrf = ((await setup.json()) as any).csrfToken
    const req = async (method: string, path: string, body?: unknown) => {
      const r = await fh.request(`http://fresh.test${path}`, { method, headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: await r.json() as any }
    }
    let w = await req('GET', '/v1/instance/setup')
    assert.equal(w.json.active, true)
    // TES-517 (B15): the wizard has one server step; email, the first project and backups are checklist items.
    assert.deepEqual(w.json.steps.map((s: { id: string }) => s.id), ['site'])
    assert.equal(w.json.steps[0].status, 'todo')
    assert.deepEqual(w.json.checklist.items.map((i: { id: string }) => i.id), ['site_address', 'email', 'project', 'backups'])
    assert.ok(w.json.checklist.items.every((i: { tools: string[]; href: string; docs: string }) => i.tools.length && i.href.startsWith('/') && i.docs.endsWith('.md')), JSON.stringify(w.json.checklist.items))
    // fresh.test is not a local address, so the site address counts as set; nothing else is.
    assert.deepEqual(w.json.checklist.items.filter((i: { done: boolean }) => i.done).map((i: { id: string }) => i.id), ['site_address'])
    assert.deepEqual([w.json.checklist.done, w.json.checklist.total, w.json.checklist.complete, w.json.checklist.dismissed], [1, 4, false, false])
    const gone = await req('PATCH', '/v1/instance/setup', { steps: { email: 'done' } })
    assert.equal(gone.json.error.code, 'bad_request')
    assert.match(gone.json.error.hint, /checklist/)
    w = await req('PATCH', '/v1/instance/setup', { steps: { site: 'skipped' } })
    assert.equal(w.json.steps[0].status, 'skipped')
    assert.equal((await req('PATCH', '/v1/instance/setup', { steps: { coffee: 'done' } })).json.error.code, 'bad_request')
    w = await req('PATCH', '/v1/instance/setup', { completed: true })
    assert.equal(w.json.active, false)
    assert.ok(w.json.completedAt)
    // The checklist follows the server's state: a project, then a backup schedule.
    assert.equal((await req('POST', '/v1/projects', { name: 'First' })).status, 201)
    assert.equal((await req('PATCH', '/v1/instance/backups/settings', { frequency: 'daily' })).status, 200)
    w = await req('GET', '/v1/instance/setup')
    const item = (id: string) => w.json.checklist.items.find((i: { id: string }) => i.id === id)
    assert.equal(item('project').done, true)
    assert.equal(item('backups').done, true)
    assert.equal(item('email').done, false)
    assert.equal(w.json.checklist.done, 3)
    // Hidden per person, and shown again.
    w = await req('PATCH', '/v1/instance/setup', { dismissed: true })
    assert.equal(w.json.checklist.dismissed, true)
    assert.equal((await req('GET', '/v1/instance/setup')).json.checklist.dismissed, true)
    assert.equal((await req('PATCH', '/v1/instance/setup', { dismissed: 'yes' })).json.error.code, 'bad_request')
    assert.equal((await req('PATCH', '/v1/instance/setup', { dismissed: false })).json.checklist.dismissed, false)
    fresh.admin.db.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('MCP: get_instance_status (site address and setup), call_api PUT /v1/instance/site-address (dry run, confirm) for an instance admin\'s agent; not for organization tokens', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'site agent' } })).json.secret as string
  const A = app.admin.project(pid)!.organizationId
  const orgToken = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot site', role: 'administrator' } })).json.secret as string
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc(pat, 'tools/call', { name, arguments: args })
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const listed = (await rpc(pat, 'tools/list')).result.tools as { name: string; annotations: any; title?: string }[]
  assert.ok(listed.some((t) => t.name === 'get_instance_status') && listed.some((t) => t.name === 'call_api'))
  // TES-712: the change is call_api on the instance route.
  const put = (body: Record<string, unknown>, more: Record<string, unknown> = {}) => tool('call_api', { method: 'PUT', path: '/v1/instance/site-address', body, ...more })
  assert.equal(listed.find((t) => t.name === 'get_instance_status')!.annotations.readOnlyHint, true)
  const orgListed = (await rpc(orgToken, 'tools/list')).result.tools as { name: string }[]
  assert.ok(!orgListed.some((t) => /site_address|instance_status/.test(t.name)))
  const orgCall = await rpc(orgToken, 'tools/call', { name: 'get_instance_status', arguments: { part: 'site_address' } })
  assert.ok(orgCall.error || orgCall.result?.isError, 'an organization token is refused')
  const orgPut = await rpc(orgToken, 'tools/call', { name: 'call_api', arguments: { method: 'PUT', path: '/v1/instance/site-address', body: { url: 'https://x.example.com' }, dryRun: true } })
  assert.match(JSON.stringify(orgPut), /path_not_allowed/, 'call_api refuses the instance route for an organization token')

  const got = (await tool('get_instance_status', { part: 'site_address' })).data.site_address
  assert.equal(got.url, 'http://cms.test')
  const noConfirm = await put({ url: 'https://x.example.com' })
  assert.equal(noConfirm.ok, false)
  assert.equal(noConfirm.data.code, 'confirmation_required')
  const dry = await put({ url: `http://127.0.0.1:${PORT}` }, { dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.data))
  assert.equal(dry.data.dryRun, true)
  assert.equal(dry.data.checks.ok, true)
  assert.equal(app.config.publicUrl, 'http://cms.test')
  const setup = await tool('get_instance_status', { part: 'setup' })
  assert.ok(setup.ok)
  const status = { data: setup.data.setup }
  assert.deepEqual(status.data.steps.map((s: { id: string }) => s.id), ['site'])
  assert.deepEqual(status.data.checklist.items.map((i: { id: string }) => i.id), ['site_address', 'email', 'project', 'backups'])
  assert.ok(status.data.checklist.items.find((i: { id: string }) => i.id === 'project').tools.includes('create_project'))
})

// Site address guard: a person signed in to the Studio confirms a change (TES-537: the step-up confirmation: the password,
// a two-factor code, a confirmation link or a sign-in of the last 10 minutes). Dry runs, agents (MCP), the CLI and the
// young first-run wizard do not ask. The sessions here signed in more than 10 minutes ago (ageSessions).
const ageSessions = (db = app.admin.db) => db.prepare('UPDATE sessions SET created_at = ?').run(new Date(Date.now() - 11 * 60e3).toISOString())
test('re-authentication: a real change from a session needs the password; a dry run, the same address and invalid input do not', async () => {
  ageSessions()
  const to = `http://127.0.0.1:${PORT}`
  const none = await call('PUT', '/v1/instance/site-address', { body: { url: to } })
  assert.equal(none.status, 403, none.text)
  assert.equal(none.json.error.code, 'reauth_required')
  assert.equal(none.json.error.details.password, true)
  assert.equal(none.json.error.details.twoFactor, false)
  assert.match(none.json.error.hint, /currentPassword/)
  assert.equal(app.config.publicUrl, 'http://cms.test', 'nothing changed')
  const wrong = await call('PUT', '/v1/instance/site-address', { body: { url: to, currentPassword: 'not-the-password' } })
  assert.equal(wrong.status, 403)
  assert.equal(wrong.json.error.code, 'invalid_credentials')
  assert.ok(wrong.json.error.hint)
  assert.equal(app.config.publicUrl, 'http://cms.test')
  assert.equal((await call('PUT', '/v1/instance/site-address', { body: { url: to, dryRun: true } })).status, 200, 'a dry run needs no password')
  assert.equal((await call('PUT', '/v1/instance/site-address?dryRun=true', { body: { url: to } })).status, 200, 'nor ?dryRun=true')
  assert.equal((await call('PUT', '/v1/instance/site-address', { body: { url: 'http://cms.test' } })).json.changed, false, 'the same address again is no change')
  assert.equal((await call('PUT', '/v1/instance/site-address', { body: { url: 'https://cms.example.com/admin' } })).json.error.code, 'invalid_site_address', 'invalid input first')
  // The base domain: a dry run is free, a change asks.
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: 'api.localhost', dryRun: true } })).status, 200)
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: 'api.localhost' } })).json.error.code, 'reauth_required')
  assert.equal(app.config.baseDomain, undefined)
  // Ending the redirect early asks too (only when there is one to end).
  assert.equal((await call('DELETE', '/v1/instance/site-address/previous')).status, 200, 'nothing to end: nothing to confirm')
  const moved = await call('PUT', '/v1/instance/site-address', { body: { url: to, graceDays: 3, currentPassword: PW } })
  assert.equal(moved.json.changed, true, moved.text)
  const end = await call('DELETE', '/v1/instance/site-address/previous')
  assert.equal(end.json.error.code, 'reauth_required')
  assert.equal((await call('DELETE', '/v1/instance/site-address/previous', { body: { currentPassword: PW } })).json.previous, null)
  writeSiteAddress(app.admin.db, null)
  app.config.publicUrl = 'http://cms.test'
  applySiteAddress(app)
})

test('re-authentication with two-factor authentication: the code (or a recovery code) as well', async () => {
  const pw = 'second-admin-password-1'
  const admin = app.admin.createUser({ email: 'admin2fa@sec.test', name: 'Admin 2FA', passwordHash: await hashPassword(pw), isInstanceAdmin: true, status: 'active' })
  const s = await h.login('admin2fa@sec.test', pw)
  const as = { cookie: s.cookie, csrf: s.csrf }
  ageSessions()
  const { secret } = await app.identity.startTwoFactor(admin)
  const key = base32Decode(secret)
  const { recoveryCodes } = await app.identity.enableTwoFactor(admin, totp(key))
  const put = (body: Record<string, unknown>) => call('PUT', '/v1/instance/site-address/base-domain', { ...as, body: { baseDomain: 'api.localhost', ...body } })
  const pwOnly = await put({ currentPassword: pw })
  assert.equal(pwOnly.json.error.code, 'reauth_required')
  assert.equal(pwOnly.json.error.details.password, true)
  assert.equal(pwOnly.json.error.details.twoFactor, true)
  const badCode = await put({ currentPassword: pw, code: '000000' })
  assert.equal(badCode.status, 403)
  assert.equal(badCode.json.error.code, 'invalid_code')
  assert.equal(app.config.baseDomain, undefined)
  const badPw = await put({ currentPassword: 'wrong-password', code: totp(key, Date.now() + 30_000) })
  assert.equal(badPw.json.error.code, 'invalid_credentials', 'the password is checked before the code')
  const ok = await put({ currentPassword: pw, code: totp(key, Date.now() + 30_000) })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(app.config.baseDomain, 'api.localhost')
  const off = await call('PUT', '/v1/instance/site-address/base-domain', { ...as, body: { baseDomain: null, currentPassword: pw, code: recoveryCodes[0] } })
  assert.equal(off.status, 200, `a recovery code in "code": ${off.text}`)
  assert.equal(app.config.baseDomain, undefined)
})

test('re-authentication: an account without a password confirms with a recent sign-in; tokens and agents are not asked', async () => {
  const bare = app.admin.createUser({ email: 'nopassword@sec.test', name: 'No password', isInstanceAdmin: true, status: 'active' })
  // TES-537: a sign-in more than 10 minutes ago does not confirm the change (the account has no password to ask for).
  const old = app.admin.createSession(bare.id)
  app.admin.db.prepare('UPDATE sessions SET created_at = ? WHERE id_hash = ?').run(new Date(Date.now() - 11 * 60e3).toISOString(), sha256(old.cookie))
  const r = await call('PUT', '/v1/instance/site-address/base-domain', { cookie: `separe_session=${old.cookie}`, csrf: old.csrf, body: { baseDomain: 'api.localhost', currentPassword: 'anything' } })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(r.json.error.details.password, false)
  assert.equal(r.json.error.details.recentSignIn, true)
  assert.match(r.json.error.hint, /sign in again/)
  // A sign-in of the last 10 minutes does.
  const fresh = app.admin.createSession(bare.id)
  const ok = await call('PUT', '/v1/instance/site-address/base-domain', { cookie: `separe_session=${fresh.cookie}`, csrf: fresh.csrf, body: { baseDomain: 'api.localhost' } })
  assert.notEqual(ok.json?.error?.code, 'reauth_required', ok.text)
  await call('PUT', '/v1/instance/site-address/base-domain', { cookie: `separe_session=${fresh.cookie}`, csrf: fresh.csrf, body: { baseDomain: null } })
  // A project token never reaches the route (instance admins only); an instance admin's agent changes it without a password.
  const tok = await h.token(['admin'])
  assert.ok([401, 403].includes((await call('PUT', '/v1/instance/site-address', { token: tok, body: { url: `http://127.0.0.1:${PORT}` } })).status))
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'reauth agent' } })).json.secret as string
  let id = 0
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = (await call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } } })).json
    return { ok: !res.result.isError, data: JSON.parse(res.result.content[0].text) }
  }
  const to = `http://127.0.0.1:${PORT}`
  const changed = await tool('call_api', { method: 'PUT', path: '/v1/instance/site-address', body: { url: to, graceDays: 0 }, confirm: true })
  assert.ok(changed.ok, JSON.stringify(changed.data))
  assert.equal(app.config.publicUrl, to)
  assert.ok(!changed.data.handoff, 'TES-398: an agent gets no browser sign-in ticket')
  writeSiteAddress(app.admin.db, null)
  app.config.publicUrl = 'http://cms.test'
  applySiteAddress(app)
})

test('re-authentication: the first-run wizard\'s site step is exempt for a day after it started, not after', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-wiz-reauth-'))
  try {
    const fresh = new App(loadConfig({ dataDir: dir, publicUrl: 'http://fresh.test' }))
    fresh.setupToken = 'fresh-setup-token-0123456789'
    const fh = createHttpApp(fresh)
    const setup = await fh.request('http://fresh.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupToken: fresh.setupToken, email: 'first@fresh.test', password: 'first-password-123', wizard: true }) })
    assert.equal(setup.status, 201)
    const cookie = setup.headers.get('set-cookie')!.split(';')[0]
    const csrf = ((await setup.json()) as any).csrfToken
    ageSessions(fresh.admin.db)
    const put = async (url: string) => {
      // The browser stays on the address it signed in at (its cookies are per host; TES-746: per port on localhost).
      const r = await fh.request('http://fresh.test/v1/instance/site-address', { method: 'PUT', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ url, skipChecks: true, graceDays: 0 }) })
      return { status: r.status, json: await r.json() as any }
    }
    const first = await put('http://127.0.0.1:1')
    assert.equal(first.status, 200, JSON.stringify(first.json))
    assert.equal(first.json.changed, true, 'the wizard changes the address without the password again')
    // A wizard started more than a day ago (left open, resumed later) asks like Server admin › Site address.
    const row = fresh.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get('instance.setup_wizard') as { value: string }
    const stale = { ...JSON.parse(row.value), startedAt: new Date(Date.now() - 25 * 3600e3).toISOString() }
    fresh.admin.db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(JSON.stringify(stale), 'instance.setup_wizard')
    const later = await put('http://127.0.0.1:2')
    assert.equal(later.status, 403)
    assert.equal(later.json.error.code, 'reauth_required')
    fresh.admin.db.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('CLI: separe instance and instance address check|set against a data directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-site-cli-'))
  try {
    const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'instance', ...args], {
      encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: dir, SEPARE_PUBLIC_URL: '', SEPARE_SECRET_KEY: 'test-secret-key-for-site-address-cli-0123' }, timeout: 60_000,
    })
    const usage = await inProcess(() => instanceCli(['address'])) // returns before the data directory is opened
    assert.equal(usage.code, 2)
    assert.match(usage.all, /separe instance address check cms\.example\.com/)
    const set = cli('address', 'set', 'cms.example.com', '--skip-checks', '--skip-certificate', '--json')
    assert.equal(set.status, 0, set.stderr + set.stdout)
    assert.equal(JSON.parse(set.stdout).to, 'https://cms.example.com')
    const show = cli('--json')
    assert.equal(JSON.parse(show.stdout).siteAddress.url, 'https://cms.example.com')
    assert.equal(JSON.parse(show.stdout).siteAddress.previous, null, 'no redirect from the local default address')
    const human = cli()
    assert.match(human.stdout, /Site address: https:\/\/cms\.example\.com \(setting\)/)
    const bad = cli('address', 'check', 'https://cms.example.com/admin', '--json')
    assert.equal(bad.status, 1)
    assert.equal(JSON.parse(bad.stdout).error.code, 'invalid_site_address')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
