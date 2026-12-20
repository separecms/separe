// TES-873: an agent can be granted schema changes and project management over OAuth.
//   - The 401 challenge of /mcp names every grantable scope (MCP clients authorize with exactly that scope, and the
//     consent screen offers only what was asked for); the consent screen still preselects read and drafts only.
//   - A call the grant lacks a scope for, while its person holds it, answers 403 with
//     WWW-Authenticate: Bearer error="insufficient_scope", scope="…" (the MCP step-up), with the JSON-RPC error and a hint.
//   - Denial paths: a person whose role lacks the permission gets the plain refusal (consent could not grant it) and cannot
//     approve it; API tokens never get the step-up.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness, type CallOpts } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h
const OWNER_PW = 'owner-password-1'
const ALL = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin']
const REDIRECT = 'http://localhost/callback'

const reg = await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'Claude Code', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
assert.equal(reg.status, 201, reg.text)
const clientId = reg.json.client_id as string

/** The authorization request an MCP SDK client sends: the scope of the challenge (or of a step-up). */
async function authorize(scope: string) {
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state: 's', scope, resource: 'http://cms.test/mcp' })
  const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  assert.equal(a.status, 302, a.text)
  return { verifier, requestId: new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')! }
}
/** The person approves (session `as`), and the client exchanges the code: the access token. */
async function connect(scope: string, choice: Record<string, unknown>, as: CallOpts = {}, password = OWNER_PW) {
  const { verifier, requestId } = await authorize(scope)
  const ok = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { ...as, body: { currentPassword: password, ...choice } })
  assert.equal(ok.status, 200, ok.text)
  const code = new URL(ok.json.redirectTo).searchParams.get('code')!
  const t = await call('POST', '/oauth/token', { anonymous: true, body: undefined, raw: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: 'http://cms.test/mcp' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  assert.equal(t.status, 200, t.text)
  return t.json.access_token as string
}
const rpc = (token: string, method: string, params?: unknown) => call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
const authParams = (header: string | null) => Object.fromEntries([...(header ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))
const definition = (name: string) => ({ name, type: 'document', fields: [{ name: 'title', type: 'string' }] })

let challengeScope = ''

test('the 401 challenge names every grantable scope; the consent screen preselects read and drafts only', async () => {
  const anon = await call('POST', '/mcp', { anonymous: true, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } } })
  assert.equal(anon.status, 401)
  const www = authParams(anon.headers.get('www-authenticate'))
  assert.equal(www.resource_metadata, 'http://cms.test/.well-known/oauth-protected-resource/mcp')
  assert.deepEqual(www.scope.split(' '), ALL)
  challengeScope = www.scope
  const prm = await call('GET', '/.well-known/oauth-protected-resource/mcp', { anonymous: true })
  assert.deepEqual(prm.json.scopes_supported, ALL)

  const { requestId } = await authorize(challengeScope)
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`)
  assert.equal(info.status, 200, info.text)
  assert.deepEqual(info.json.requested, ALL, 'schema changes and admin are offered')
  assert.deepEqual(info.json.defaults, ['content:read', 'content:write', 'assets:write'], 'never preselected: publish, schema:write, admin')
  assert.deepEqual(info.json.projects.find((p: { id: string }) => p.id === pid).permissions.sort(), [...ALL].sort(), 'the owner could tick each one')
})

test('a grant with schema:write upserts a type; one without gets the 403 step-up challenge', async () => {
  const drafts = await connect(challengeScope, { projectId: pid, permissions: ['content:read', 'content:write', 'assets:write'] })
  const refused = await rpc(drafts, 'tools/call', { name: 'upsert_type', arguments: { definition: definition('event') } })
  assert.equal(refused.status, 403, refused.text)
  const www = authParams(refused.headers.get('www-authenticate'))
  assert.match(refused.headers.get('www-authenticate')!, /^Bearer error="insufficient_scope"/)
  assert.equal(www.error, 'insufficient_scope')
  assert.equal(www.resource_metadata, 'http://cms.test/.well-known/oauth-protected-resource/mcp')
  assert.deepEqual(www.scope.split(' '), ['content:read', 'content:write', 'assets:write', 'schema:write'], 'what the grant holds and what the call needs')
  assert.ok(www.error_description)
  // The JSON-RPC error stays machine-readable, with a hint.
  assert.equal(refused.json.id, 1)
  assert.equal(refused.json.error.code, -32003)
  assert.equal(refused.json.error.data.code, 'insufficient_scope')
  assert.deepEqual(refused.json.error.data.details.required, ['schema:write'])
  assert.match(refused.json.error.data.hint, /consent screen/)
  // The same through call_tool, and through call_api on a schema route.
  const viaCallTool = await rpc(drafts, 'tools/call', { name: 'call_tool', arguments: { name: 'upsert_type', arguments: { definition: definition('event') } } })
  assert.equal(viaCallTool.status, 403, viaCallTool.text)
  assert.equal(authParams(viaCallTool.headers.get('www-authenticate')).error, 'insufficient_scope')
  // A step-up asks with the wider scope; TES-899: the consent screen preselects what the connection has and what it needs.
  const { requestId } = await authorize(www.scope)
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`)
  assert.ok(info.json.requested.includes('schema:write'))
  assert.deepEqual(info.json.stepUp, { added: ['schema:write'], needed: ['schema:write'] })
  assert.ok(info.json.defaults.includes('schema:write'))

  const schema = await connect(www.scope, { projectId: pid, permissions: ['content:read', 'content:write', 'assets:write', 'schema:write'] })
  const done = await rpc(schema, 'tools/call', { name: 'upsert_type', arguments: { definition: definition('event') } })
  assert.equal(done.status, 200, done.text)
  assert.equal(done.json.result.isError, false, done.text)
  assert.ok(h.app.schemas.get(pid).def.types.some((t: { name: string }) => t.name === 'event'))
})

test('a grant over all projects without admin gets the step-up for create_project; with admin it creates one', async () => {
  const noAdmin = await connect(challengeScope, { organizations: '*', permissions: ['content:read', 'content:write', 'schema:write'] })
  const refused = await rpc(noAdmin, 'tools/call', { name: 'create_project', arguments: { name: 'Next site' } })
  assert.equal(refused.status, 403, refused.text)
  const www = authParams(refused.headers.get('www-authenticate'))
  assert.equal(www.error, 'insufficient_scope')
  assert.deepEqual(www.scope.split(' '), ['content:read', 'content:write', 'schema:write', 'admin'])
  assert.match(refused.json.error.data.hint, /Custom/, 'TES-899: the step-up opens on Custom with admin ticked')

  const admin = await connect(www.scope, { organizations: '*', permissions: ['content:read', 'content:write', 'schema:write', 'admin'] })
  const made = await rpc(admin, 'tools/call', { name: 'create_project', arguments: { name: 'Next site' } })
  assert.equal(made.status, 200, made.text)
  assert.notEqual(made.json.result.isError, true, made.text)
  const project = JSON.parse(made.json.result.content[0].text).project
  assert.equal(project.schemaOwner, 'live', 'a new project starts with a live schema')
  // The same grant sets up the schema of the new project.
  const typed = await rpc(admin, 'tools/call', { name: 'upsert_type', arguments: { project: project.id, definition: definition('post') } })
  assert.equal(typed.json.result.isError, false, typed.text)
})

test('denial: a person whose role lacks the permission gets the plain refusal and cannot approve it; API tokens never step up', async () => {
  const editor = await h.member('editor@sec.test', 'editor')
  const as = { cookie: editor.cookie, csrf: editor.csrf }
  // The editor cannot grant what the role does not have.
  const { requestId } = await authorize(challengeScope)
  const tooMuch = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { ...as, body: { currentPassword: 'member-password-1', projectId: pid, permissions: ['content:read', 'schema:write'] } })
  assert.equal(tooMuch.status, 403, tooMuch.text)
  assert.match(tooMuch.json.error_description ?? tooMuch.json.error?.message ?? tooMuch.text, /does not have schema:write/)
  const tok = await connect(challengeScope, { projectId: pid, permissions: ['content:read', 'content:write'] }, as, 'member-password-1')
  const refused = await rpc(tok, 'tools/call', { name: 'upsert_type', arguments: { definition: definition('page') } })
  assert.equal(refused.status, 200, refused.text)
  assert.equal(refused.headers.get('www-authenticate'), null, 'no step-up: consent could not grant it')
  assert.equal(refused.json.result.isError, true)
  assert.match(refused.json.result.structuredContent.error.code, /^(forbidden|tool_not_granted)$/)
  // An editor's grant without admin cannot step up to create projects either (not an organization administrator or developer).
  const all = await connect(challengeScope, { organizations: '*', permissions: ['content:read'] }, as, 'member-password-1')
  const create = await rpc(all, 'tools/call', { name: 'create_project', arguments: { name: 'Nope' } })
  assert.equal(create.headers.get('www-authenticate'), null)
  assert.notEqual(create.status, 403)

  // A project API token without schema:write: the tool error, never the OAuth step-up.
  const token = await h.token(['content:read', 'content:write'])
  const plain = await rpc(token, 'tools/call', { name: 'upsert_type', arguments: { definition: definition('page') } })
  assert.equal(plain.status, 200, plain.text)
  assert.equal(plain.headers.get('www-authenticate'), null)
  assert.match(plain.json.result.structuredContent.error.code, /^(forbidden|tool_not_granted)$/)
})
