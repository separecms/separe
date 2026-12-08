import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-http-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-123'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''

async function call(method: string, path: string, opts: { body?: unknown; token?: string; raw?: BodyInit; headers?: Record<string, string>; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}

test.after(() => rmSync(dir, { recursive: true, force: true }))

let pid = ''
let agentToken = ''

test('setup, login, CSRF and project creation', async () => {
  assert.equal((await call('GET', '/v1/auth/status')).json.needsSetup, true)
  assert.equal((await call('POST', '/v1/auth/setup', { body: { setupToken: 'wrong', email: 'a@b.c', password: 'password1234' } })).status, 403)
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-123', email: 'owner@test.dev', password: 'password1234', projectName: 'Site' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  // CSRF enforced for cookie writes
  const noCsrf = await http.request(`http://cms.test/v1/projects/${pid}`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(noCsrf.status, 403)
  cookie = ''
  assert.equal((await call('POST', '/v1/auth/login', { body: { email: 'owner@test.dev', password: 'nope-nope-nope' } })).status, 401)
  const l = await call('POST', '/v1/auth/login', { body: { email: 'owner@test.dev', password: 'password1234' } })
  csrf = l.json.csrfToken
  assert.equal((await call('GET', '/v1/auth/me')).json.projects.length, 1)
})

test('schema via API with precise meta-validation errors', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'author', type: 'author' }] }] } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.details[0].path, 'types[0].fields[0].type')
  const ok = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'cover', type: 'image' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  ] } } })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.saved, true)
  assert.match((await call('GET', `/v1/projects/${pid}/schema/typescript`)).json, /export interface Post extends DocumentBase/)
})

test('tokens, actions, public vs private reads, ETag', async () => {
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:write', 'assets:write'] } })
  assert.equal(t.status, 201)
  agentToken = t.json.secret
  assert.match(t.json.mcp.claudeCode, /claude mcp add --transport http separe http:\/\/cms.test\/mcp/)
  const created = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: agentToken, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hi', body: 'Hello **world**' } }] } })
  assert.equal(created.status, 200, JSON.stringify(created.json))
  const forbidden = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: agentToken, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })
  assert.equal(forbidden.status, 403)
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })).status, 200)
  const q = `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type=="post"]{title, "text": pt::text(body)}')}`
  const pub = await call('GET', q, { noAuth: true })
  assert.deepEqual(pub.json.result, [{ title: 'Hi', text: 'Hello world' }])
  const etag = pub.headers.get('etag')!
  assert.equal((await call('GET', q, { noAuth: true, headers: { 'if-none-match': etag } })).status, 304)
  // private dataset
  await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/staging?query=*`, { noAuth: true })).status, 404) // TES-743: like a missing dataset
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/staging?query=*`, { token: agentToken })).status, 200)
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*&perspective=drafts`, { noAuth: true })).status, 401)
})

test('CORS: unknown origins are rejected, allowed origins get headers', async () => {
  const q = `/p/${pid}/v1/data/query/production?query=count(*)`
  assert.equal((await call('GET', q, { noAuth: true, headers: { origin: 'https://evil.dev' } })).status, 403)
  await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'https://site.dev' } })
  const ok = await call('GET', q, { noAuth: true, headers: { origin: 'https://site.dev' } })
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://site.dev')
})

test('image upload, dedup, transform, usage-protected delete', async () => {
  const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#3366ff' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=blue.png`, { token: agentToken, raw: png, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, JSON.stringify(up.json))
  const asset = up.json.document
  assert.match(asset._id, /^image-[a-f0-9]{40}-640x480-png$/)
  assert.match(asset.metadata.palette.dominant.background, /^#3[0-9a-f]6[0-9a-f]f[0-9a-f]$/) // sharp buckets the dominant colour
  assert.match(asset.metadata.lqip, /^data:image\/webp;base64,/)
  assert.equal((await call('POST', `/p/${pid}/v1/assets/images/production?filename=again.png`, { token: agentToken, raw: png })).json.deduplicated, true)
  const path = new URL(asset.url).pathname
  const t = await http.request(`http://cms.test${path}?w=100&fm=webp`)
  assert.equal(t.status, 200)
  assert.equal(t.headers.get('content-type'), 'image/webp')
  const meta = await sharp(Buffer.from(await t.arrayBuffer())).metadata()
  assert.equal(meta.width, 100)
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { cover: asset._id } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id=="p1"][0].cover.asset->metadata.dimensions.width')}`, { noAuth: true })).json.result, 640)
  assert.equal((await call('DELETE', `/p/${pid}/v1/assets/production/${asset._id}`, { token: agentToken })).status, 409)
})

test('MCP: initialize, permission-filtered tools, tool errors with paths', async () => {
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: agentToken, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.match(init.result.instructions, /post/)
  const names = (await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name)
  assert.ok(names.includes('create_document') && !names.includes('publish') && !names.includes('upsert_type'))
  const bad = await rpc('tools/call', { name: 'create_document', arguments: { type: 'post', attributes: { body: 'x' } } })
  assert.equal(bad.result.isError, true)
  assert.match(bad.result.content[0].text, /"path":"title"/)
  const q = await rpc('tools/call', { name: 'query', arguments: { query: 'count(*[_type == "post"])' } })
  assert.equal(JSON.parse(q.result.content[0].text).result, 1)
  const unauth = (await call('POST', '/mcp?toolsets=all', { noAuth: true, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json
  assert.equal(unauth.error.code, -32001)
})

test('members: invite flow with ticket', async () => {
  const inv = await call('POST', `/v1/projects/${pid}/members`, { body: { email: 'editor@test.dev', role: 'editor' } })
  assert.equal(inv.status, 201)
  const ticket = new URLSearchParams(new URL(inv.json.inviteUrl).hash.slice(1)).get('ticket')
  const saved = { cookie, csrf }
  cookie = ''
  const acc = await call('POST', '/v1/auth/accept-invite', { body: { ticket, password: 'editorpass123' } })
  assert.equal(acc.status, 200)
  csrf = acc.json.csrfToken
  const me = await call('GET', '/v1/auth/me')
  assert.equal(me.json.projects[0].role, 'editor')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [] } } })).status, 403)
  ;({ cookie, csrf } = saved)
})

test('MCP rejects browser calls from origins outside the CORS list', async () => {
  const res = await call('POST', '/mcp?toolsets=all', { token: agentToken, headers: { origin: 'https://evil.dev' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(res.status, 403)
  const ok = await call('POST', '/mcp?toolsets=all', { token: agentToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(ok.status, 200)
})
