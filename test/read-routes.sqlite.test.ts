// TES-1002: routes that take a body and only read (`reads: true`, src/server/route-facts.ts) are served like a GET
// wherever writes are refused: "See as" without changes, a token with an agent policy, an archived project, call_api.
// Every other write route stays refused there, and the CSRF check exempts no more than it did. The list below is the
// review: a route joins it after its handler was read. SQLite only: a call is compared with every table of the file.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { factsOf, samplePath } from '../src/server/route-facts.ts'
import { callApiEffects, parseCall } from '../src/mcp/api.ts'
import { MODULES, onlyModules, setInstanceModules } from '../src/modules.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
setInstanceModules(app, onlyModules(MODULES), { replace: true })
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 300)); return r.json }
const P = `/v1/projects/${pid}`, D = `/p/${pid}/v1`

ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
] } } }))
ok(await call('POST', `${D}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'First post' } }, { create: { _id: 'drafts.p2', _type: 'post', title: 'A draft' } }] } }))
const V = `${P}/datasets/production/views`
ok(await call('PUT', `/v1/views/documents/posts?scope=project:${pid}&dataset=production`, { body: { type: 'post', name: 'Posts', kind: 'table', columns: ['title'] } }), 201)
ok(await call('POST', `${D}/comments/production`, { body: { documentId: 'p1', body: 'Nice' } }), 201)
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const asset = (await call('POST', `${D}/assets/images/production?filename=dot.png`, { raw: png, headers: { 'content-type': 'image/png' } })).json.document._id as string
const attachment = ok(await call('POST', `${D}/comments/production/attachments?filename=note.txt&documentId=p1`, { raw: 'hello', headers: { 'content-type': 'text/plain' } }), 201)
const fileId = ((await call('GET', `${P}/files`)).json.files as { id: string }[] | undefined)?.[0]?.id

/** The reviewed list: the route, a call that answers 200, and what the answer holds. */
const READS: [route: string, path: string, body: Record<string, unknown>, holds: RegExp][] = [
  ['/p/:pid/:ver/data/query/:dataset', `${D}/data/query/production`, { query: '*[_type == "post"]{title}' }, /First post/],
  ['/p/:pid/:ver/data/graphql/:dataset', `${D}/data/graphql/production`, { query: '{ __typename }' }, /__typename/],
  ['/p/:pid/:ver/data/validate/:dataset', `${D}/data/validate/production`, { ids: ['p1'] }, /results/],
  ['/p/:pid/:ver/data/doc/:dataset', `${D}/data/doc/production`, { ids: ['p1', 'drafts.p2'] }, /First post.*A draft/],
  ['/p/:pid/:ver/data/integrity/:dataset/check', `${D}/data/integrity/production/check`, { documents: [{ _id: 'p1', _type: 'post', title: 'x', gone: 1 }] }, /gone/],
  ['/p/:pid/:ver/comments/:dataset/counts', `${D}/comments/production/counts`, { ids: ['p1'] }, /"p1":\{"open":1/],
  ['/p/:pid/:ver/search/:dataset', `${D}/search/production`, { q: 'first' }, /p1/],
  ['/p/:pid/:ver/structure/:dataset/resolve', `${D}/structure/production/resolve`, {}, /post/],
  ['/p/:pid/:ver/routes/:dataset/urls', `${D}/routes/production/urls`, { ids: ['p1'] }, /urls/],
  ['/p/:pid/:ver/assets/:dataset/zip', `${D}/assets/production/zip`, { ids: [asset] }, /dot\.png/],
  ['/v1/projects/:pid/mcp-servers/preview', `${P}/mcp-servers/preview`, { definition: { types: { post: {} } } }, /First post/],
  ['/v1/projects/:pid/files/zip', `${P}/files/zip`, { ids: [fileId] }, /note\.txt/],
  ['/v1/projects/:pid/datasets/:dataset/views/:id/rows', `${V}/posts/rows`, {}, /First post/],
  ['/v1/projects/:pid/datasets/:dataset/views/:id/export', `${V}/posts/export`, {}, /First post/],
  ['/v1/projects/:pid/automations/validate', `${P}/automations/validate`, { name: 'x', trigger: { type: 'manual' }, steps: [] }, /valid/],
  ['/v1/projects/:pid/forms/from-html', `${P}/forms/from-html`, { html: '<form><label>Email <input type="email" name="email"></label></form>' }, /email/],
  ['/v1/projects/:pid/schema/types/:name/computed-preview', `${P}/schema/types/post/computed-preview`,
    { definition: { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'loud', type: 'formula', options: { expression: 'title + "!"', returns: 'string' } }] }, field: 'loud', id: 'p1' }, /First post!/],
  ['/v1/projects/:pid/schema/typescript/queries', `${P}/schema/typescript/queries`, { queries: [{ name: 'POSTS', query: '*[_type == "post"]{title}' }] }, /POSTS/],
  ['/v1/projects/:pid/roles/check', `${P}/roles/check`, { writeScope: null }, /matches/],
  ['/v1/projects/:pid/firewall/test', `${P}/firewall/test`, { ip: '203.0.113.9' }, /outcome/],
  ['/v1/instance/firewall/test', '/v1/instance/firewall/test', { ip: '203.0.113.9' }, /outcome/],
  ['/v1/instance/backups/settings/preview', '/v1/instance/backups/settings/preview', {}, /freesBytes/],
  ['/v1/search', '/v1/search', { q: 'first' }, /p1/],
]
const routes = [...new Map(h.http.routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method)).map((r) => [`${r.method} ${r.path}`, r])).values()]
const others = routes.filter((r) => !factsOf(r)!.reads)
const at = (path: string) => samplePath(path.replace(':pid', pid).replace(':ver', 'v1').replace(':dataset', 'production').replace(':oid', app.admin.project(pid)!.organizationId!))
const codeOf = (r: Res) => r.json?.error?.code as string | undefined
const answers = async (opts: CallOpts, skip: (route: string) => boolean = () => false) => {
  for (const [route, path, body, holds] of READS) {
    if (skip(route)) continue
    const r = await call('POST', path, { ...opts, body })
    assert.equal(r.status, 200, `${route}: ${r.text.slice(0, 300)}`)
    assert.match(r.text, holds, route)
  }
}

test('the reviewed list is what the routes declare, and none of them takes a dry run', () => {
  assert.ok(attachment && fileId, 'the fixture has a file')
  assert.deepEqual(routes.filter((r) => factsOf(r)!.reads).map((r) => `${r.method} ${r.path}`).sort(), READS.map(([r]) => `POST ${r}`).sort())
  for (const r of routes.filter((x) => factsOf(x)!.reads)) {
    const f = factsOf(r)!
    assert.deepEqual([f.whilePaused, f.whileReadOnly, !!f.dryRun], [true, true, false], r.path)
  }
  // Read and left out: they mint a token, call a website or a provider, store a run or a document, or ask a name server.
  for (const path of ['/p/:pid/:ver/preview/:dataset/check', '/p/:pid/:ver/preview/:dataset/token', '/v1/projects/:pid/embed/resolve', '/v1/projects/:pid/automations/dry-run', '/p/:pid/:ver/calendar/:dataset/plan',
    '/v1/projects/:pid/email/domain-check', '/v1/projects/:pid/schema/propose']) assert.ok(others.some((r) => r.path === path), path)
})

test('they change nothing: every table but the logs is the same after the calls', async () => {
  const db = app.admin.db
  const LOGS = /^(audit_log|sessions|api_usage|org_usage.*|sqlite_.*|.*_fts.*)$/
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name).filter((t) => !LOGS.test(t))
  assert.ok(tables.length > 50)
  const state = () => new Map(tables.map((t) => [t, JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())]))
  await answers({}) // the first search builds the index
  const before = state()
  await answers({})
  const now = state()
  assert.deepEqual(tables.filter((t) => now.get(t) !== before.get(t)), [])
})

test('"See as" without changes: reads answer, every write is refused', async () => {
  const other = app.admin.createUser({ email: 'root2@sec.test', name: 'Second Root', passwordHash: quickPasswordHash('member-password-1'), status: 'active', isInstanceAdmin: true })
  app.admin.setMember(pid, other.id, 'owner')
  ok(await call('POST', '/v1/see-as', { body: { userId: other.id } }), 201)
  try {
    await answers({})
    const wrong: string[] = []
    for (const r of others) {
      if (/^\/v1\/(see-as|auth\/logout|auth\/session)$/.test(r.path)) continue // the mode's own way out
      const x = await call(r.method, at(r.path), { body: {} })
      if (x.status !== 403 || !['see_as_read_only', 'see_as_account_protected'].includes(codeOf(x)!)) wrong.push(`${r.method} ${r.path}: ${x.status} ${codeOf(x)}`)
    }
    assert.deepEqual(wrong, [])
    assert.equal(codeOf(await call('POST', `${D}/data/mutate/production`, { body: { mutations: [{ create: { _type: 'post', title: 'No' } }] } })), 'see_as_read_only')
    // A path that only looks like a read is judged by the route it reaches.
    for (const path of [`${D}/data/doc/production/x`, `${V}/posts/rows/x`, `${D}/data/query/production/x`]) assert.equal(codeOf(await call('POST', path, { body: {} })), 'see_as_read_only', path)
  } finally { ok(await call('DELETE', '/v1/see-as')) }
})

test('a token with an agent policy: reads answer over HTTP, every write asks for MCP', async () => {
  const token = await h.token(['admin'], { policy: { requireApproval: ['writes'] } })
  // Studio-only for agents, a read or not; and what belongs to the server.
  const closed = (route: string) => /roles\/check|firewall\/test|^\/v1\/instance/.test(route)
  await answers({ token }, closed)
  for (const [route, path, body] of READS) if (closed(route)) assert.equal((await call('POST', path, { token, body })).status, 403, route)
  const wrong: string[] = []
  for (const r of others) {
    if (r.path === '/mcp' || r.path === '/mcp/:address' || factsOf(r)!.ownCredential) continue
    const x = await call(r.method, at(r.path), { token, body: {} })
    if (!(x.status === 403 && ['agent_policy_requires_mcp', 'studio_only', ...(r.path.endsWith('/mcp-servers') ? ['person_required'] : []), ...(r.path.startsWith('/v1/instance') ? ['path_not_allowed'] : [])].includes(codeOf(x)!)) && !(x.status === 202 && x.json.status === 'approval_required')) wrong.push(`${r.method} ${r.path}: ${x.status} ${codeOf(x)}`)
  }
  assert.deepEqual(wrong, [])
})

test('an archived project: reads answer, every other write but the declared ones is refused', async () => {
  app.admin.setArchived(pid, true)
  try {
    await answers({}, (route) => route === '/v1/search') // the search of every project leaves archived ones out
    const wrong: string[] = []
    for (const r of others.filter((x) => /^\/(v1\/projects|p)\/:pid/.test(x.path) && !factsOf(x)!.whileReadOnly)) {
      const x = await call(r.method, at(r.path), { body: {} })
      if (x.status !== 409 || codeOf(x) !== 'project_archived') wrong.push(`${r.method} ${r.path}: ${x.status} ${codeOf(x)}`)
    }
    assert.deepEqual(wrong, [])
    // The website of an archived project: the SDK falls back to POST for a long list of ids.
    const anonymous = await call('POST', `${D}/data/doc/production`, { anonymous: true, body: { ids: ['p1', 'drafts.p2'] } })
    assert.deepEqual(ok(anonymous).documents.map((d: { _id: string }) => d._id), ['p1'], 'published documents only')
  } finally { app.admin.setArchived(pid, false) }
})

test('the CSRF check does not read the fact: only queries, GraphQL and validation go without the header', async () => {
  const without: string[] = []
  for (const [route, path, body] of READS) {
    const r = await call('POST', path, { csrf: '', body, headers: { 'x-csrf-token': '' } })
    if (codeOf(r) !== 'csrf') without.push(route)
  }
  assert.deepEqual(without, READS.map(([r]) => r).filter((r) => /\/data\/(query|graphql|validate)\//.test(r)))
})

test('call_api asks the same fact: a read needs no approval, and a check outside Separe is no HTTP read', () => {
  for (const [route, path, body] of READS) {
    if (route === '/v1/search') continue // not a route of call_api
    const p = parseCall({ method: 'POST', path, body })
    assert.equal(p.readOnly, true, route)
    assert.equal(callApiEffects({ method: 'POST', path, body }).egress, false, route)
  }
  const reach = [`${P}/email/domain-check`, `/v1/organizations/${app.admin.project(pid)!.organizationId}/email/domain-check`, ...['email/domain-check', 'ai/models', 'site-address/check', 'firewall/lists/check', 'plugins/x/test'].map((x) => `/v1/instance/${x}`)]
  const reads = others.filter((r) => { try { return parseCall({ method: r.method, path: at(r.path), query: { scope: `project:${pid}` } }).readOnly } catch { return false } }).map((r) => at(r.path)).sort()
  assert.deepEqual(reads, reach.sort(), 'nothing else is a read for call_api')
})
