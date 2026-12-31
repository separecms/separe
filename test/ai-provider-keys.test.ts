// TES-1016: the keys and header values of AI connections, on the levels that store them (the server and an
// organization; a project only chooses models). They are pasted values: no environment references and no line breaks,
// and what a call answers or logs never holds one. One local mock endpoint, no real model.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the mock listens on loopback
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { META_KEY } from '../src/ai/instance.ts'
import { encryptSecret } from '../src/lib/secrets.ts'
import { headerCredentials, hideCredentials } from '../src/lib/redact.ts'

// A server that repeats the credentials it was sent, as some gateways do.
const echo = createServer((req, res) => {
  res.writeHead(401, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: `No access for ${String(req.headers.authorization).replace('Bearer ', '')} with ${req.headers['x-gateway-key']}` } }))
})
await new Promise<void>((r) => echo.listen(0, '127.0.0.1', () => r()))
const BASE = `http://127.0.0.1:${(echo.address() as AddressInfo).port}/v1`

const h = await securityHarness()
const { app, call, pid } = h
after(() => { h.cleanup(); echo.close() })
const org = app.identity.orgs.ofProject(pid)!
const LEVELS = [['server', '/v1/instance/ai'], ['organization', `/v1/organizations/${org}/ai`]] as const
const PROVIDER = { id: 'gate', kind: 'openai-compatible', baseUrl: BASE, headers: ['X-Gateway-Key'] }
const setting = (apiKey: string, header: string) => ({ providers: [PROVIDER], models: [{ provider: 'gate', model: 'mock-1' }], secrets: { gate: { apiKey, headers: { 'X-Gateway-Key': header } } } })
const KEY = 'plain-key-0123456789', HEADER = 'gateway value 0123456789'

for (const [level, path] of LEVELS) {
  test(`${level}: an environment reference and a line break are refused as a key and as a header value`, async () => {
    for (const bad of ['env:OPENAI_API_KEY', 'env:SEPARE_SECRET_KEY', ' env:HOME', 'env:', `${KEY}\nX-Injected: 1`, `${KEY}\r`]) {
      for (const [body, field] of [[setting(bad, HEADER), 'secrets.gate.apiKey'], [setting(KEY, bad), 'secrets.gate.headers.X-Gateway-Key']] as const) {
        for (const dryRun of [true, false]) {
          const r = await call('PATCH', path, { body: { ...body, dryRun } })
          assert.equal(r.status, 422, `${JSON.stringify(bad)}: ${r.text}`)
          assert.deepEqual([r.json.error.code, r.json.error.details.field], ['invalid_llm_settings', field])
          assert.ok(!r.text.includes(KEY), 'the refusal does not repeat the value')
        }
      }
      // The model list of a form that is not saved yet reads its key the same way.
      const list = await call('POST', `${path}/models`, { body: { provider: PROVIDER, secrets: { apiKey: bad } } })
      assert.deepEqual([list.status, list.json.error.details.field], [422, 'secrets.apiKey'], list.text)
    }
    const r = await call('PATCH', path, { body: setting('env:OPENAI_API_KEY', HEADER) })
    assert.match(r.json.error.message, /environment references/)
    assert.match(r.json.error.hint, /Paste the value/)
    assert.equal((await call('GET', path)).json.source, 'default', 'nothing was saved')
    // U+0000 and a body that is not JSON are refused before the settings read them; neither counts as an empty change.
    assert.equal((await call('PATCH', path, { body: setting(`${KEY}\0`, HEADER) })).json.error?.code, 'invalid_text')
    assert.equal((await call('PATCH', path, { raw: '{"providers":', headers: { 'content-type': 'application/json' } })).status, 400)
    assert.equal((await call('GET', path)).json.source, 'default')
    // A value that only contains the word is a key like any other.
    assert.equal((await call('PATCH', path, { body: { ...setting('my-env:key', HEADER), dryRun: true } })).status, 200)
  })

  test(`${level}: a server that repeats the credentials: they are in no answer and no log`, async () => {
    assert.equal((await call('PATCH', path, { body: setting(KEY, HEADER) })).status, 200)
    for (const [to, body] of [[`${path}/test`, {}], [`${path}/models`, { provider: 'gate', fresh: true }]] as const) {
      const r = await call('POST', to, { body })
      assert.equal(r.status, 422, r.text)
      assert.match(r.text, /No access for \[redacted\] with \[redacted\]/, to)
      assert.ok(!r.text.includes(KEY) && !r.text.includes(HEADER), r.text)
    }
    assert.equal((await call('DELETE', path)).status, 200)
  })
}

test('a key stored with a character that fetch refuses still loads, and the error does not print it', async () => {
  const at = '2026-01-01T00:00:00.000Z'
  const secret = (v: string) => ({ value: encryptSecret(v), hint: null, updatedAt: at })
  const { providers, models } = setting('', '')
  for (const [key, header] of [[`${KEY}\nX: 1`, HEADER], [KEY, `${HEADER}\0x`], ['env:OPENAI_API_KEY', HEADER]]) {
    app.admin.settings.set(META_KEY, { version: 2, settings: { providers, models, purposes: {} }, secrets: { 'gate.apiKey': secret(key), 'gate.header.X-Gateway-Key': secret(header) }, updatedAt: at, updatedBy: null })
    const view = await call('GET', '/v1/instance/ai')
    assert.deepEqual([view.status, view.json.secrets.providers.gate.apiKey.set], [200, true], view.text)
    for (const [to, body] of [['/v1/instance/ai/test', {}], ['/v1/instance/ai/models', { provider: 'gate', fresh: true }]] as const) {
      const r = await call('POST', to, { body })
      assert.equal(r.status, 422, r.text)
      assert.match(r.text, /\[redacted\]/)
      for (const v of [KEY, HEADER]) assert.ok(!r.text.includes(v), r.text)
    }
  }
})

test('the credentials of a call: every header that can hold one, with and without its scheme', () => {
  assert.deepEqual(headerCredentials({ accept: 'application/json', 'content-type': 'application/json', 'X-Own': 'own-value' }), ['own-value'])
  const basic = `Basic ${Buffer.from('api:mg-key:1').toString('base64')}`
  assert.deepEqual(headerCredentials({ authorization: basic }), [basic, basic.slice(6), 'mg-key:1'])
  assert.equal(hideCredentials('"Bearer re_key_1" and re_key_1, not re_', headerCredentials({ authorization: 'Bearer re_key_1 ' })), '"[redacted]" and [redacted], not re_')
  assert.equal(hideCredentials('nothing to hide', ['', null, undefined, 'to']), 'nothing to hide')
})
