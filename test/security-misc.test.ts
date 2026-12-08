// WS-S TES-219: Next.js draft-mode redirects, plugin secret options at rest, SMTP without TLS.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defineEnableDraftMode } from '../sdk/next/index.js'
import { safeRedirect } from '../sdk/preview.js'
import { defaultRequireTls } from '../src/email/smtp.ts'
import { securityHarness } from './security-helpers.ts'
import { PluginDataStore } from '../src/plugins/store.ts'

test('draft mode redirects stay on the site (no //host, /\\host, or tab/newline tricks)', async () => {
  for (const bad of ['//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/%09/x'.replace('%09', '\t'), 'https://evil.example', 'javascript:alert(1)', '/a\\b']) {
    assert.equal(safeRedirect(bad, '/'), '/', JSON.stringify(bad))
  }
  for (const ok of ['/', '/blog/post-1', '/de/über?x=1#top']) assert.equal(safeRedirect(ok, '/'), ok)
  let enabled = false
  const enable = defineEnableDraftMode({ secret: 's3cret', draftMode: async () => ({ enable: () => { enabled = true }, disable() {}, isEnabled: false }) as any })
  const res = await enable.GET(new Request('https://site.example/api/draft-mode/enable?secret=s3cret&redirect=%2F%09%2Fevil.example'))
  assert.equal(enabled, true)
  assert.equal(res.headers.get('location'), '/')
})

test('SMTP requires TLS by default except for loopback relays', () => {
  assert.equal(defaultRequireTls({ host: 'smtp.example.com' }), true)
  assert.equal(defaultRequireTls({ host: '127.0.0.1' }), false)
  assert.equal(defaultRequireTls({ host: 'localhost', user: 'u', pass: 'p' }), true)
  assert.equal(defaultRequireTls({ host: 'smtp.example.com', requireTls: false }), false)
})

test('plugin secret options are sealed at rest when SEPARE_SECRET_KEY is set', async () => {
  process.env.SEPARE_SECRET_KEY = 'plugin-secret-key-0123456789abcdef'
  const h = await securityHarness()
  try {
    const store = new PluginDataStore(h.app.admin.db)
    store.setSecret(h.pid, 'demo', 'apiKey', 'sk_live_123')
    const raw = h.app.admin.db.prepare('SELECT value FROM plugin_secrets WHERE plugin = ?').get('demo') as { value: string }
    assert.match(raw.value, /^enc:v1:/)
    assert.doesNotMatch(raw.value, /sk_live_123/)
    assert.deepEqual(store.secrets(h.pid, 'demo'), { apiKey: 'sk_live_123' })
    // Rows written before 0.3 (plain text) keep working.
    h.app.admin.db.prepare("INSERT INTO plugin_secrets (project_id, plugin, name, value, updated_at) VALUES (?, 'demo', 'old', 'legacy-value', '')").run(h.pid)
    assert.equal(store.secrets(h.pid, 'demo').old, 'legacy-value')
  } finally { h.cleanup(); delete process.env.SEPARE_SECRET_KEY }
})

test('webhook custom headers cannot replace the signature or separe-* metadata', async () => {
  const { customHeaders } = await import('../src/webhooks/worker.ts')
  assert.deepEqual(customHeaders({ headers: { 'Separe-Signature': 'forged', 'content-type': 'text/plain', Authorization: 'Bearer x', 'X-Site': 'a' } }), { Authorization: 'Bearer x', 'X-Site': 'a' })
})

test('MCP annotations mark tools that change live content as destructive', async () => {
  const h = await securityHarness()
  try {
    const tok = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
    const r = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
    const ann = (n: string) => r.json.result.tools.find((t: { name: string }) => t.name === n)?.annotations
    assert.equal(ann('update_assets').destructiveHint, true)
    for (const n of ['upsert_terms', 'move_page']) if (ann(n)) assert.equal(ann(n).destructiveHint, true, n)
  } finally { h.cleanup() }
})
