// TES-583: write scopes on a person's own credentials: personal agent tokens and connected apps, for one project and for
// all of them. They add to the person's limits, never lift one, and an app keeps its limit when it connects again.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/projects/${pid}`, A = `/p/${pid}/v1`
const OWNER = 'owner-password-1', MEMBER = 'member-password-1'
const EDITOR = ['content:read', 'content:write', 'content:publish']
const TITLE = { filter: null, fields: ['title'], locales: null }
let n = 0
const next = () => `value ${++n}`
type Person = CallOpts & { id: string; role: string }
const person = async (writeScope: unknown, permissions = EDITOR): Promise<Person> => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Creds ${++n}`, permissions, writeScope } }); assert.equal(r.status, 201, r.text)
  const m = await h.member(`creds${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf, id: m.user.id, role: r.json.role.id }
}
const as = (p: Person | null): CallOpts => (p ? { cookie: p.cookie, csrf: p.csrf } : {})
const ok = (r: Res, what = '') => { assert.ok(r.status < 300, `${what} ${r.status} ${r.text}`); return r.json }
const create = (p: Person | null, body: Record<string, unknown>) => call('POST', '/v1/auth/agent-tokens', { ...as(p), body: { currentPassword: p ? MEMBER : OWNER, label: `t${++n}`, ...body } })
const patch = (p: Person | null, id: string, body: Record<string, unknown>) => call('PATCH', `/v1/auth/agent-tokens/${id}`, { ...as(p), body })
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  if (!r.json.result) return { error: r.json.error?.data?.code ?? r.json.error?.message ?? `status ${r.status}`, data: null as any }
  const data = JSON.parse(r.json.result.content[0].text)
  return { error: r.json.result.isError ? String(data.error?.code) : null, data }
}
const edit = async (token: string, id: string, set: Record<string, unknown>) => (await tool(token, 'edit_document', { project: pid, id, set })).error

test('setup', async () => {
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'text' }, { name: 'team', type: 'string' }, { name: 'owner', type: 'user' }] }] } } }))
  ok(await call('POST', `${A}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'n1', _type: 'note', title: 'One', team: 'north' } }, { create: { _id: 's1', _type: 'note', title: 'Two', team: 'south' } }] } }))
})

test('a personal agent token: its own limit and the person\'s both apply', async () => {
  const p = await person({ filter: 'team == "north"' })
  const t = ok(await create(p, { permissions: EDITOR, writeScope: { fields: ['title'] } }))
  assert.deepEqual(t.token.writeScope, TITLE)
  assert.equal(await edit(t.secret, 'n1', { title: 'By an agent' }), null)
  assert.equal(await edit(t.secret, 'n1', { text: next() }), 'field_not_writable', 'its own limit')
  assert.equal(await edit(t.secret, 's1', { title: 'x' }), 'document_out_of_scope', 'the limit of the person')
  const who = await tool(t.secret, 'get_project_context', { project: pid })
  assert.equal(who.data.scope.writeScopes.length, 2, JSON.stringify(who.data.scope))
  // A wider limit of its own does not widen the person's.
  ok(await patch(p, t.token.id, { writeScope: { filter: 'team == "south"' } }))
  assert.equal(await edit(t.secret, 's1', { title: 'x' }), 'document_out_of_scope'); assert.equal(await edit(t.secret, 'n1', { title: 'x' }), 'document_out_of_scope')
  ok(await patch(p, t.token.id, { writeScope: null }))
  assert.equal(await edit(t.secret, 'n1', { text: next() }), null); assert.equal(await edit(t.secret, 's1', { title: 'x' }), 'document_out_of_scope')
  // A patch of something else keeps the limit.
  ok(await patch(p, t.token.id, { writeScope: { fields: ['title'] } })); assert.deepEqual(ok(await patch(p, t.token.id, { label: 'Renamed' })).token.writeScope, TITLE)
})

test('identity() in the limit is the person', async () => {
  const p = await person(null)
  ok(await call('POST', `${A}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'mine', _type: 'note', title: 'x', owner: { _type: 'userRef', id: p.id } } }] } }))
  const t = ok(await create(p, { permissions: EDITOR, writeScope: { filter: 'owner.id == identity()' } }))
  assert.equal(await edit(t.secret, 'mine', { title: 'y' }), null); assert.equal(await edit(t.secret, 'n1', { title: 'y' }), 'document_out_of_scope')
})

test('an owner\'s token with everything they have does not administer while it has a limit', async () => {
  const t = ok(await create(null, { writeScope: { fields: ['title'] } }))
  assert.equal(t.token.granted, null); assert.ok(!t.token.permissions.includes('admin'))
  assert.equal(await edit(t.secret, 'n1', { title: 'Owner' }), null); assert.equal(await edit(t.secret, 'n1', { text: next() }), 'field_not_writable')
  // None of the ways around: the schema, a wider role or token, an organization, the server, the HTTP API behind call_api.
  for (const [name, args] of [
    ['upsert_type', { project: pid, definition: { name: 'x', type: 'document', fields: [{ name: 'title', type: 'string' }] } }], ['create_project', { name: 'Escape' }], ['get_instance_status', {}],
    ['call_api', { project: pid, method: 'POST', path: `${P}/roles`, body: { name: 'Wide', permissions: EDITOR } }], ['call_api', { project: pid, method: 'POST', path: `${P}/automations`, body: {} }],
    ['call_api', { project: pid, method: 'PATCH', path: `/v1/auth/agent-tokens/${t.token.id}`, body: { writeScope: null } }],
  ] as const) assert.ok((await tool(t.secret, name, args)).error, `${name} ${JSON.stringify(args).slice(0, 120)}`)
  assert.equal(app.admin.listProjects().some((p) => p.name === 'Escape'), false)
  assert.deepEqual(agents(app).credentials.personal(t.token.id)!.writeScope, TITLE)
  // Taking the limit away gives administration back: that asks to confirm, a narrower limit does not.
  ok(await patch(null, t.token.id, { writeScope: { fields: ['title', 'text'] } }))
  const asked = await patch(null, t.token.id, { writeScope: null }); assert.equal(asked.status, 403, asked.text); assert.equal(asked.json.error.code, 'reauth_required')
  const back = ok(await patch(null, t.token.id, { writeScope: null, currentPassword: OWNER })); assert.equal(back.token.permissions, null)
})

test('input: refused with the reason', async () => {
  const p = await person(null)
  const clash = await create(null, { permissions: ['content:read', 'content:write', 'schema:write'], writeScope: { fields: ['title'] } })
  assert.equal(clash.status, 422, clash.text); assert.equal(clash.json.error.code, 'write_scope_not_available')
  assert.equal((await create(p, { permissions: EDITOR, writeScope: { filter: 'office->x == 1' } })).json.error.code, 'invalid_write_filter')
  const t = ok(await create(null, { permissions: ['content:read', 'content:write'], writeScope: { fields: ['title'] } }))
  assert.equal((await patch(null, t.token.id, { permissions: ['content:read', 'schema:write'] })).status, 422, 'the permission later')
  assert.equal((await patch(p, t.token.id, { writeScope: null })).status, 404, 'the token of somebody else')
  assert.equal((await call('PATCH', `/v1/auth/agent-tokens/${t.token.id}`, { token: t.secret, body: { writeScope: null } })).status >= 400, true, 'a token does not change itself')
})

test('a damaged stored limit allows no change', async () => {
  const p = await person(null)
  const t = ok(await create(p, { permissions: EDITOR, writeScope: { fields: ['title'] } }))
  app.admin.db.prepare('UPDATE personal_tokens SET write_scope = ? WHERE id = ?').run('{"fields":["title"]}', t.token.id)
  assert.equal(await edit(t.secret, 'n1', { title: 'z' }), 'document_out_of_scope')
})

// ---------------------------------------------------------------- connected apps
const REDIRECT = 'http://localhost/callback'
const form = (o: Record<string, string>): CallOpts => ({ anonymous: true, raw: new URLSearchParams(o).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
const register = async () => ok(await call('POST', '/oauth/register', { anonymous: true, body: { client_name: `App ${++n}`, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })).client_id as string
/** Connects an app and answers with its token and what the consent screen was told. */
const connect = async (p: Person | null, client: string, choice: Record<string, unknown>) => {
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 's', resource: 'http://cms.test/mcp' })
  const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  const request = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const info = ok(await call('GET', `/v1/oauth/requests/${request}`, as(p)))
  const yes = ok(await call('POST', `/v1/oauth/requests/${request}/approve`, { ...as(p), body: { currentPassword: p ? MEMBER : OWNER, ...choice } }))
  const t = ok(await call('POST', '/oauth/token', form({ grant_type: 'authorization_code', code: new URL(yes.redirectTo).searchParams.get('code')!, code_verifier: verifier, redirect_uri: REDIRECT, client_id: client, resource: 'http://cms.test/mcp' })))
  return { token: t.access_token as string, info }
}
const grantOf = async (p: Person | null, client: string) => ok(await call('GET', '/v1/auth/agent-access', as(p))).grants.find((g: { client: { id: string } }) => g.client.id === client)
const limit = (p: Person | null, id: string, writeScope: unknown, extra: Record<string, unknown> = {}) => call('PATCH', `/v1/auth/agent-grants/${id}`, { ...as(p), body: { writeScope, ...extra } })

for (const [kind, choice] of [['one project', () => ({ projectId: pid })], ['every project', () => ({ organizations: '*' })]] as const) {
  test(`a connected app (${kind}): a limit of its own, kept when it connects again`, async () => {
    const p = await person({ filter: 'team == "north" || owner.id == identity()' })
    const client = await register()
    const first = await connect(p, client, { ...choice(), permissions: EDITOR })
    assert.equal(await edit(first.token, 'n1', { text: next() }), null, 'no limit of its own yet')
    const g = await grantOf(p, client); assert.equal(g.writeScope, null)
    assert.deepEqual(ok(await limit(p, g.id, { fields: ['title'] })).grant.writeScope, TITLE)
    assert.equal(await edit(first.token, 'n1', { text: next() }), 'field_not_writable'); assert.equal(await edit(first.token, 'n1', { title: 'y' }), null); assert.equal(await edit(first.token, 's1', { title: 'y' }), 'document_out_of_scope')
    // The app connects again: the new connection has the limit, and the consent screen says so.
    const again = await connect(p, client, { ...choice(), permissions: EDITOR })
    assert.deepEqual(again.info.existing.writeScope, TITLE)
    const now = await grantOf(p, client); assert.notEqual(now.id, g.id); assert.deepEqual(now.writeScope, TITLE)
    assert.equal(await edit(again.token, 'n1', { text: next() }), 'field_not_writable')
    // identity() is the person, not the app's credential.
    const own = `own${++n}`
    ok(await call('POST', `${A}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: own, _type: 'note', title: 'x', owner: { _type: 'userRef', id: p.id } } }] } }))
    ok(await limit(p, now.id, { filter: 'owner.id == identity()' }))
    assert.equal(await edit(again.token, own, { title: 'mine' }), null); assert.equal(await edit(again.token, 'n1', { title: 'x' }), 'document_out_of_scope')
    // Nobody else changes it, and an app does not change its own.
    const other = await person(null)
    assert.equal((await limit(other, now.id, null)).status, 404)
    assert.ok((await tool(again.token, 'call_api', { project: pid, method: 'PATCH', path: `/v1/auth/agent-grants/${now.id}`, body: { writeScope: null } })).error)
    assert.equal((await limit(p, now.id, { sites: ['a'] })).status, 400)
  })
}

test('an app of an administrator: no administration under a limit, and confirmed when the limit goes', async () => {
  for (const choice of [{ projectId: pid }, { organizations: '*' }]) {
    const client = await register()
    const c = await connect(null, client, { ...choice, permissions: [...EDITOR, 'schema:write', 'admin'] })
    const type = { project: pid, definition: { name: `t${++n}`, type: 'document', fields: [{ name: 'title', type: 'string' }] } }
    // The schema of this project comes from a deploy: whoever may change it is told so, whoever may not is refused before.
    assert.equal((await tool(c.token, 'upsert_type', type)).error, 'schema_managed_in_code')
    const g = await grantOf(null, client)
    ok(await limit(null, g.id, { fields: ['title'] }))
    const no = (await tool(c.token, 'upsert_type', type)).error; assert.ok(no && no !== 'schema_managed_in_code', String(no)); assert.equal(await edit(c.token, 'n1', { text: next() }), 'field_not_writable')
    const asked = await limit(null, g.id, null); assert.equal(asked.json.error?.code, 'reauth_required', asked.text)
    ok(await limit(null, g.id, null, { currentPassword: OWNER }))
    assert.equal((await tool(c.token, 'upsert_type', type)).error, 'schema_managed_in_code')
  }
})

test('a project admin limits a connected app of their project too', async () => {
  const p = await person(null), client = await register()
  const c = await connect(p, client, { projectId: pid, permissions: EDITOR })
  const g = await grantOf(p, client)
  assert.deepEqual(ok(await call('PATCH', `${P}/tokens/${g.tokenId}`, { body: { writeScope: { fields: ['title'] } } })).token.writeScope, TITLE)
  assert.equal(await edit(c.token, 'n1', { text: next() }), 'field_not_writable')
  assert.deepEqual((await grantOf(p, client)).writeScope, TITLE)
  assert.deepEqual(ok(await call('GET', `${P}/oauth/grants`)).grants.find((x: { id: string }) => x.id === g.id).writeScope, TITLE)
})
