// C15 security review (TES-517): denial tests for the escalations found on simplify/access, and two older gaps.
//  1. A personal agent token cannot create private documents outside its person's write scope (content:create).
//  2. A token that cannot read every private type's private content gets no query cache status (Server-Timing).
//  3. A stored type scope with a missing key never widens.
//  4. An OAuth grant never keeps a built-in role's permissions after its person is demoted.
//  5. Form intake with content:write + content:publish respects the token's type scope.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { typesFromJson, typesJson, TOKEN_TYPES, UNRESTRICTED, resolveAccess, can } from '../src/auth/permissions.ts'
import { agents } from '../src/agent/index.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const M = `/v1/projects/${h.pid}`
const P = `/p/${h.pid}/v1`
let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result?.isError as boolean, text: r.json.result?.content?.[0]?.text as string }
}
const stored = (id: string) => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).get(id)

assert.equal((await h.call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'leadA', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
  { name: 'leadB', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] } } })).status, 200)

test('a personal agent token never creates private documents outside its person\'s write scope', async () => {
  const role = await h.call('POST', `${M}/roles`, { body: { name: 'Intake', permissions: ['content:read', 'content:write', 'content:create', 'assets:write'], types: { read: null, write: ['post', 'leadA'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('intake@review.test', role.json.role.id)
  const own = await h.call('POST', `${P}/data/mutate/production`, { cookie: m.cookie, csrf: m.csrf, body: { mutations: [{ create: { _id: 'lb-self', _type: 'leadB', email: 'x' } }] } })
  assert.equal(own.status, 403, 'the person cannot create leadB')
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { cookie: m.cookie, csrf: m.csrf, body: { label: 'pat', permissions: ['content:read', 'content:write', 'content:create'], types: { write: ['leadB'] } } })
  assert.equal(pat.status, 201, pat.text)
  const r = await tool(pat.json.secret, 'mutate', { project: h.pid, mutations: [{ create: { _id: 'lb-pat', _type: 'leadB', email: 'via pat' } }] })
  assert.ok(r.error, r.text)
  assert.equal(stored('lb-pat'), undefined, 'nothing was written')
  assert.doesNotMatch(r.text, /submission_create_denied/, 'the type scope refuses it first')
  // Inside both scopes the type scope lets it through; TES-826: a submission by a non-admin still comes only through the form.
  const pat2 = await h.call('POST', '/v1/auth/agent-tokens', { cookie: m.cookie, csrf: m.csrf, body: { label: 'pat2', permissions: ['content:read', 'content:write', 'content:create'], types: { write: ['leadA'] } } })
  const inScope = await tool(pat2.json.secret, 'mutate', { project: h.pid, mutations: [{ create: { _id: 'la-pat', _type: 'leadA', email: 'via pat' } }] })
  assert.ok(inScope.error, inScope.text)
  assert.match(inScope.text, /submission_create_denied/)
})

test('no cache status for a token that cannot read every private type (Server-Timing)', async () => {
  const body = { query: 'count(*[_type == "post"])' }
  const plain = await h.call('POST', `${P}/data/query/production`, { token: await h.token(['content:read']), body })
  assert.equal(plain.status, 200)
  assert.equal(plain.headers.get('server-timing'), null, 'a default read token learns nothing about private writes')
  const one = await h.call('POST', `${P}/data/query/production`, { token: await h.token(['content:read'], { types: { read: ['*', 'leadA'] } }), body })
  assert.equal(one.headers.get('server-timing'), null, 'one private type granted is not every private type')
  const all = await h.call('POST', `${P}/data/query/production`, { token: await h.token(['content:read', 'content:private-fields'], { types: { read: null } }), body }) // TES-865: every type includes form submissions
  assert.match(all.headers.get('server-timing') ?? '', /desc="(MISS|HIT|BYPASS)"/)
})

test('a stored type scope with a missing or broken key never widens', () => {
  assert.deepEqual(typesFromJson('{}', TOKEN_TYPES), TOKEN_TYPES)
  assert.deepEqual(typesFromJson('{"write":["post"]}', TOKEN_TYPES), { read: ['*'], write: ['post'] })
  assert.deepEqual(typesFromJson('{"read":"lead","write":null}', TOKEN_TYPES), { read: ['*'], write: null })
  assert.deepEqual(typesFromJson('[]', TOKEN_TYPES), TOKEN_TYPES)
  assert.deepEqual(typesFromJson('not json', TOKEN_TYPES), TOKEN_TYPES)
  assert.deepEqual(typesFromJson('{"read":null,"write":null}', TOKEN_TYPES), UNRESTRICTED, 'only an explicit null reads everything')
  assert.deepEqual(typesFromJson('{}', UNRESTRICTED), UNRESTRICTED, 'roles default to every type')
  assert.equal(typesJson({ read: ['*'], write: ['post'] }), '{"read":["*"],"write":["post"]}')
  // A token row written without a scope gets the column default: no private content.
  const { token } = h.app.admin.createToken({ projectId: h.pid, label: 'no scope', permissions: ['content:read'] })
  assert.deepEqual(token.types, TOKEN_TYPES)
})

test('an OAuth grant never keeps a role\'s permissions after its person is demoted', async () => {
  const m = await h.member('oauth@review.test', 'editor')
  const user = h.app.admin.userByEmail('oauth@review.test')!
  // The consent screen approved editor's permissions: the token is stored with role "editor".
  const { token } = h.app.admin.createToken({ projectId: h.pid, label: 'App (OAuth)', permissions: ['content:read', 'content:write', 'content:publish', 'assets:write', 'automations:read', 'automations:run', 'discussions:read', 'discussions:write', 'preview:share', 'content:private-fields'], createdBy: user.id })
  assert.equal(token.role, 'editor')
  const oauth = agents(h.app).oauth
  const before = oauth.effectiveToken(token, user.id)!
  assert.ok(can(resolveAccess({ kind: 'token', token: before }, h.pid, () => undefined), 'content:publish', 'production'), 'an editor\'s grant publishes')
  h.app.identity.store.setMember(h.pid, user.id, 'viewer', null)
  const after = oauth.effectiveToken(token, user.id)!
  const a = resolveAccess({ kind: 'token', token: after }, h.pid, () => undefined)
  assert.ok(!can(a, 'content:publish', 'production') && !can(a, 'content:write', 'production'), 'demoted to viewer: the grant reads only')
  assert.ok(can(a, 'content:read', 'production'))
  void m
})

test('form intake with content:write + content:publish respects the token\'s write scope', async () => {
  const postsOnly = await h.token(['content:read', 'content:write', 'content:publish'], { types: { write: ['post'] } })
  const denied = await h.call('POST', `${P}/forms/production/leadA`, { token: postsOnly, body: { email: 'a@b.test' } })
  assert.equal(denied.status, 403, denied.text)
  const writer = await h.token(['content:read', 'content:write', 'content:publish'], { types: { write: ['leadA'] } })
  const ok = await h.call('POST', `${P}/forms/production/leadA`, { token: writer, body: { email: 'a@b.test' } })
  assert.ok(ok.status === 200 || ok.status === 201, ok.text)
})
