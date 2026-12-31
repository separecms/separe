// TES-1012: who may make a custom MCP server, what its credentials open, and what ends them. What a server shows is in
// mcp-servers-matrix.test.ts.
import { setInstanceModules } from '../src/modules.ts'
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness, type Res, type CallOpts } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const S = `/v1/projects/${pid}/mcp-servers`
const ok = (r: Res) => { assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const no = (r: Res, status: number, code: string) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error.code ?? r.json.error, code, r.text); assert.ok(r.json.error.hint, r.text) }
type As = Pick<CallOpts, 'cookie' | 'csrf' | 'token'>
const PW = 'owner-password-1', MPW = 'member-password-1'
ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'status', type: 'string' }, { name: 'note', type: 'string', visibility: 'private' }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] } } }))
ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'a', _type: 'post', title: 'One', status: 'open' } }, { create: { _id: 'm', _type: 'memo', title: 'Internal' } }] } }))

const make = (definition: Record<string, unknown>, as: As = {}, title = 'Helper') => call('POST', S, { ...as, body: { title, definition } })
const role = async (permissions: string[], extra: Record<string, unknown> = {}) => ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: `R${Math.random()}`, permissions, ...extra } })).role.id as string
const rpc = (address: string, bearer: string | undefined, method: string, params?: unknown, headers?: Record<string, string>) => call('POST', address, { ...(bearer ? { token: bearer } : { anonymous: true }), headers, body: { jsonrpc: '2.0', id: 1, method, params } })
const path = (s: { url: string }) => new URL(s.url).pathname
const run = async (s: { url: string }, bearer: string, name: string, args: Record<string, unknown> = {}) => { const r = await rpc(path(s), bearer, 'tools/call', { name, arguments: args }); return r.json.result?.structuredContent ?? r.json }
const works = async (s: { url: string }, bearer: string) => (await rpc(path(s), bearer, 'tools/list')).status === 200
const newToken = async (id: string, body: Record<string, unknown> = {}, as: As = {}, currentPassword = PW) => call('POST', `${S}/${id}/tokens`, { ...as, body: { label: 'Bot', currentPassword, ...body } })

test('a definition is checked: what it names exists, what it means is safe', async () => {
  const bad: [Record<string, unknown>, string][] = [
    [{}, 'types'], [{ types: {} }, 'types'], [{ types: { nope: {} } }, 'types.nope'], [{ types: { post: { filter: 'author->name == "x"' } } }, 'types.post.filter'], [{ types: { post: { filter: '*[_type == "memo"]' } } }, 'types.post.filter'],
    [{ types: { post: { filter: 'owner == identity()' } } }, 'types.post.filter'], [{ types: { post: { filter: 'gone == 1' } } }, 'types.post.filter'], [{ types: { post: { filter: 'note == "x"' } } }, 'types.post.filter'],
    [{ types: { post: { write: true } } }, 'types.post.write'], [{ access: 'draft', types: { post: {} } }, 'types'], [{ types: { memo: {} } }, 'types.memo.private'], [{ types: { lead: { private: true } } }, 'privateFields'],
    [{ types: { post: {} }, tools: ['call_api'] }, 'tools'], [{ types: { post: {} }, tools: ['publish'] }, 'tools'], [{ types: { post: {} }, dataset: 'nope' }, 'dataset'], [{ types: { post: {} }, perMinute: 0 }, 'perMinute'],
    [{ types: { post: {} }, people: ['usr_nobody'] }, 'people'], [{ types: { post: {} }, surprise: 1 }, 'surprise'], [{ access: 'draft', types: { post: { write: true } }, locales: ['xx'] }, 'locales'],
  ]
  for (const [d, field] of bad) { const r = await make(d); no(r, 422, 'invalid_mcp_server'); assert.equal(r.json.error.details.field, field, r.text) }
})

test('managing needs mcp:manage, and nobody puts in more than they have', async () => {
  for (const r of ['viewer', 'contributor', 'editor', 'developer']) {
    const m = await h.member(`${r}@mcp.test`, r)
    no(await call('GET', S, m), 403, 'forbidden'); no(await make({ types: { post: {} } }, m), 403, 'forbidden')
  }
  assert.ok([401, 403, 404].includes((await call('GET', S, { anonymous: true })).status))
  const m = await h.member('manager@mcp.test', await role(['content:read', 'mcp:manage'], { types: { read: ['post'], write: [] } }))
  no(await make({ types: { memo: { private: true } } }, m), 403, 'mcp_server_beyond_access')
  no(await make({ access: 'draft', types: { post: { write: true } } }, m), 403, 'mcp_server_beyond_access')
  no(await make({ types: { post: {} }, privateFields: true }, m), 403, 'mcp_server_beyond_access')
  const mine = ok(await make({ types: { post: {} } }, m)).server
  // Reading: they make the token. One that may write is an admin's, also while the server only reads.
  ok(await newToken(mine.id, {}, m, MPW)); no(await newToken(mine.id, { access: 'server' }, m, MPW), 403, 'forbidden')
  // Somebody else's wider server: its words and its switch, not its content, and no token for it.
  const wide = ok(await make({ types: { memo: { private: true }, post: {} } })).server
  no(await call('PATCH', `${S}/${wide.id}`, { ...m, body: { definition: { media: 'library' } } }), 403, 'mcp_server_beyond_access')
  no(await newToken(wide.id, {}, m, MPW), 403, 'mcp_server_beyond_access')
  no(await call('PATCH', `${S}/${wide.id}`, { ...m, body: { takeOver: true } }), 403, 'mcp_server_beyond_access')
  ok(await call('PATCH', `${S}/${wide.id}`, { ...m, body: { enabled: false } }))
  no(await call('PATCH', `${S}/${wide.id}`, { ...m, body: { enabled: true } }), 403, 'mcp_server_beyond_access')
  // A project token is nobody: it owns nothing and mints nothing.
  const admin = await h.token(['admin'])
  assert.equal((await call('POST', S, { token: admin, body: { title: 'x', definition: { types: { post: {} } } } })).json.server, undefined)
  assert.equal((await call('POST', `${S}/${mine.id}/tokens`, { token: admin, body: { label: 'x' } })).status, 403)
  assert.equal((await call('DELETE', `${S}/${mine.id}`, { token: admin })).status, 403)
})

test('a token opens its own server and nothing else; no other credential opens a server', async () => {
  const one = ok(await make({ types: { post: {} } })).server, two = ok(await make({ types: { post: {} } })).server
  const t = ok(await newToken(one.id)).secret as string
  assert.ok(await works(one, t))
  assert.equal((await rpc(path(two), t, 'tools/list')).status, 401)
  for (const [m, p] of [['POST', '/mcp'], ['GET', `/v1/projects/${pid}`], ['GET', `/p/${pid}/v1/data/query/production?query=*`], ['GET', '/v1/auth/me'], ['POST', `/p/${pid}/v1/data/mutate/production`]] as const) assert.equal((await call(m, p, { token: t, ...(m === 'POST' ? { body: {} } : {}) })).status, 401, p)
  const others = [await h.token(['content:read']), await h.token(['admin']), ok(await call('POST', '/v1/auth/agent-tokens', { body: { label: 'me', currentPassword: PW } })).secret as string, 'tsm_wrong']
  for (const x of others) assert.equal((await rpc(path(one), x, 'tools/list')).status, 401)
  const cookie = await call('POST', path(one), { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(cookie.status, 401, 'a session in the Studio is no credential here')
  assert.match(cookie.headers.get('www-authenticate') ?? '', new RegExp(`oauth-protected-resource${path(one)}`))
  assert.equal((await rpc('/mcp/nothing-abcdef', t, 'tools/list')).status, 404)
  const page = await rpc(path(one), t, 'tools/list', undefined, { origin: 'https://evil.example' })
  assert.equal(page.status, 403)
  const stored = JSON.stringify(ok(await call('GET', S))) + JSON.stringify(app.admin.db.prepare('SELECT * FROM mcp_server_tokens').all())
  assert.ok(!stored.includes(t), 'the secret is nowhere')
})

test('a token ends: deleted, expired, another address, the server off, deleted, the module off', async () => {
  const s = ok(await make({ types: { post: {} } })).server
  const a = ok(await newToken(s.id)), b = ok(await newToken(s.id, { allowedIps: ['203.0.113.7'] })), c = ok(await newToken(s.id, { expiresInDays: 1 }))
  assert.equal((await rpc(path(s), b.secret, 'tools/list')).status, 403)
  app.admin.db.prepare('UPDATE mcp_server_tokens SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', c.token.id)
  assert.equal(await works(s, c.secret), false)
  ok(await call('PATCH', `${S}/${s.id}`, { body: { enabled: false } }))
  assert.equal((await rpc(path(s), a.secret, 'tools/list')).status, 404)
  ok(await call('PATCH', `${S}/${s.id}`, { body: { enabled: true } })); assert.ok(await works(s, a.secret))
  setInstanceModules(app, { mcp_servers: false })
  assert.equal((await rpc(path(s), a.secret, 'tools/list')).status, 404); assert.equal((await call('GET', S)).status, 404)
  setInstanceModules(app, { mcp_servers: true }); assert.ok(await works(s, a.secret))
  ok(await call('DELETE', `${S}/${s.id}/tokens/${a.token.id}`)); assert.equal(await works(s, a.secret), false)
  ok(await call('DELETE', `${S}/${s.id}`)); assert.equal((await rpc(path(s), b.secret, 'tools/list')).status, 404)
})

test('the server narrows with its owner, stops when they leave, and works again when somebody takes it over', async () => {
  const m = await h.member('leaver@mcp.test', 'admin')
  const s = ok(await make({ access: 'publish', types: { post: { write: true }, memo: { private: true } } }, m)).server
  const t = ok(await newToken(s.id, { access: 'server' }, m, MPW)).secret as string
  assert.equal((await run(s, t, 'query', { query: 'count(*)' })).result, 2)
  const readsPosts = await role(['content:read', 'mcp:manage'], { types: { read: ['post'], write: [] } })
  ok(await call('PATCH', `/v1/projects/${pid}/members/${m.user.id}`, { body: { role: readsPosts, currentPassword: PW } }))
  assert.equal((await run(s, t, 'query', { query: 'count(*)' })).result, 1, 'the memo is gone with its owner\'s access')
  assert.equal((await rpc(path(s), t, 'tools/call', { name: 'edit_document', arguments: { id: 'a', set: { title: 'x' } } })).json.error?.data?.code, 'unknown_tool', 'and so are the writes')
  ok(await call('DELETE', `/v1/projects/${pid}/members/${m.user.id}`, { body: { currentPassword: PW } }))
  assert.equal(await works(s, t), false)
  assert.equal(ok(await call('GET', `${S}/${s.id}`)).server.state, 'stopped')
  ok(await call('PATCH', `${S}/${s.id}`, { body: { takeOver: true } }))
  assert.equal((await run(s, t, 'query', { query: 'count(*)' })).result, 2); assert.equal(ok(await call('GET', `${S}/${s.id}`)).server.state, 'on')
})

/** An app that signs in as a person: the answer of the consent, and the access token when it was given. */
async function connect(resource: string, as: As = {}, password = PW, permissions = ['content:read']) {
  const redirect = 'http://localhost/callback'
  const client = ok(await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'App', redirect_uris: [redirect], token_endpoint_auth_method: 'none' } })).client_id
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource })
  const at = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  const request = new URL(at.headers.get('location')!, 'http://cms.test').searchParams.get('request')
  if (!request) return { refused: at.headers.get('location')! }
  const info = ok(await call('GET', `/v1/oauth/requests/${request}`, as))
  const yes = await call('POST', `/v1/oauth/requests/${request}/approve`, { ...as, body: { currentPassword: password, permissions } })
  if (yes.status !== 200) return { info, refused: yes.text }
  const code = new URL(yes.json.redirectTo).searchParams.get('code')!
  const tok = ok(await call('POST', '/oauth/token', { anonymous: true, headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: client, resource }).toString() }))
  return { info, access: tok.access_token as string, scope: tok.scope as string }
}

test('OAuth: a server is a resource of its own, for the people it names, inside what they may do', async () => {
  const viewer = await h.member('v2@mcp.test', 'viewer'), other = await h.member('v3@mcp.test', 'viewer')
  const s = ok(await make({ access: 'draft', types: { post: { write: true }, memo: { private: true } }, people: [viewer.user.id] })).server
  const meta = ok(await call('GET', `/.well-known/oauth-protected-resource${path(s)}`, { anonymous: true }))
  assert.equal(meta.resource, s.url); assert.deepEqual(meta.scopes_supported, ['content:read', 'content:write'])
  assert.equal((await call('GET', '/.well-known/oauth-protected-resource/mcp/nope-abcdef', { anonymous: true })).status, 404)
  const mine = await connect(s.url, viewer, MPW)
  assert.equal(mine.info.server.title, 'Helper')
  assert.equal((await run(s, mine.access!, 'query', { query: 'count(*[_type == "post"])' })).result, 1)
  assert.equal((await rpc(path(s), mine.access, 'tools/call', { name: 'edit_document', arguments: { id: 'a', set: { title: 'x' } } })).json.error?.data?.code, 'unknown_tool', 'a viewer writes nothing')
  assert.deepEqual(mine.info.server.typeTitles, { post: null, memo: null })
  const stranger = await connect(s.url, other, MPW)
  assert.ok(stranger.refused, 'not on the list')
  assert.deepEqual([stranger.info.server.allowed, stranger.info.server.types, stranger.info.server.summary], [false, [], ''], 'and told nothing about the content')
  // The token of a server is refused at the project's MCP server and the API, and the other way round.
  assert.equal((await rpc('/mcp', mine.access, 'tools/list')).status, 401)
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*`, { token: mine.access })).status, 401)
  // Off the list, or out of the project: it ends at once.
  ok(await call('PATCH', `${S}/${s.id}`, { body: { definition: { people: [] } } }))
  assert.equal(await works(s, mine.access!), false)
  ok(await call('PATCH', `${S}/${s.id}`, { body: { definition: { people: 'members' } } })); assert.ok(await works(s, mine.access!))
  const conn = ok(await call('GET', `${S}/${s.id}`)).server.connections
  assert.equal(conn.length, 1)
  ok(await call('DELETE', `${S}/${s.id}/connections/${conn[0].id}`)); assert.equal(await works(s, mine.access!), false)
  const again = await connect(s.url, viewer, MPW)
  ok(await call('DELETE', `${S}/${s.id}`)); assert.equal((await rpc(path(s), again.access, 'tools/list')).status, 404)
  assert.match((await connect(s.url, viewer, MPW)).refused!, /invalid_target/)
})

test('writes wait for a person when the server says so, and run later with the limits of that moment', async () => {
  const s = ok(await make({ access: 'publish', approval: 'publish', types: { post: { write: true, filter: 'status == "open"' } } })).server
  const t = ok(await newToken(s.id, { access: 'server' })).secret as string
  assert.equal((await run(s, t, 'edit_document', { id: 'a', set: { title: 'Two' } })).error, undefined)
  const held = await run(s, t, 'publish', { ids: ['a'] })
  assert.equal(held.status, 'approval_required', JSON.stringify(held))
  const decide = (id: string) => call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${id}`], decision: 'approve' } })
  const r = await decide(held.approval.id)
  assert.ok(r.status < 300, r.text)
  assert.equal((app.store.load(app.admin.dataset(pid, 'production')!).get('a') as { title?: string }).title, 'Two')
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ patch: { id: 'a', set: { title: 'Three' } } }] } }))
  await run(s, t, 'edit_document', { id: 'a', set: { title: 'Four' } })
  const later = await run(s, t, 'publish', { ids: ['a'] })
  ok(await call('PATCH', `${S}/${s.id}`, { body: { definition: { types: { post: { write: true, filter: 'status == "closed"' } } } } }))
  await decide(later.approval.id)
  assert.equal((app.store.load(app.admin.dataset(pid, 'production')!).get('a') as { title?: string }).title, 'Three', 'the server no longer shows the document')
})

test('a token whose maker left works again when the server is taken over, by its owner too; one of somebody who stayed stays theirs', async () => {
  const s = ok(await make({ types: { post: {} } })).server
  const gone = await h.member('gone@mcp.test', 'admin'), stays = await h.member('stays@mcp.test', 'admin')
  const t = ok(await newToken(s.id, {}, gone, MPW)).secret as string; ok(await newToken(s.id, { label: 'Theirs' }, stays, MPW))
  ok(await call('DELETE', `/v1/projects/${pid}/members/${gone.user.id}`, { body: { currentPassword: PW } }))
  assert.equal(await works(s, t), false)
  const next = ok(await call('PATCH', `${S}/${s.id}`, { body: { takeOver: true } })).server
  assert.ok(await works(s, t))
  assert.equal(next.tokens.find((x: { label: string }) => x.label === 'Theirs').createdBy.id, stays.user.id)
})

test('answers name what helps at a server; a call that cannot run waits for nobody', async () => {
  const s = ok(await make({ perMinute: 1, types: { post: {} } })).server
  assert.match((await rpc(path(s), undefined, 'tools/list')).json.error.data.hint, /token of this very server/)
  const t = ok(await newToken(s.id)).secret as string
  await rpc(path(s), t, 'tools/list')
  const limited = await rpc(path(s), t, 'tools/list')
  assert.equal(limited.status, 429); assert.match(limited.text, /MCP servers/)
  const wrong = await make({ types: { post: { filter: 'owner == identity()' } } })
  assert.ok(!/write filter|identity\(\) *$/.test(wrong.json.error.message + wrong.json.error.hint), wrong.text)
  // A project token is nobody, so its call is refused now and not after a person approved it.
  const admin = await h.token(['admin'])
  const body = { title: 'x', definition: { types: { post: {} } } }
  no(await call('POST', S, { token: admin, body }), 403, 'person_required')
  const tool = await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upsert_mcp_server', arguments: body } } })
  assert.equal(tool.json.result.structuredContent.error.code, 'person_required', tool.text)
  assert.equal((app.admin.db.prepare("SELECT category FROM audit_log WHERE action = 'mcp_server.created' LIMIT 1").get() as { category: string }).category, 'access')
})

test('two people editing: the second save is refused; calls are counted; agents propose, people decide', async () => {
  const s = ok(await make({ types: { post: {} } })).server
  ok(await call('PATCH', `${S}/${s.id}`, { body: { title: 'First', revision: s.revision } }))
  no(await call('PATCH', `${S}/${s.id}`, { body: { title: 'Second', revision: s.revision } }), 409, 'mcp_server_changed')
  const t = ok(await newToken(s.id)).secret as string
  await run(s, t, 'query', { query: 'count(*)' }); await run(s, t, 'get_document', { id: 'nope' })
  assert.deepEqual(ok(await call('GET', `${S}/${s.id}`)).server.usage, { days: 7, calls: 2, errors: 1 })
  const p = ok(await call('POST', `${S}/preview`, { body: { definition: { types: { post: { filter: 'status == "nope"' } } } } }))
  assert.deepEqual(p.types, [{ type: 'post', documents: 0, of: 1, samples: [] }])
  const agent = ok(await call('POST', '/v1/auth/agent-tokens', { body: { label: 'agent', currentPassword: PW, permissions: ['admin'] } })).secret as string
  const tool = async (name: string, args: Record<string, unknown>) => (await call('POST', `/mcp?project=${pid}&toolsets=all`, { token: agent, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result.structuredContent
  assert.ok((await tool('list_mcp_servers', {})).servers.length)
  const dry = await tool('upsert_mcp_server', { title: 'Agent made', definition: { types: { post: {} } }, dryRun: true })
  assert.ok(dry.preview, JSON.stringify(dry))
  assert.equal(dry.preview.types[0].documents, 1)
  assert.equal((await tool('upsert_mcp_server', { title: 'Agent made', definition: { types: { post: {} } } })).status, 'approval_required')
  assert.equal((await tool('upsert_mcp_server', { id: s.id, enabled: false })).server.state, 'off', 'turning one off does not wait')
  assert.ok((await tool('call_api', { method: 'POST', path: `${S}/${s.id}/tokens`, body: { label: 'x' }, confirm: true })).error)
})
