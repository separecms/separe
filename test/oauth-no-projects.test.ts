// A fresh server: one instance admin and no project (a fresh install). An agent
// connects over OAuth with "all my projects" (the instance scope) and creates the first project itself.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-oauth-empty-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-xyz'
const http = createHttpApp(app)
after(() => rmSync(dir, { recursive: true, force: true }))

let cookie = ''
let csrf = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string; form?: Record<string, string>; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  let body: string | undefined
  if (opts.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(opts.form).toString() }
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text, headers: res.headers }
}
const REDIRECT = 'http://localhost/callback'

test('an instance admin without projects connects an agent to the whole server, and the agent creates the first project', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-xyz', email: 'owner@test.dev', password: 'password1234' } })
  assert.ok(s.status < 300, s.text)
  csrf = s.json.csrfToken
  assert.equal(app.admin.listProjects().length, 0, 'setup without a project name makes no project')

  const reg = await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Claude Code', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
  assert.equal(reg.status, 201, reg.text)
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: 'http://localhost:55830/callback', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state: 's', scope: 'content:read content:write content:publish schema:write admin', resource: 'http://cms.test/mcp' })
  const a = await call('GET', `/oauth/authorize?${q}`, { noAuth: true })
  assert.equal(a.status, 302, a.text)
  const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!

  // What the consent screen gets: no projects, but an instance admin, so it offers the whole server.
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`)
  assert.equal(info.status, 200, info.text)
  assert.deepEqual(info.json.projects, [])
  assert.equal(info.json.instanceAdmin, true)
  assert.ok(info.json.requested.includes('admin'))
  // TES-805: when the app registered itself (the consent screen says "Registered itself 3 minutes ago").
  assert.equal(info.json.client.source, 'dcr')
  assert.equal(info.json.client.verifiedHost, null)
  assert.match(info.json.client.registeredAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/)
  assert.ok(Math.abs(Date.parse(info.json.client.registeredAt) - Date.now()) < 60_000, info.json.client.registeredAt)
  // Only the signed-in person's session reads the request: not anonymous, not a token.
  const anonymous = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`, { noAuth: true })
  assert.equal(anonymous.status, 401, anonymous.text)
  assert.ok(!anonymous.text.includes('registeredAt'))
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { label: 'reader', currentPassword: 'password1234' } })
  assert.equal(pat.status, 201, pat.text)
  const byToken = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`, { token: pat.json.secret })
  assert.equal(byToken.status, 401, byToken.text)

  const ok = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { body: { organizations: '*', permissions: ['content:read', 'content:write', 'schema:write', 'admin'], currentPassword: 'password1234' } })
  assert.equal(ok.status, 200, ok.text)
  const code = new URL(ok.json.redirectTo).searchParams.get('code')!
  assert.equal(new URL(ok.json.redirectTo).port, '55830')
  const t = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: 'http://localhost:55830/callback', client_id: reg.json.client_id, resource: 'http://cms.test/mcp' } })
  assert.equal(t.status, 200, t.text)

  // The default URL, as Claude Code connects: no ?toolsets=.
  const rpc = (method: string, params?: unknown) => call('POST', '/mcp', { token: t.json.access_token, body: { jsonrpc: '2.0', id: 1, method, params } })
  const tools = await rpc('tools/list')
  assert.equal(tools.status, 200, tools.text)
  assert.ok(tools.json.result.tools.some((x: { name: string }) => x.name === 'create_project'), 'the agent can create the first project')
  const made = await rpc('tools/call', { name: 'create_project', arguments: { name: 'First site' } })
  assert.equal(made.status, 200, made.text)
  assert.notEqual(made.json.result.isError, true, made.text)
  assert.equal(app.admin.listProjects().length, 1)
  // TES-698: the endpoint is stateless (no server-to-client stream), so it cannot push tools/list_changed and does not
  // claim it can; the result says to list the tools again, and the next tools/list with the same token has the project tools.
  assert.match(JSON.parse(made.json.result.content[0].text).hint, /tools\/list/)
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.equal(init.json.result.capabilities.tools.listChanged, false)
  const after = (await rpc('tools/list')).json.result.tools as { name: string }[]
  assert.ok(after.some((x) => x.name === 'get_schema'), 'the project tools are listed now')
  assert.ok(!before(tools).includes('get_schema'), 'they were not before')
  // TES-875: with its one project the account connection keeps the tools that find and make others, and
  // get_project_context counts them as loaded, as tools/list lists them.
  for (const n of ['list_projects', 'list_organizations', 'create_project']) assert.ok(after.some((x) => x.name === n), n)
  const ctx = JSON.parse((await rpc('tools/call', { name: 'get_project_context', arguments: {} })).json.result.content[0].text)
  for (const n of ['list_projects', 'list_organizations', 'create_project']) assert.ok(ctx.tools.loaded.includes(n), n)
  // A project token of that project has none of them to offer.
  const pt = app.admin.createToken({ projectId: app.admin.listProjects()[0].id, label: 'site', permissions: ['admin'], createdBy: app.admin.listUsers()[0].id })
  const projectList = (await call('POST', '/mcp', { token: pt.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools.map((x: { name: string }) => x.name)
  for (const n of ['list_projects', 'list_organizations', 'create_project']) assert.ok(!projectList.includes(n), n)
})
const before = (r: { json: { result: { tools: { name: string }[] } } }) => r.json.result.tools.map((x) => x.name)
