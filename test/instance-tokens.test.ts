// TES-475: instance tokens (tsi_…), docs/guides/access-control/tokens.md#instance-tokens. Who creates them (instance admins
// only), what `read` reaches (every project's content in reach, drafts too, private types only with the grant; never a
// write or a settings change on any route), what `ops` reaches (health, metrics, analytics summaries, database
// statistics without rows, backup status, updates; no content), the organization narrowing, expiry, revocation, the
// IP allowlist, rate limits, MCP, the activity log and that the secret never shows up in clear.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

process.env.SEPARE_UPDATE_CHECK = '0' // no network in tests
process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // the IP allowlist test sends X-Forwarded-For (in-process requests come from loopback)

const { securityHarness } = await import('./security-helpers.ts')
const { setInstanceModules, onlyModules, MODULES } = await import('../src/modules.ts')
const { parseCidr, ipAllowed, parseInstanceTokenInput } = await import('../src/identity/instance-tokens.ts')

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
setInstanceModules(app, onlyModules(['analytics']), { replace: true })

const SCHEMA = [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
  { name: 'note', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] }, // TES-455: private documents
]
{
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: SCHEMA } } })
  assert.ok(r.status < 300, r.text)
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'p1', _type: 'post', title: 'Published post' } },
    { create: { _id: 'drafts.p2', _type: 'post', title: 'Draft only' } },
    { create: { _id: 'l1', _type: 'lead', email: 'lead@example.test' } },
    { create: { _id: 'n1', _type: 'note', title: 'Public note' } },
    { create: { _id: 'n2', _type: 'note', title: 'Private note' } },
  ] } })
  assert.equal(m.status, 200, m.text)
  const v = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'n2', visibility: 'private' }] } })
  assert.ok(v.status < 300, v.text)
}

const create = async (body: Record<string, unknown>, opts: Parameters<typeof call>[2] = {}) => call('POST', '/v1/instance/tokens', { ...opts, body: { currentPassword: 'owner-password-1', ...body } }) // TES-596: the owner confirms with the password
const q = (token: string | undefined, query: string, extra = '', project = pid) =>
  call('GET', `/p/${project}/v1/data/query/production?query=${encodeURIComponent(query)}${extra}`, token ? { token } : { anonymous: true })
const secrets: string[] = []
async function token(body: Record<string, unknown>): Promise<{ id: string; secret: string; token: any }> {
  const r = await create({ expiresInDays: 30, ...body })
  assert.equal(r.status, 201, r.text)
  assert.match(r.json.secret, /^tsi_[A-Za-z0-9_-]{40,}$/)
  secrets.push(r.json.secret)
  return { id: r.json.token.id, secret: r.json.secret, token: r.json.token }
}
let rpcId = 0
const rpc = async (tok: string, method: string, params?: unknown, toolsets = 'all') => (await call('POST', `/mcp?toolsets=${toolsets}`, { token: tok, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
const toolNames = async (tok: string, toolsets = 'all') => ((await rpc(tok, 'tools/list', {}, toolsets)).result?.tools ?? []).map((t: { name: string }) => t.name) as string[]
const callTool = async (tok: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(tok, 'tools/call', { name, arguments: args })
  const text = r.result?.content?.[0]?.text
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !!r.result && !r.result.isError && !r.error, data, raw: r }
}

let read: { id: string; secret: string; token: any }
let ops: { id: string; secret: string; token: any }

test('validation: scope and expiry are required, the expiry is at most a year, IPs and types are checked', async () => {
  assert.equal((await create({ scope: 'read' })).json.error.code, 'expiry_required')
  assert.equal((await create({ expiresInDays: 30 })).json.error.code, 'unknown_scope')
  assert.equal((await create({ scope: 'admin', expiresInDays: 30 })).json.error.code, 'unknown_scope') // not built yet
  assert.equal((await create({ scope: 'read', expiresInDays: 366 })).status, 400)
  assert.equal((await create({ scope: 'read', expiresInDays: 0 })).status, 400)
  assert.equal((await create({ scope: 'read', expiresInDays: 30, allowedIps: ['10.0.0.0/33'] })).status, 400)
  assert.equal((await create({ scope: 'read', expiresInDays: 30, allowedIps: ['example.com'] })).status, 400)
  assert.equal((await create({ scope: 'ops', expiresInDays: 30, types: { read: ['*', 'lead'] } })).status, 400) // ops reads no content
  assert.equal((await create({ scope: 'read', expiresInDays: 30, organizations: ['org_nope'] })).json.error.code, 'organization_not_found')
  assert.equal((await create({ scope: 'read', expiresInDays: 30, nope: 1 })).status, 400)
  assert.deepEqual(parseCidr('10.0.0.0/8'), ['10.0.0.0', 8, 'ipv4'])
  assert.deepEqual(parseCidr('2001:db8::/32'), ['2001:db8::', 32, 'ipv6'])
  assert.equal(parseCidr('300.1.1.1'), null)
  assert.ok(ipAllowed({ allowedIps: ['10.0.0.0/8'] }, '::ffff:10.2.3.4'))
  assert.ok(!ipAllowed({ allowedIps: ['10.0.0.0/8'] }, '11.0.0.1'))
  assert.ok(ipAllowed({ allowedIps: null }, 'anything'))
  const input = parseInstanceTokenInput({ scope: 'read', expiresInDays: 365 }, () => true, Date.parse('2026-01-01T00:00:00Z'))
  assert.equal(input.expiresAt, '2027-01-01T00:00:00.000Z')
})

test('only an instance admin creates, lists and revokes instance tokens', async () => {
  read = await token({ scope: 'read', label: 'Search indexer', description: 'Indexes every site' })
  ops = await token({ scope: 'ops', label: 'Monitoring' })
  assert.equal(read.token.status, 'active')
  assert.equal(read.token.createdByEmail, 'owner@sec.test')
  // Anonymous callers, project admins and project tokens get nothing.
  assert.equal((await call('GET', '/v1/instance/tokens', { anonymous: true })).status, 401)
  assert.equal((await create({ scope: 'read', expiresInDays: 30 }, { anonymous: true })).status, 401)
  const padmin = await h.member('padmin@sec.test', 'admin')
  assert.equal((await create({ scope: 'read', expiresInDays: 30 }, { cookie: padmin.cookie, csrf: padmin.csrf })).status, 403)
  assert.equal((await call('GET', '/v1/instance/tokens', { cookie: padmin.cookie, csrf: padmin.csrf })).status, 403)
  assert.equal((await call('DELETE', `/v1/instance/tokens/${read.id}`, { cookie: padmin.cookie, csrf: padmin.csrf })).status, 403)
  const adminToken = await h.token(['admin'])
  assert.ok([401, 403].includes((await create({ scope: 'read', expiresInDays: 30 }, { token: adminToken })).status))
  // Instance tokens cannot mint instance tokens either.
  assert.equal((await create({ scope: 'read', expiresInDays: 30 }, { token: read.secret })).status, 403)
  assert.equal((await create({ scope: 'read', expiresInDays: 30 }, { token: ops.secret })).status, 403)
  // TES-596: a person confirms it is them ("Confirm it's you"): without the password, or with a wrong one, nothing is created.
  const before = (await call('GET', '/v1/instance/tokens')).json.tokens.length
  const bare = await call('POST', '/v1/instance/tokens', { body: { scope: 'read', expiresInDays: 30, label: 'Stolen session' } })
  assert.equal(bare.status, 403, bare.text)
  assert.equal(bare.json.error.code, 'reauth_required')
  assert.ok(bare.json.error.hint)
  assert.equal((await create({ scope: 'read', expiresInDays: 30, currentPassword: 'not-the-password' })).json.error.code, 'invalid_credentials')
  // Input errors come first (no password spent on a request that fails anyway).
  assert.equal((await call('POST', '/v1/instance/tokens', { body: { scope: 'read' } })).json.error.code, 'expiry_required')
  assert.equal((await call('GET', '/v1/instance/tokens')).json.tokens.length, before)
  // The list never holds a secret or a hash.
  const list = await call('GET', '/v1/instance/tokens')
  assert.equal(list.status, 200)
  assert.ok(list.json.tokens.some((t: any) => t.id === read.id && t.scope === 'read' && t.description === 'Indexes every site'))
  assert.ok(!list.text.includes(read.secret) && !list.text.includes(ops.secret) && !/token_?hash/i.test(list.text))
  assert.equal(list.json.maxDays, 365)
  assert.equal((await call('GET', `/v1/instance/tokens/${read.id}`)).json.token.prefix, read.secret.slice(0, 12))
})

test('read: every project\'s content, drafts and private datasets, never private types without the grant', async () => {
  const pub = await q(read.secret, '*[_type == "post"]{_id, title}', '&perspective=drafts')
  assert.equal(pub.status, 200, pub.text)
  assert.deepEqual(pub.json.result.map((d: any) => d.title).sort(), ['Draft only', 'Published post'])
  assert.equal((await q(read.secret, 'count(*[_type == "lead"])')).json.result, 0) // private type: not granted
  assert.ok(!(await call('GET', `/p/${pid}/v1/data/doc/production/l1`, { token: read.secret })).text.includes('lead@example.test'))
  // Private documents of a public type (per-document visibility): only with the grant of their type.
  assert.deepEqual((await q(read.secret, '*[_type == "note"].title', '&perspective=drafts')).json.result, ['Public note'])
  const granted = await token({ scope: 'read', types: { read: ['*', 'lead', 'note'] } })
  assert.equal((await q(granted.secret, 'count(*[_type == "lead"])')).json.result, 1)
  assert.deepEqual((await q(granted.secret, '*[_type == "note"].title', '&perspective=drafts')).json.result.sort(), ['Private note', 'Public note'])
  // A private dataset is readable (like a project read token).
  assert.equal((await call('PATCH', `/v1/projects/${pid}/datasets/production`, { body: { visibility: 'private' } })).status, 200)
  assert.equal((await q(undefined, 'count(*[_type == "post"])')).status >= 400, true)
  assert.equal((await q(read.secret, 'count(*[_type == "post"])')).json.result, 1)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/datasets/production`, { body: { visibility: 'public' } })).status, 200)
  // The projects list and /v1/auth/me describe the token.
  const projects = await call('GET', '/v1/projects', { token: read.secret })
  assert.deepEqual(projects.json.projects.map((p: any) => p.id), [pid])
  const me = await call('GET', '/v1/auth/me', { token: read.secret })
  assert.equal(me.json.instanceToken.scope, 'read')
  assert.ok(!me.text.includes(read.secret))
})

/**
 * Every registered route that changes something, with its parameters filled in, called with an instance token: none
 * may succeed (and none may fail with a 500).
 */
async function sweepWrites(secret: string) {
  // Every registered route that changes something, with its parameters filled in.
  const routes = (h.http as unknown as { routes: { method: string; path: string }[] }).routes
    .filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method))
  const fill = (path: string) => path.replace(':pid', pid).replace(':projectId', pid).replace(':ver', 'v1').replace(':dataset', 'production')
    .replace(':oid', 'org_default').replace(/:[A-Za-z]+(\{[^}]*\})?/g, 'x1').replace(/\*/g, 'x1')
  // Public endpoints answer anonymous callers too (sign-in, OAuth, form intake, incoming hooks, beacons, …): what a read
  // token gets there is what anyone gets. They are listed so a new public route is a conscious choice.
  const PUBLIC = [/^\/v1\/auth\//, /^\/oauth\//, /^\/mcp$/, /\/forms\//, /\/hooks\//, /\/(beacon|collect|track|vitals)/, /\/data\/(query|validate)\//, /\/data\/doc\/production$/, /^\/v1\/setup/, /\/i18n\/.*missing/, /\/dictionary\/.*register/,
    // Read-only POSTs (long inputs in a body): the desk structure, typegen of queries, an items export, document URLs, the preview check.
    /\/structure\/production\/resolve$/, /\/schema\/typescript\/queries$/, /\/items\/export\/production$/, /\/routes\/production\/urls$/, /\/preview\/production\/check$/,
    /\/tasks\/decide$/] // answers per task, each decision checks its permission (below)
  // Every module on, so a route of a module that is off (404 module_disabled) does not hide a missing check. A route
  // that refuses the empty body (400) is called again with a body it accepts, so validation does not hide one either.
  setInstanceModules(app, onlyModules([...MODULES]), { replace: true })
  const BODY = { name: 'x', label: 'x', title: 'x', email: 'x@example.test', role: 'viewer', enabled: true, organizationId: 'org_default', decision: 'approve',
    mutations: [{ create: { _type: 'post', title: 'From a read token' } }], actions: [{ actionType: 'sanity.action.document.publish', draftId: 'drafts.p2', publishedId: 'p2' }],
    ids: ['p1'], url: 'https://example.com/a.png', queries: [{ query: '*' }], schema: { types: SCHEMA }, settings: {}, dismissed: true, lang: 'en' }
  const ok: string[] = []
  const stats: Record<number, number> = {}
  let refused = 0
  for (const r of routes) {
    const path = fill(r.path)
    if (PUBLIC.some((re) => re.test(path))) continue
    let res = await call(r.method, path, { token: secret, body: {} })
    if (res.status === 400) res = await call(r.method, path, { token: secret, body: BODY })
    stats[res.status] = (stats[res.status] ?? 0) + 1
    // TES-902: a credential that reaches no project (ops) is outside it: its refusals there are the 404 of an unknown project.
    if (res.status === 403 || (res.status === 404 && /^Project .+ not found$/.test(String(res.json?.error?.message)))) refused++
    if (process.env.DEBUG_ROUTES && (res.status === 400 || res.status === 404)) console.log('R', res.status, r.method, path, res.text.slice(0, 100))
    if (res.status < 400 || res.status >= 500) ok.push(`${r.method} ${r.path} → ${res.status} ${res.text.slice(0, 120)}`)
  }
  setInstanceModules(app, onlyModules(['analytics']), { replace: true })
  const bulk = await call('POST', `/v1/projects/${pid}/tasks/decide`, { token: secret, body: { ids: ['review:production:p1'], decision: 'approve' } })
  assert.ok(bulk.status >= 400 || bulk.json.results.every((x: any) => !x.ok), bulk.text)
  if (process.env.DEBUG_ROUTES) console.log(routes.length, JSON.stringify(stats))
  assert.deepEqual(ok, [], `routes that did not refuse an instance token: ${JSON.stringify(stats)}`)
  assert.ok(routes.length > 200 && refused > 150, `the sweep reached the routes: ${JSON.stringify(stats)}`)
}

test('read: every write and settings route is refused, on projects and on the instance', async () => {
  await sweepWrites(read.secret)
  // Content is unchanged.
  assert.equal((await q(read.secret, 'count(*[_type == "post"])', '&perspective=drafts')).json.result, 2)
  // Settings and secrets that a project read token does not see.
  for (const path of [`/v1/projects/${pid}/tokens`, `/v1/projects/${pid}/members`, `/v1/projects/${pid}/webhooks`, `/v1/projects/${pid}/activity`, `/v1/projects/${pid}/analytics/overview`,
    '/v1/instance/users', '/v1/instance/email', '/v1/instance/ai', '/v1/instance/sessions', '/v1/instance/doctor', '/v1/instance/metrics', '/v1/instance/database', '/v1/instance/backups', '/v1/instance/tokens', '/v1/instance/activity']) {
    const r = await call('GET', path, { token: read.secret })
    assert.ok(r.status === 401 || r.status === 403 || r.status === 404, `${path} → ${r.status}`)
  }
})

test('ops: instance operations, never content', async () => {
  await sweepWrites(ops.secret)
  for (const path of ['/v1/instance/doctor?offline=1', '/v1/instance/metrics', '/v1/instance/database', '/v1/instance/updates', '/v1/instance/modules',
    '/v1/instance/backups', '/v1/instance/backups/archives', '/v1/instance/backups/restore', '/v1/instance/backups/overview', '/v1/instance/backups/history', '/v1/instance/backups/usage',
    '/v1/instance/analytics/overview', '/v1/instance/analytics/routes']) {
    const r = await call('GET', path, { token: ops.secret })
    assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 200)}`)
  }
  // Database statistics: sizes by table, never rows (TES-642: no row preview for anyone).
  const stats = await call('GET', '/v1/instance/database', { token: ops.secret })
  assert.ok(stats.json.tables.some((t: any) => t.name === 'documents'))
  assert.ok(!stats.text.includes('Published post'))
  // No content, drafts or project data.
  assert.ok((await q(ops.secret, '*[_type == "post"]', '&perspective=drafts')).status >= 401)
  const pub = await q(ops.secret, '*[_type == "lead"]')
  assert.deepEqual(pub.json.result, [])
  // Published content of a public dataset is public for anyone; drafts and private types are not.
  assert.ok(!(await call('GET', `/p/${pid}/v1/data/doc/production/drafts.p2`, { token: ops.secret })).text.includes('Draft only'))
  assert.ok(!(await call('GET', `/p/${pid}/v1/data/doc/production/l1`, { token: ops.secret })).text.includes('lead@example.test'))
  for (const path of [`/v1/projects/${pid}`, `/v1/projects/${pid}/documents`, '/v1/instance/analytics/requests', '/v1/instance/analytics/export', '/v1/instance/analytics/requests/1', '/v1/instance/users', '/v1/instance/email']) {
    const r = await call('GET', path, { token: ops.secret })
    assert.ok(r.status >= 400 && r.status < 500, `${path} → ${r.status}`)
  }
  assert.deepEqual((await call('GET', '/v1/projects', { token: ops.secret })).json.projects, [])
  // Operations writes stay with the instance admin.
  for (const [method, path] of [['POST', '/v1/instance/backups/run'], ['PATCH', '/v1/instance/backups/settings'], ['PATCH', '/v1/instance/modules'], ['GET', '/v1/instance/backups/archives/x1/file'], ['POST', '/v1/instance/backups/archives/x1/download']]) {
    const r = await call(method, path, { token: ops.secret, ...(method === 'GET' ? {} : { body: {} }) })
    assert.equal(r.status, 403, `${method} ${path} → ${r.status}`)
  }
})

test('TES-528: an ops token sees no personal data in analytics summaries or the backup history', async () => {
  const { analytics } = await import('../src/analytics/index.ts')
  // Traffic by a person: queries from the owner's session and MCP calls by the owner's personal agent token.
  for (let i = 0; i < 3; i++) assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "post"]{title}')}`)).status, 200)
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'owner@sec.test laptop' } })
  assert.equal(pat.status, 201, pat.text)
  await callTool(pat.json.secret, 'query', { project: pid, query: 'count(*)' })
  analytics(app).flush()
  // The instance admin sees the people.
  const fps = (await call('GET', '/v1/instance/analytics/queries?range=24h')).json.items as any[]
  const fp = fps.find((x) => String(x.text).includes('post'))?.fingerprint
  assert.ok(fp, JSON.stringify(fps).slice(0, 300))
  const adminDetail = (await call('GET', `/v1/instance/analytics/queries/${fp}?range=24h`)).json
  assert.ok(adminDetail.actors.some((x: any) => x.label === 'owner@sec.test'), JSON.stringify(adminDetail.actors))
  assert.ok(adminDetail.recent.length > 0)
  const adminAgents = (await call('GET', '/v1/instance/analytics/agents?range=24h&list=credentials')).json
  assert.ok(JSON.stringify(adminAgents).includes('owner@sec.test'))
  // The ops token gets the numbers without the people.
  const detail = await call('GET', `/v1/instance/analytics/queries/${fp}?range=24h`, { token: ops.secret })
  assert.equal(detail.status, 200, detail.text)
  assert.ok(!detail.text.includes('owner@sec.test'), detail.text.slice(0, 400))
  assert.deepEqual(detail.json.recent, [])
  assert.ok(detail.json.actors.every((x: any) => x.actorKind !== 'user' || (x.actor === null && x.label === null)))
  assert.ok(detail.json.actors.reduce((a: number, x: any) => a + x.count, 0) >= 3, 'the counts stay')
  const agents = await call('GET', '/v1/instance/analytics/agents?range=24h&list=credentials', { token: ops.secret })
  assert.equal(agents.status, 200, agents.text)
  assert.ok(!agents.text.includes('owner@sec.test'), agents.text.slice(0, 400))
  assert.ok(agents.json.totals.calls >= 1)
  for (const path of ['/v1/instance/analytics/facets?dim=actor', '/v1/instance/analytics/explore?groupBy=actor', '/v1/instance/analytics/routes?actor=x']) {
    const r = await call('GET', path, { token: ops.secret })
    assert.equal(r.status, 403, `${path}: ${r.text.slice(0, 200)}`)
    assert.equal(r.json.error.details.required, 'instance:admin')
  }
  const facet = await call('GET', '/v1/instance/analytics/facets?dim=route', { token: ops.secret })
  assert.equal(facet.status, 200, facet.text)
  assert.ok(!facet.text.includes('owner@sec.test'))
  // A search of the query list never goes through the request log (it would find a person's queries).
  const byPerson = await call('GET', `/v1/instance/analytics/queries?range=24h&q=${encodeURIComponent('owner@sec.test')}`, { token: ops.secret })
  assert.equal(byPerson.status, 200, byPerson.text)
  assert.equal(byPerson.json.items.length, 0)
  // Backup history: who ran it is left out.
  app.admin.db.prepare(`INSERT INTO backup_runs (id, kind, project_id, target_id, source, actor, status, started_at, details) VALUES (?, 'server', NULL, NULL, 'manual', ?, 'ok', ?, '{}')`).run('brun_528', 'owner@sec.test', new Date().toISOString())
  const adminHistory = await call('GET', '/v1/instance/backups/history')
  assert.ok(adminHistory.text.includes('owner@sec.test') || adminHistory.text.includes('"actorName"'), adminHistory.text.slice(0, 300))
  const history = await call('GET', '/v1/instance/backups/history', { token: ops.secret })
  assert.equal(history.status, 200, history.text)
  assert.ok(!history.text.includes('owner@sec.test'), history.text.slice(0, 300))
  const run = (history.json.runs ?? history.json.items ?? []).find((x: any) => x.id === 'brun_528')
  assert.ok(run, history.text.slice(0, 300))
  assert.equal(run.actor, null); assert.equal(run.actorName, null)
})

test('organization narrowing: projects of other organizations are out of reach', async () => {
  const o = await call('POST', '/v1/organizations', { body: { name: 'Other Org' } })
  assert.equal(o.status, 201, o.text)
  const oid = o.json.organization.id
  const p = await call('POST', '/v1/projects', { body: { name: 'Other site', organizationId: oid } })
  assert.equal(p.status, 201, p.text)
  const other = p.json.project.id
  assert.ok((await call('POST', `/v1/projects/${other}/schema/deploy`, { body: { schema: { types: SCHEMA } } })).status < 300)
  const m = await call('POST', `/p/${other}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'o1', _type: 'post', title: 'Elsewhere' } }] } })
  assert.equal(m.status, 200, m.text)
  const narrowed = await token({ scope: 'read', organizations: ['org_default'] })
  assert.equal((await q(narrowed.secret, 'count(*[_type == "post"])', '&perspective=drafts')).json.result, 2)
  assert.ok((await q(narrowed.secret, 'count(*)', '&perspective=drafts', other)).status >= 401) // no read access there
  assert.deepEqual((await call('GET', '/v1/projects', { token: narrowed.secret })).json.projects.map((x: any) => x.id), [pid])
  // The unnarrowed token reads both.
  assert.equal((await q(read.secret, '*[_id == "o1"][0].title', '&perspective=drafts', other)).json.result, 'Elsewhere')
  const names = await callTool(narrowed.secret, 'list_projects')
  assert.deepEqual(names.data.projects.map((x: any) => x.id), [pid])
  const out = await callTool(narrowed.secret, 'query', { project: other, query: 'count(*)' })
  assert.equal(out.ok, false)
})

test('MCP: read gets read tools in its projects; ops gets the operations tools; neither writes', async () => {
  const r = await toolNames(read.secret)
  for (const t of ['query', 'get_document', 'get_schema', 'list_projects', 'whoami']) assert.ok(r.includes(t), `read lacks ${t}`)
  for (const t of ['create_document', 'edit_document', 'publish', 'mutate', 'upsert_type', 'create_token', 'get_instance_status', 'create_token', 'update_settings']) assert.ok(!r.includes(t), `read has ${t}`)
  const who = await callTool(read.secret, 'whoami')
  assert.equal(who.data.auth.method, 'instance_token')
  assert.equal(who.data.instanceAdmin, false)
  const counted = await callTool(read.secret, 'query', { project: pid, query: 'count(*[_type == "post"])' })
  assert.equal(counted.ok, true, JSON.stringify(counted.raw).slice(0, 300))
  assert.ok((counted.data.result ?? counted.data) >= 1)
  assert.equal((await callTool(read.secret, 'create_document', { project: pid, type: 'post', attributes: { title: 'x' } })).ok, false)
  const o = await toolNames(ops.secret)
  for (const t of ['get_instance_status', 'get_server_backups', 'whoami']) assert.ok(o.includes(t), `ops lacks ${t}`)
  // TES-630: ops reads the health, maintenance and modules parts; the parts whose routes need an instance admin answer their 403 in place.
  const st = await callTool(ops.secret, 'get_instance_status')
  assert.equal(st.ok, true, JSON.stringify(st.raw).slice(0, 300))
  for (const k of ['health', 'maintenance', 'modules', 'database', 'updates', 'file_moves']) assert.ok(!st.data[k].error, `ops reads ${k}`)
  for (const k of ['setup', 'storage', 'site_address']) assert.equal(st.data[k].error, 'forbidden', `ops is refused ${k}`)
  assert.equal((await callTool(ops.secret, 'get_instance_status', { part: 'storage' })).ok, false, 'one refused part is the error itself')
  for (const t of ['query', 'get_document', 'run_server_backup', 'delete_server_backup', 'update_settings', 'get_settings', 'call_api', 'create_token', 'revoke_token']) assert.ok(!o.includes(t), `ops has ${t}`)
  const db = await callTool(ops.secret, 'get_instance_status', { part: 'database' })
  assert.equal(db.ok, true, JSON.stringify(db.raw).slice(0, 300))
  assert.ok(db.data.database.tables.length > 0 && !JSON.stringify(db.data).includes('Published post'))
  assert.equal((await callTool(ops.secret, 'run_server_backup')).ok, false)
  const projectTool = await callTool(ops.secret, 'query', { project: pid, query: '*' })
  assert.equal(projectTool.ok, false)
  assert.ok(!JSON.stringify(projectTool.raw).includes('Published post'), JSON.stringify(projectTool.raw).slice(0, 300))
  const noProject = await callTool(ops.secret, 'query', { query: '*' })
  assert.ok(noProject.raw.error || noProject.raw.result?.isError, JSON.stringify(noProject.raw).slice(0, 300)) // a JSON-RPC error, not an HTTP 404
  // TES-856: the instance admin's agent lists instance tokens through MCP; creating and revoking them is a person's,
  // in the Studio (the token tools do not exist, and the routes answer studio_only to the agent).
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'admin agent' } })
  assert.equal(pat.status, 201, pat.text)
  {
    const adminNames = await toolNames(pat.json.secret)
    assert.ok(adminNames.includes('list_tokens'), 'admin agent lacks list_tokens')
    for (const t of ['create_token', 'update_token', 'revoke_token']) assert.ok(!adminNames.includes(t), `admin agent has ${t}`)
    const refused = await rpc(pat.json.secret, 'tools/call', { name: 'create_token', arguments: { scope: 'instance', label: 'From MCP' } })
    assert.equal(refused.error?.data?.code, 'unknown_tool', JSON.stringify(refused))
    // The route refuses the agent (call_api, and an in-process dispatch as the agent's user) with the Studio address.
    const viaApi = await callTool(pat.json.secret, 'call_api', { method: 'POST', path: '/v1/instance/tokens', body: { scope: 'ops', expiresInDays: 7 } })
    assert.equal(viaApi.ok, false)
    assert.equal(viaApi.data.error?.code, 'studio_only', JSON.stringify(viaApi.raw))
    assert.match(viaApi.data.error.details.url, /\/admin\/instance\/tokens$/)
    const { callApi } = await import('../src/mcp/dispatch.ts')
    const admin = app.admin.userByEmail('owner@sec.test')!
    await assert.rejects(callApi(app, { kind: 'user', user: admin, agent: { kind: 'personal', id: 'cred', label: 'agent' } } as never, { method: 'POST', path: '/v1/instance/tokens', body: { scope: 'ops', expiresInDays: 7 } }),
      (e: any) => e.code === 'studio_only')
    const made = await token({ scope: 'ops', label: 'By a person' })
    assert.ok((await callTool(pat.json.secret, 'list_tokens', { scope: 'instance' })).data.tokens.some((t: any) => t.id === made.id))
    const revoke = await callTool(pat.json.secret, 'call_api', { method: 'DELETE', path: `/v1/instance/tokens/${made.id}`, confirm: true })
    assert.equal(revoke.data.error?.code, 'studio_only', JSON.stringify(revoke.raw))
    assert.equal((await call('GET', `/v1/instance/tokens/${made.id}`)).json.token.status, 'active', 'the agent did not revoke it')
    // A person revokes it in the Studio.
    assert.equal((await call('DELETE', `/v1/instance/tokens/${made.id}`)).status, 200)
    assert.equal((await call('GET', `/v1/instance/tokens/${made.id}`)).json.token.status, 'revoked')
  }
})

test('expired, revoked and wrong-address tokens are refused, and the refusals are in the activity log', async () => {
  const exp = await token({ scope: 'read', label: 'Soon expired' })
  app.admin.db.prepare('UPDATE instance_tokens SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), exp.id)
  const e = await q(exp.secret, 'count(*)')
  assert.equal(e.status, 401)
  assert.equal(e.json.error.code, 'invalid_token')
  assert.ok(!e.text.includes(exp.secret))
  assert.equal((await call('GET', '/v1/instance/tokens')).json.tokens.find((t: any) => t.id === exp.id).status, 'expired')

  const rev = await token({ scope: 'ops', label: 'To revoke' })
  assert.equal((await call('GET', '/v1/instance/metrics', { token: rev.secret })).status, 200)
  const d = await call('DELETE', `/v1/instance/tokens/${rev.id}`)
  assert.equal(d.status, 200)
  assert.equal(d.json.token.status, 'revoked')
  assert.equal((await call('GET', '/v1/instance/metrics', { token: rev.secret })).status, 401) // at once
  assert.equal((await call('POST', '/mcp', { token: rev.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401)
  assert.equal((await call('DELETE', `/v1/instance/tokens/${rev.id}`)).status, 200) // revoking again changes nothing
  assert.equal((await call('DELETE', '/v1/instance/tokens/itk_nope')).status, 404)

  const ip = await token({ scope: 'read', label: 'Office only', allowedIps: ['10.0.0.0/8', '2001:db8::/32'] })
  const wrong = await q(ip.secret, 'count(*)', '', pid)
  assert.equal(wrong.status, 403)
  assert.equal(wrong.json.error.code, 'ip_not_allowed')
  const right = await call('GET', `/p/${pid}/v1/data/query/production?query=count(*)`, { token: ip.secret, headers: { 'x-forwarded-for': '10.20.30.40' } })
  assert.equal(right.status, 200, right.text)
  const last = (await call('GET', `/v1/instance/tokens/${ip.id}`)).json.token
  assert.equal(last.lastUsedIp, '10.20.30.0', 'TES-528: stored as the activity IP setting says (truncate by default)')
  assert.ok(last.lastUsedAt)

  const ev = await call('GET', '/v1/instance/activity?limit=200&action=instance_token.*')
  assert.equal(ev.status, 200, ev.text)
  const events = ev.json.events as any[]
  const actions = (a: string) => events.filter((x) => x.action === a)
  assert.ok(actions('instance_token.created').some((x) => x.target.id === read.id))
  assert.ok(actions('instance_token.revoked').some((x) => x.target.id === rev.id))
  const denied = actions('instance_token.denied')
  for (const [id, reason] of [[exp.id, 'expired'], [rev.id, 'revoked'], [ip.id, 'ip_not_allowed']]) assert.ok(denied.some((x) => x.target.id === id && x.details.reason === reason && x.outcome === 'denied'), `no denial ${reason}`)
})

test('TES-528: lastUsedIp follows the server\'s IP policy (TES-823: client details; truncated, hashed, none)', async () => {
  const t = await token({ scope: 'read', label: 'IP modes' })
  const use = async (ip: string) => {
    assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=count(*)`, { token: t.secret, headers: { 'x-forwarded-for': ip } })).status, 200)
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.() // the use is written behind
    return (await call('GET', `/v1/instance/tokens/${t.id}`)).json.token.lastUsedIp
  }
  assert.equal((await call('PATCH', '/v1/instance/modules', { body: { modules: { client_details: true } } })).status, 200)
  const set = async (ip: string | null) => { const r = await call('PATCH', '/v1/instance/client-details', { body: { ip } }); assert.equal(r.status, 200, r.text) }
  assert.equal(await use('10.1.2.3'), '10.1.2.0', 'truncated by default')
  await set('hashed'); assert.match(await use('10.1.2.4'), /^h:/)
  await set('none'); assert.equal(await use('10.1.2.5'), null)
  await set(null); assert.equal(await use('10.1.2.6'), '10.1.2.0')
  assert.equal((await call('PATCH', '/v1/instance/modules', { body: { modules: { client_details: null } } })).status, 200)
})

test('TES-528: revoked and expired tokens are deleted 90 days later; their activity stays', async () => {
  const store = app.identity.instanceTokens
  const old = await token({ scope: 'read', label: 'Revoked long ago' })
  const recent = await token({ scope: 'read', label: 'Revoked lately' })
  const expired = await token({ scope: 'ops', label: 'Expired long ago' })
  const live = await token({ scope: 'ops', label: 'Still valid' })
  assert.equal((await call('DELETE', `/v1/instance/tokens/${old.id}`)).status, 200)
  assert.equal((await call('DELETE', `/v1/instance/tokens/${recent.id}`)).status, 200)
  const daysAgo = (d: number) => new Date(Date.now() - d * 86400e3).toISOString()
  app.admin.db.prepare('UPDATE instance_tokens SET revoked_at = ? WHERE id = ?').run(daysAgo(91), old.id)
  app.admin.db.prepare('UPDATE instance_tokens SET revoked_at = ? WHERE id = ?').run(daysAgo(89), recent.id)
  app.admin.db.prepare('UPDATE instance_tokens SET created_at = ?, expires_at = ? WHERE id = ?').run(daysAgo(200), daysAgo(91), expired.id)
  const purged = store.purge()
  assert.deepEqual(new Set(purged), new Set([old.id, expired.id]))
  for (const id of [old.id, expired.id]) assert.equal((await call('GET', `/v1/instance/tokens/${id}`)).status, 404)
  for (const id of [recent.id, live.id]) assert.equal((await call('GET', `/v1/instance/tokens/${id}`)).status, 200)
  assert.equal((await q(old.secret, 'count(*)')).status, 401, 'a deleted token stays refused')
  const ev = (await call('GET', `/v1/instance/activity?pageSize=200&target=${old.id}`)).json.events as any[]
  assert.ok(ev.some((e) => e.action === 'instance_token.revoked'), 'the activity record stays')
  // The job records what it deleted.
  const { startInstanceTokenRetention } = await import('../src/identity/instance-tokens.ts')
  app.admin.db.prepare('UPDATE instance_tokens SET revoked_at = ? WHERE id = ?').run(daysAgo(120), recent.id)
  const stop = startInstanceTokenRetention(app, 3600e3)
  await app.jobs.runNow('instance-token-retention')
  stop()
  assert.equal(store.get(recent.id), undefined)
  ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
  const purgedEv = (await call('GET', '/v1/instance/activity?pageSize=20&action=instance_token.purged')).json.events as any[]
  assert.ok(purgedEv.some((e) => e.details.ids.includes(recent.id) && e.actor.kind === 'system'), JSON.stringify(purgedEv).slice(0, 300))
})

test('rate limits apply to instance tokens', async () => {
  const limited = await token({ scope: 'ops', rateLimit: 2 })
  const codes: number[] = []
  for (let i = 0; i < 3; i++) codes.push((await call('GET', '/v1/instance/metrics', { token: limited.secret })).status)
  assert.deepEqual(codes, [200, 200, 429])
  const r = await call('GET', '/v1/instance/modules', { token: limited.secret })
  assert.equal(r.status, 429)
  assert.ok(r.headers.get('retry-after'))
})

test('the secret never appears in clear: activity, analytics, errors', async () => {
  // A wrong secret: the error does not echo it.
  const bad = await call('GET', '/v1/instance/metrics', { token: 'tsi_' + 'x'.repeat(43) })
  assert.equal(bad.status, 401)
  assert.ok(!bad.text.includes('x'.repeat(20)))
  const audit = JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all())
  for (const s of secrets) assert.ok(!audit.includes(s) && !audit.includes(s.slice(4)), 'a secret is in the activity log')
  const rows = JSON.stringify(app.admin.db.prepare('SELECT * FROM instance_tokens').all())
  for (const s of secrets) assert.ok(!rows.includes(s), 'a secret is stored in clear')
  try {
    const { analytics } = await import('../src/analytics/index.ts')
    const col = analytics(app)
    col.flush()
    const db = (col.store() as unknown as { db?: { prepare(sql: string): { all(): unknown[] } } }).db
    if (db) { const all = JSON.stringify(db.prepare('SELECT * FROM requests').all()); for (const s of secrets) assert.ok(!all.includes(s), 'a secret is in the request log') }
  } catch (e) { if (e instanceof assert.AssertionError) throw e }
})
