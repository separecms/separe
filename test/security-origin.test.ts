// WS-S TES-214: Host and Origin validation (login CSRF, cookies used from other origins, SEPARE_ALLOWED_HOSTS).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness({ publicUrl: 'https://cms.test' })
test.after(() => h.cleanup())

test('hosted: sign-in endpoints refuse foreign origins (login CSRF)', async () => {
  const body = JSON.stringify({ email: 'owner@sec.test', password: 'owner-password-1' })
  const evil = await h.http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body })
  assert.equal(evil.status, 403)
  assert.equal(((await evil.json()) as any).error.code, 'cross_origin')
  assert.equal((await h.http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://cms.test' }, body })).status, 200)
  // TLS ends at a proxy: the request URL is http:// but the browser's origin is https:// on the same host.
  assert.equal((await h.http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://cms.test', host: 'cms.test' }, body })).status, 200)
})

test('hosted: the session cookie is ignored on requests from other origins', async () => {
  const me = await h.call('GET', '/v1/auth/me')
  assert.equal(me.status, 200)
  const cross = await h.call('GET', '/v1/auth/me', { headers: { origin: 'https://www.cms.test' } })
  assert.equal(cross.status, 401)
  // Even an origin in the project's CORS list with "allow credentials" reads anonymously (bearer tokens only).
  await h.call('POST', `/v1/projects/${h.pid}/cors`, { body: { origin: 'https://site.example', allowCredentials: true } })
  await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  const q = await h.call('GET', `/p/${h.pid}/v1/data/query/staging?query=count(*)`, { headers: { origin: 'https://site.example' } })
  assert.equal(q.status, 404) // anonymous: TES-743, a private dataset answers like a missing one
  assert.equal((await h.call('GET', `/p/${h.pid}/v1/data/query/staging?query=count(*)`)).status, 200)
})

test('hosted: SEPARE_ALLOWED_HOSTS turns on the Host check', async () => {
  process.env.SEPARE_ALLOWED_HOSTS = 'cms.example.com'
  const dir = mkdtempSync(join(tmpdir(), 'separe-sec-hosts-'))
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'https://cms.test' }))
  const http = createHttpApp(app)
  delete process.env.SEPARE_ALLOWED_HOSTS
  assert.equal((await http.request('http://cms.example.com/healthz', { headers: { host: 'cms.example.com' } })).status, 200)
  assert.equal((await http.request('http://cms.test/healthz', { headers: { host: 'cms.test' } })).status, 200)
  assert.equal((await http.request('http://other.example/healthz', { headers: { host: 'other.example' } })).status, 403)
  rmSync(dir, { recursive: true, force: true })
})
