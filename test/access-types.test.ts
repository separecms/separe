// C15 (TES-517): one type scope `types: { read, write }` and one read rule (ContentService.canRead / canReadType).
//  - A private type, and a private document of a type with per-document visibility, that `read` does not name stays
//    invisible on every path: get, query, lists, activity, Trash, live, export and MCP.
//  - `write` outside `read` is normalized on save (never refused).
//  - Every reader asks canRead / canReadType; the old helpers and field names are gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { readTarToMap } from '../src/dataops/tar.ts'
import { live, eventFor } from '../src/live/index.ts'
import { normalizeTypes, resolveAccess, scopeWithin } from '../src/auth/permissions.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const M = `/v1/projects/${h.pid}`
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}

assert.equal((await h.call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'text', type: 'string' }] },
  { name: 'wiki', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] },
] } } })).status, 200)
const hub = live(h.app)
const ds = () => h.app.dataset(h.app.project(h.pid), 'production')
const head = hub.head(ds().id)
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'home', _type: 'page', title: 'Home page' } },
  { create: { _id: 'memo1', _type: 'memo', text: 'SECRET MEMO' } },
  { create: { _id: 'memo2', _type: 'memo', text: 'SECRET TRASHED' } },
  { create: { _id: 'wiki-open', _type: 'wiki', title: 'Open wiki' } },
  { create: { _id: 'wiki-closed', _type: 'wiki', title: 'CLOSED WIKI', _visibility: 'private' } },
] } })).status, 200)
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ delete: { id: 'memo2' } }] } })).status, 200)
await new Promise((r) => setImmediate(r))

// The default token scope: every type, no private content (read: ["*"]).
const reader = await h.token(['content:read', 'activity:read'])
// Grants: memo named; everything (read: null).
const granted = await h.token(['content:read', 'activity:read'], { types: { read: ['*', 'memo', 'wiki'] } })
const everything = await h.token(['content:read', 'activity:read'], { types: { read: null } })
const SECRET = /SECRET|CLOSED WIKI|memo1|memo2|wiki-closed/

test('a private type and a private document not named in read are invisible on every path', async () => {
  for (const [who, token] of [['default scope', reader]] as const) {
    // get
    assert.deepEqual((await h.call('GET', `${P}/data/doc/production/memo1,wiki-closed`, { token })).json.documents, [], who)
    assert.equal((await h.call('GET', `${P}/data/info/production/memo1`, { token })).status, 404, who)
    assert.equal((await h.call('GET', `${P}/data/info/production/wiki-closed`, { token })).status, 404, who)
    // query, on every perspective
    for (const perspective of ['published', 'drafts', 'raw']) {
      const q = await h.call('POST', `${P}/data/query/production`, { token, body: { query: '*[_type in ["memo", "wiki", "page"]]{_id, title, text}', perspective } })
      assert.equal(q.status, 200, q.text)
      assert.doesNotMatch(JSON.stringify(q.json.result), SECRET, `${who} ${perspective}`)
      assert.match(JSON.stringify(q.json.result), /wiki-open/, 'the public documents of the type stay readable')
    }
    // lists (saved views of the document list)
    assert.ok((await h.call('GET', `/v1/views/documents?scope=project:${h.pid}&dataset=production&type=memo`, { token })).status >= 400, `${who}: memo list`)
    // activity
    const act = await h.call('GET', `${M}/activity?category=content`, { token })
    assert.equal(act.status, 200, act.text)
    assert.doesNotMatch(JSON.stringify(act.json), SECRET, `${who}: activity`)
    // Trash
    const trash = await h.call('GET', `${P}/trash/production`, { token })
    assert.ok(trash.status === 200 || trash.status === 403, trash.text)
    assert.doesNotMatch(trash.text, SECRET, `${who}: trash`)
    // export
    const res = await h.http.request(`http://cms.test${M}/export?dataset=production`, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(res.status, 200)
    const files = await readTarToMap((async function* () { yield new Uint8Array(await res.arrayBuffer()) })())
    assert.doesNotMatch(files.get('data.ndjson')!.toString(), SECRET, `${who}: export`)
    // MCP
    assert.doesNotMatch((await tool(token, 'query', { query: '*[_type in ["memo", "wiki"]]', perspective: 'raw' })).text, SECRET, `${who}: mcp query`)
    assert.ok((await tool(token, 'get_document', { id: 'memo1' })).error, `${who}: mcp get memo`)
    assert.ok((await tool(token, 'get_document', { id: 'wiki-closed' })).error, `${who}: mcp get private wiki`)
    const ctx = await tool(token, 'get_project_context', { setup: false })
    assert.deepEqual(JSON.parse(ctx.text).privateContent, { readable: [], notGranted: ['memo', 'wiki'] })
  }
  // live: the change events of the mutation name no private document for the default scope, all of them with the grant.
  const r = hub.since(ds().id, head) as { kind: string; records: any[] }
  assert.equal(r.kind, 'replay')
  const tokenAccess = (secret: string) => {
    const t = h.app.admin.tokenBySecret(secret)!
    return { project: h.app.project(h.pid), ds: ds(), access: resolveAccess({ kind: 'token', token: t }, h.pid, () => undefined) }
  }
  const ids = (secret: string) => r.records.flatMap((rec) => eventFor(h.app, { ctx: tokenAccess(secret), perspective: 'raw' }, rec)?.documentIds ?? [])
  assert.ok(!ids(reader).some((id) => /memo|wiki-closed/.test(id)), JSON.stringify(ids(reader)))
  assert.ok(ids(reader).includes('wiki-open'))
  assert.ok(ids(granted).includes('memo1') && ids(granted).includes('wiki-closed'))
})

test('naming the type in read grants its private content; read: null grants everything', async () => {
  for (const token of [granted, everything]) {
    const q = await h.call('POST', `${P}/data/query/production`, { token, body: { query: 'count(*[_type in ["memo", "wiki"]])', perspective: 'raw' } })
    assert.equal(q.json.result, 3)
    assert.equal((await h.call('GET', `${P}/data/info/production/wiki-closed`, { token })).status, 200)
  }
  // A read list without "*": only the named types, all of their documents.
  const pagesOnly = await h.token(['content:read'], { types: { read: ['page', 'wiki'] } })
  const q = await h.call('POST', `${P}/data/query/production`, { token: pagesOnly, body: { query: '*[]._id', perspective: 'raw' } })
  assert.deepEqual([...q.json.result].sort(), ['home', 'wiki-closed', 'wiki-open'])
})

test('write outside read is normalized on save, never refused', async () => {
  // Pure rule.
  assert.deepEqual(normalizeTypes({ read: ['page'], write: ['wiki'] }), { read: ['page', 'wiki'], write: ['wiki'] })
  assert.deepEqual(normalizeTypes({ read: ['page'], write: null }), { read: ['page'], write: ['page'] })
  assert.deepEqual(normalizeTypes({ read: ['*'], write: ['memo'] }), { read: ['*'], write: ['memo'] }, '"*" covers every type for writes')
  assert.deepEqual(normalizeTypes({ read: null, write: ['page'] }), { read: null, write: ['page'] })
  // Roles.
  const role = await h.call('POST', `${M}/roles`, { body: { name: 'Pages and wiki', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['wiki'] } } })
  assert.equal(role.status, 201, role.text)
  assert.deepEqual(role.json.role.types, { read: ['page', 'wiki'], write: ['wiki'] })
  const patched = await h.call('PATCH', `${M}/roles/${role.json.role.id}`, { body: { types: { write: ['memo'] } } })
  assert.equal(patched.status, 200, patched.text)
  assert.deepEqual(patched.json.role.types, { read: ['page', 'wiki', 'memo'], write: ['memo'] })
  // Tokens (create and PATCH).
  const t = await h.call('POST', `${M}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'n', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['wiki'] } } })
  assert.equal(t.status, 201, t.text)
  assert.deepEqual(t.json.token.types, { read: ['page', 'wiki'], write: ['wiki'] })
  const p = await h.call('PATCH', `${M}/tokens/${t.json.token.id}`, { body: { types: { write: ['page', 'memo'] } } })
  assert.equal(p.status, 200, p.text)
  assert.deepEqual(p.json.token.types, { read: ['page', 'wiki', 'memo'], write: ['page', 'memo'] })
  // "*" is a read entry only.
  assert.equal((await h.call('POST', `${M}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', permissions: ['content:read'], types: { write: ['*'] } } })).status, 400)
})

test('no escalation: a scope is granted only within the granter\'s, private content included', () => {
  const s = (read: string[] | null, write: string[] | null = null) => ({ types: { read, write }, writeScopes: [] })
  const names = ['page', 'memo', 'wiki']
  assert.ok(scopeWithin(s(['*']), s(null), names))
  assert.ok(!scopeWithin(s(['*', 'memo']), s(['*']), names), 'private content the granter cannot read')
  assert.ok(!scopeWithin(s(null), s(['*', 'memo', 'wiki']), names), 'types added later')
  const priv = ['memo', 'wiki']
  assert.ok(scopeWithin(s(['page']), s(['*']), names, priv), 'page holds no private documents')
  assert.ok(!scopeWithin(s(['page']), s(['*']), names), 'without the schema every named type counts as a grant')
  assert.ok(!scopeWithin(s(['wiki']), s(['*']), names, priv), 'naming a type with per-document visibility reads its private documents')
  assert.ok(!scopeWithin(s(['*'], null), s(['*'], ['page']), names), 'writes')
  // An agent credential acting for a type-limited person: both scopes apply.
  const capped = { types: { read: ['*'], write: null }, userTypes: { read: ['page', 'wiki'], write: ['page', 'wiki'] }, writeScopes: [] }
  assert.ok(scopeWithin(capped, s(['page', 'wiki']), names))
  assert.ok(!scopeWithin(capped, s(['page']), names))
})

// ---------------------------------------------------------------- one read rule
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [] })

test('the old helpers and field names are gone from the server and the client', () => {
  const old = /\b(typeReadable|privateReadable|hasPrivateLimit|hasReadScope|typeAllowed|checkPrivateGrant|setTokenPrivateTypes|typeVisible|effectiveReadTypes)\b|\b(readTypes|allowedTypes)\b|(?<!\.\.)\.privateTypes\b|privateTypes\?:|\.(readable|visibleTo)\(\s*(ctx|v\.ctx|\{)/
  const files = [...walk('src'), ...walk('sdk'), ...walk('admin/src').filter((f) => !f.includes('NewTypeWizard'))]
  const hits = files.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l] as const)).filter(([, , l]) => old.test(l))
  // Schema-context lists of private type names (schema builder, type editor, export manifests) are not access scopes.
  const allowed = hits.filter(([f]) => !/src\/(schema\/(builder|type-editor)|dataops\/archive)\.ts$/.test(f))
  assert.deepEqual(allowed.map(([f, n, l]) => `${f}:${n}: ${l.trim().slice(0, 120)}`), [])
})

test('every reader asks the one rule (ContentService.canRead / canReadType)', () => {
  const readers = [
    'src/content/views.ts', 'src/content/validation.ts', 'src/content/write.ts', 'src/content/service.ts', 'src/content/trash.ts', 'src/content/dataset-detail.ts',
    'src/live/index.ts', 'src/server/routes/activity.ts', 'src/organizations/overview.ts', 'src/releases/service.ts', 'src/views/service.ts',
    'src/server/routes/dataops.ts', 'src/mcp/tools/dataops.ts', 'src/mcp/tools/core.ts', 'src/mcp/tools/knowledge.ts', 'src/forms/submissions.ts', 'src/server/routes/email.ts',
    'src/calendar/service.ts', 'src/taxonomy/service.ts', 'src/setup/onboarding.ts', 'src/automations/redact.ts', 'src/ai/assistant/prompt.ts', 'src/tree/service.ts',
  ]
  for (const f of readers) assert.match(readFileSync(f, 'utf8'), /\bcanRead(Type)?\(|readableTypes\(/, `${f} uses canRead / canReadType`)
  // The structure resolver and ContentService.canReadType share the pure type rule.
  assert.match(readFileSync('src/structure/resolve.ts', 'utf8'), /canReadTypeIn\(/)
  assert.match(readFileSync('src/content/views.ts', 'utf8'), /canReadTypeIn\(/)
})
