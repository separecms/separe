// WS-S TES-211: a credential limited to datasets or document types never holds project-wide `admin`, so it cannot
// mint an unscoped token, invite an admin, add webhooks or change settings. Token scopes are validated.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })

test('admin tokens cannot be limited to datasets; dataset lists are validated', async () => {
  const r = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['admin'], datasets: ['staging'] } })
  assert.equal(r.status, 400)
  assert.match(r.json.error.message, /project-wide/)
  // A string used to be stored as-is and matched as a substring ("production".includes("prod")).
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], datasets: 'production' } })).status, 400)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], datasets: ['nope'] } })).status, 400)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: [] } })).status, 400)
  const ok = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], datasets: ['staging'] } })
  assert.equal(ok.status, 201)
  assert.deepEqual(ok.json.token.datasets, ['staging'])
})

test('an existing dataset-scoped admin token cannot escalate (tokens, members, webhooks, settings)', async () => {
  // Created before this fix (or directly in the store): admin limited to staging.
  const { secret } = h.app.admin.createToken({ projectId: h.pid, label: 'legacy scoped admin', permissions: ['admin'], datasets: ['staging'] })
  const mint = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { token: secret, body: { permissions: ['content:read'] } })
  assert.equal(mint.status, 403)
  assert.match(mint.json.error.hint, /not limited to datasets/)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/invitations`, { token: secret, body: { email: 'evil@x.test', role: 'admin' } })).status, 403)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/hooks`, { token: secret, body: { url: 'https://example.com/h', dataset: 'production' } })).status, 403)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { token: secret, body: { name: 'pwned' } })).status, 403)
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/datasets/production?confirm=production`, { token: secret })).status, 403)
  // It keeps its content rights on its own dataset.
  assert.equal((await h.call('GET', `/p/${h.pid}/v1/data/query/staging?query=count(*)&perspective=drafts`, { token: secret })).status, 200)
  // MCP: admin tools are not listed.
  const tools = await h.call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!tools.json.result.tools.some((t: { name: string }) => t.name === 'create_dataset'))
})

test('admin tokens cannot be limited to types through governance', async () => {
  const admin = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['admin'] } })
  await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  const r = await h.call('PATCH', `/v1/projects/${h.pid}/tokens/${admin.json.token.id}`, { body: { types: { write: ['post'] } } })
  assert.equal(r.status, 400)
  // A type-limited admin token (set directly in the store) loses admin.
  h.app.admin.db.prepare('UPDATE api_tokens SET types = ? WHERE id = ?').run('{"read":["*"],"write":["post"]}', admin.json.token.id)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/tokens`, { token: admin.json.secret })).status, 403)
})
