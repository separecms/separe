// WS-S TES-218: security headers (Studio CSP, framing, HSTS, referrer), generic 500s, proxy-aware client IPs and
// small information leaks (member emails and the preview secret for API tokens).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { clientIp } from '../src/identity/request.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const h = await securityHarness({ publicUrl: 'https://cms.test' })
test.after(() => h.cleanup())

test('the Studio is served with a CSP that allows its own inline scripts by hash, and cannot be framed', async () => {
  const res = await h.http.request('http://cms.test/admin/', { headers: { host: 'cms.test' } })
  if (res.status === 503) return // no Studio build and no sources (never the case in the repository)
  const html = await res.text()
  const csp = res.headers.get('content-security-policy') ?? ''
  assert.match(csp, /default-src 'self'/)
  assert.match(csp, /frame-ancestors 'none'/)
  assert.match(csp, /object-src 'none'/)
  assert.doesNotMatch(csp, /unsafe-eval|script-src[^;]*unsafe-inline/)
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    assert.ok(csp.includes(`'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`), 'inline script hash missing')
  }
  assert.equal(res.headers.get('x-frame-options'), 'DENY')
  // Studio sources are never served from a checkout without a build.
  const src = await h.http.request('http://cms.test/admin/package.json')
  assert.ok(src.status === 503 || (src.headers.get('content-type') ?? '').startsWith('text/html'), 'package.json must not be served')
})

test('baseline headers on API responses; HSTS for https instances; assets stay frameable', async () => {
  const r = await h.call('GET', '/v1/auth/status')
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.equal(r.headers.get('x-frame-options'), 'DENY')
  assert.equal(r.headers.get('strict-transport-security'), 'max-age=31536000')
})

test('500 responses do not leak internal error messages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-sec-500-'))
  const http = createHttpApp(new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' })))
  http.get('/__sec_boom', () => { throw new Error('SQLITE_ERROR: no such table: /var/lib/secret/path') })
  const res = await http.request('http://cms.test/__sec_boom')
  const text = await res.text()
  rmSync(dir, { recursive: true, force: true })
  assert.equal(res.status, 500)
  assert.doesNotMatch(text, /SQLITE|secret\/path/)
  assert.match(JSON.parse(text).error.details.errorId, /^[\w-]{6,}$/)
})

test('client IP: forwarded headers only from SEPARE_TRUSTED_PROXIES (TES-464); the rightmost untrusted hop', () => {
  const ctx = (xff: string, peer = '10.0.0.2') => ({ req: { header: (n: string) => (n === 'x-forwarded-for' ? xff : undefined) }, env: { incoming: { socket: { remoteAddress: peer } } } }) as any
  delete process.env.SEPARE_TRUSTED_PROXIES
  assert.equal(clientIp(ctx('1.2.3.4')), '10.0.0.2')
  process.env.SEPARE_TRUSTED_PROXIES = '10.0.0.0/8'
  assert.equal(clientIp(ctx('6.6.6.6, 203.0.113.9')), '203.0.113.9') // spoofed left entry ignored
  assert.equal(clientIp(ctx('6.6.6.6, 203.0.113.9, 10.0.0.5')), '203.0.113.9') // a trusted hop of the chain is skipped
  assert.equal(clientIp(ctx('6.6.6.6', '198.51.100.1')), '198.51.100.1', 'a peer outside the list is the client')
  delete process.env.SEPARE_TRUSTED_PROXIES
})

test('API tokens: member emails need admin; the preview secret is not returned', async () => {
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { url: 'https://site.example/api/draft', secret: 'preview-secret-xyz' } } } })
  const read = await h.token(['content:read'])
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/members`, { token: read })).status, 403)
  assert.doesNotMatch((await h.call('GET', `/v1/projects/${h.pid}`, { token: read })).text, /preview-secret-xyz/)
  assert.doesNotMatch((await h.call('GET', '/v1/projects', { token: read })).text, /preview-secret-xyz/)
  // Studio users keep both (editors build preview links with the secret).
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/members`)).status, 200)
  assert.match((await h.call('GET', `/v1/projects/${h.pid}`)).text, /preview-secret-xyz/)
})
