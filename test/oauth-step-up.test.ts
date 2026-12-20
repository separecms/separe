// TES-899: the consent screen of a step-up, and one connection per app and person.
//   - A request from an app the person connected before (the same client id and resource) carries `existing` (what the
//     connection may do, where it reaches, its datasets) and, when it asks for scopes the connection lacks, `stepUp`
//     (`added`: the new scopes, `needed`: the ones to preselect). First connections are unchanged.
//   - After the new grant's token is issued, the person's earlier grants of the same client are revoked (recorded as
//     oauth.grant_replaced); before that they keep working.
//   - Denial paths: another person's grant is never shown or replaced; another client's grant is untouched; a step-up
//     grants only what the person ticks (and nothing the app did not ask for or hold); the confirmation still applies.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness, type CallOpts } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const OWNER_PW = 'owner-password-1'
const ALL = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin']
const DRAFTS = ['content:read', 'content:write', 'assets:write']
const REDIRECT = 'http://localhost/callback'
const org = app.admin.project(pid)!.organizationId

async function register(name: string) {
  const reg = await call('POST', '/oauth/register', { anonymous: true, body: { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
  assert.equal(reg.status, 201, reg.text)
  return reg.json.client_id as string
}
async function authorize(clientId: string, scope: string) {
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state: 's', scope, resource: 'http://cms.test/mcp' })
  const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  assert.equal(a.status, 302, a.text)
  return { clientId, verifier, requestId: new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')! }
}
type Req = Awaited<ReturnType<typeof authorize>>
const info = (r: Req, as: CallOpts = {}) => call('GET', `/v1/oauth/requests/${encodeURIComponent(r.requestId)}`, as)
const approve = (r: Req, choice: Record<string, unknown>, as: CallOpts = {}, password: string | null = OWNER_PW) =>
  call('POST', `/v1/oauth/requests/${encodeURIComponent(r.requestId)}/approve`, { ...as, body: { ...(password ? { currentPassword: password } : {}), ...choice } })
async function exchange(r: Req, redirectTo: string) {
  const code = new URL(redirectTo).searchParams.get('code')!
  const t = await call('POST', '/oauth/token', { anonymous: true, raw: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: r.verifier, redirect_uri: REDIRECT, client_id: r.clientId, resource: 'http://cms.test/mcp' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  assert.equal(t.status, 200, t.text)
  return t.json as { access_token: string; refresh_token: string; scope: string }
}
async function connect(clientId: string, scope: string, choice: Record<string, unknown>, as: CallOpts = {}, password = OWNER_PW) {
  const r = await authorize(clientId, scope)
  const ok = await approve(r, choice, as, password)
  assert.equal(ok.status, 200, ok.text)
  return exchange(r, ok.json.redirectTo)
}
const rpc = (token: string, method: string, params?: unknown) => call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
const upsertType = (token: string, name: string) => rpc(token, 'tools/call', { name: 'upsert_type', arguments: { definition: { name, type: 'document', fields: [{ name: 'title', type: 'string' }] } } })
const authParams = (header: string | null) => Object.fromEntries([...(header ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))
const grantsOf = async (as: CallOpts = {}) => (await call('GET', '/v1/auth/agent-access', as)).json.grants as { id: string; client: { id: string }; permissions: string[] }[]
const audit = (action: string) => app.admin.db.prepare('SELECT target_id, actor_id, details FROM audit_log WHERE action = ? ORDER BY ts, id').all(action) as { target_id: string; actor_id: string; details: string }[]

test('a first connection is unchanged: no existing connection, read and drafts preselected', async () => {
  const r = await authorize(await register('First app'), ALL.join(' '))
  const i = await info(r)
  assert.equal(i.status, 200, i.text)
  assert.equal(i.json.existing, null)
  assert.equal(i.json.stepUp, null)
  assert.deepEqual(i.json.requested, ALL)
  assert.deepEqual(i.json.defaults, DRAFTS, 'publish, schema:write and admin are never preselected')
})

test('a step-up: the existing choices and the needed scope are preselected; the old token works until the new one is issued', async () => {
  const clientId = await register('Claude Code')
  const first = await connect(clientId, ALL.join(' '), { projectId: pid, permissions: DRAFTS })
  const [grant] = (await grantsOf()).filter((g) => g.client.id === clientId)
  const refused = await upsertType(first.access_token, 'event')
  assert.equal(refused.status, 403, refused.text)
  const www = authParams(refused.headers.get('www-authenticate'))
  assert.deepEqual(www.scope.split(' '), [...DRAFTS, 'schema:write'])

  // The client re-authorizes with the challenge's scope.
  const r = await authorize(clientId, www.scope)
  const i = (await info(r)).json
  assert.equal(i.existing.id, grant.id)
  assert.deepEqual(i.existing.permissions, DRAFTS)
  assert.deepEqual(i.existing.reach, { all: false, organizations: [{ id: org, projects: [pid] }] })
  assert.equal(i.existing.requireApproval, false)
  assert.equal(i.existing.replaces, 1)
  assert.deepEqual(i.stepUp, { added: ['schema:write'], needed: ['schema:write'] })
  assert.deepEqual(i.defaults, ['content:read', 'content:write', 'assets:write', 'schema:write'], 'what it has, and what it needs')

  const ok = await approve(r, { projectId: pid, permissions: [...DRAFTS, 'schema:write'] })
  assert.equal(ok.status, 200, ok.text)
  // Approved, the code not exchanged yet: the old connection still works.
  assert.equal((await rpc(first.access_token, 'tools/list')).status, 200)
  const next = await exchange(r, ok.json.redirectTo)
  assert.equal((await upsertType(next.access_token, 'event')).json.result.isError, false)
  // Now the old grant is gone: its access and refresh tokens no longer work, and the person sees one connection.
  assert.equal((await rpc(first.access_token, 'tools/list')).status, 401)
  const refresh = await call('POST', '/oauth/token', { anonymous: true, raw: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  assert.equal(refresh.status, 400)
  const mine = (await grantsOf()).filter((g) => g.client.id === clientId)
  assert.equal(mine.length, 1)
  assert.notEqual(mine[0].id, grant.id)
  assert.ok(mine[0].permissions.includes('schema:write'))
  // The project's connected apps list one connection of the app too.
  const listed = (await call('GET', `/v1/projects/${pid}/oauth/grants`)).json.grants.filter((g: { client: { id: string } }) => g.client.id === clientId)
  assert.equal(listed.length, 1)
  // Recorded: the approval names what it replaces, and the replacement itself.
  const replaced = audit('oauth.grant_replaced').filter((e) => e.target_id === grant.id)
  assert.equal(replaced.length, 1)
  assert.equal(JSON.parse(replaced[0].details).replacedBy, mine[0].id)
  assert.equal(replaced[0].actor_id, app.admin.userByEmail('owner@sec.test')!.id, 'the person who approved it')
  assert.ok(audit('oauth.request_approved').some((e) => JSON.parse(e.details).replaces?.includes(grant.id)))
})

test('a reconnect that asks for every scope preselects the scope a call was refused for (and nothing else new)', async () => {
  const clientId = await register('Reconnecting app')
  const first = await connect(clientId, ALL.join(' '), { projectId: pid, permissions: DRAFTS })
  // No refusal yet: a step-up that marks what is new and preselects only what the connection has.
  const plain = (await info(await authorize(clientId, ALL.join(' ')))).json
  assert.deepEqual(plain.stepUp, { added: ['content:publish', 'schema:write', 'admin'], needed: [] })
  assert.deepEqual(plain.defaults, DRAFTS)
  // After a refusal for schema:write, the same request preselects it; admin and publishing stay unticked.
  assert.equal((await upsertType(first.access_token, 'venue')).status, 403)
  const again = (await info(await authorize(clientId, ALL.join(' ')))).json
  assert.deepEqual(again.stepUp, { added: ['content:publish', 'schema:write', 'admin'], needed: ['schema:write'] })
  assert.deepEqual(again.defaults, [...DRAFTS, 'schema:write'])
  // A request that adds nothing is no step-up, but still the existing connection (Allow replaces it).
  const same = (await info(await authorize(clientId, DRAFTS.join(' ')))).json
  assert.equal(same.stepUp, null)
  assert.equal(same.existing.permissions.length, 3)
})

test('a connection over all projects: its reach and "ask before admin changes" are preselected; the confirmation still applies', async () => {
  const clientId = await register('Workspace app')
  const first = await connect(clientId, ALL.join(' '), { organizations: '*', permissions: ['content:read', 'content:write', 'admin'], requireApproval: true })
  const made = await rpc(first.access_token, 'tools/list')
  assert.equal(made.status, 200)
  const r = await authorize(clientId, ['content:read', 'content:write', 'admin', 'schema:write'].join(' '))
  const i = (await info(r)).json
  assert.deepEqual(i.existing.reach, { all: true, organizations: [] })
  assert.equal(i.existing.requireApproval, true)
  assert.deepEqual(i.stepUp.needed, ['schema:write'])
  // Admin is in the grant: the confirmation is asked again (no password, no confirmed session: refused).
  const unconfirmed = await approve(r, { organizations: '*', permissions: ['content:read', 'content:write', 'admin', 'schema:write'], requireApproval: true }, {}, null)
  assert.equal(unconfirmed.status, 403, unconfirmed.text)
  assert.equal(unconfirmed.json.error.code, 'reauth_required')
  assert.equal((await rpc(first.access_token, 'tools/list')).status, 200, 'a refused approval replaces nothing')
  const wrong = await approve(r, { organizations: '*', permissions: ['content:read', 'content:write', 'admin', 'schema:write'] }, {}, 'not-the-password')
  assert.ok(wrong.status >= 400, wrong.text)
  const ok = await approve(r, { organizations: '*', permissions: ['content:read', 'content:write', 'admin', 'schema:write'], requireApproval: true })
  assert.equal(ok.status, 200, ok.text)
  await exchange(r, ok.json.redirectTo)
  assert.equal((await rpc(first.access_token, 'tools/list')).status, 401)
  assert.equal((await grantsOf()).filter((g) => g.client.id === clientId).length, 1)
})

test('denial: a step-up grants only what the person ticks, never a scope the app neither asked for nor holds', async () => {
  const clientId = await register('Narrow app')
  await connect(clientId, ALL.join(' '), { projectId: pid, permissions: ['content:read', 'content:write'] })
  const r = await authorize(clientId, 'content:read content:write assets:write')
  // admin: not asked for and not held.
  const admin = await approve(r, { projectId: pid, permissions: ['content:read', 'content:write', 'assets:write', 'admin'] })
  assert.equal(admin.status, 400, admin.text)
  assert.match(admin.text, /did not request admin/)
  // The person leaves the new scope unticked: the new grant has exactly what was ticked.
  const ok = await approve(r, { projectId: pid, permissions: ['content:read', 'content:write'] })
  assert.equal(ok.status, 200, ok.text)
  const t = await exchange(r, ok.json.redirectTo)
  assert.deepEqual(t.scope.split(' ').sort(), ['content:read', 'content:write'])
  const [g] = (await grantsOf()).filter((x) => x.client.id === clientId)
  assert.deepEqual(g.permissions.sort(), ['content:read', 'content:write'])
})

test('denial: another person\'s grant of the same client is never shown or replaced; another client\'s grant is untouched', async () => {
  const clientId = await register('Shared app')
  const other = await register('Other app')
  const ownerTok = await connect(clientId, ALL.join(' '), { projectId: pid, permissions: DRAFTS })
  const otherTok = await connect(other, ALL.join(' '), { projectId: pid, permissions: DRAFTS })
  const editor = await h.member('stepup-editor@sec.test', 'editor')
  const as = { cookie: editor.cookie, csrf: editor.csrf }
  // The editor connects the same client: a first connection for them (the owner's grant is not theirs).
  const r = await authorize(clientId, ALL.join(' '))
  const i = (await info(r, as)).json
  assert.equal(i.existing, null)
  assert.equal(i.stepUp, null)
  const ok = await approve(r, { projectId: pid, permissions: ['content:read', 'content:write'] }, as, 'member-password-1')
  assert.equal(ok.status, 200, ok.text)
  await exchange(r, ok.json.redirectTo)
  assert.equal((await rpc(ownerTok.access_token, 'tools/list')).status, 200, 'the owner\'s grant of the same client stays')
  assert.equal((await grantsOf()).filter((g) => g.client.id === clientId).length, 1)
  // The owner reconnects the first client: the other client's grant stays.
  await connect(clientId, ALL.join(' '), { projectId: pid, permissions: [...DRAFTS, 'schema:write'] })
  assert.equal((await rpc(otherTok.access_token, 'tools/list')).status, 200, 'another client\'s grant is untouched')
  assert.equal((await rpc(ownerTok.access_token, 'tools/list')).status, 401, 'the owner\'s earlier grant of this client is replaced')
  assert.equal((await grantsOf(as)).filter((g) => g.client.id === clientId).length, 1, 'the editor keeps theirs')
  // A request the editor opens never reveals the owner's connection, even after the owner's step-up.
  assert.equal((await info(await authorize(clientId, ALL.join(' ')), as)).json.existing.id, (await grantsOf(as)).find((g) => g.client.id === clientId)!.id)
})
