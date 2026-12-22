// Desk structure (WS-J): validation, default generation, resolve with dynamic items + badges, permissions, API, MCP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { SUBMISSIONS_DESCRIPTION, submissionsGroupFor } from '../src/forms/structure.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'
import { checkStructure, errorsOf } from '../src/structure/validate.ts'
import { FLAT_ROOT_TYPES, defaultStructure, registerDefaultStructureContributor, unregisterDefaultStructureContributor } from '../src/structure/defaults.ts'
import { structureService } from '../src/structure/service.ts'
import { structureCacheStats, StructureResolver } from '../src/structure/resolve.ts'
import { structureCoverage } from '../src/structure/coverage.ts'
import { viewFromDocs } from '../src/query/index.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Project } from '../src/store/types.ts'
import { defineStructure, S as SB, StructureBuilderError } from '../sdk/structure.js'
import { DEMO_SCHEMA, DEMO_STRUCTURE } from '../src/cli/seed.ts'

const MENU_TYPES = (await import('../plugins/menus/server/schema.js' as string)).schemaTypes as SchemaDefinition['types'] // the menus plugin (TES-727)

const SCHEMA: SchemaDefinition = {
  types: [
    { name: 'siteSettings', type: 'document', singleton: true, title: 'Site settings', fields: [{ name: 'siteName', type: 'string' }] },
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'publishedAt', type: 'datetime' }] },
    { name: 'lead', type: 'document', title: 'Lead', fields: [
      { name: 'status', type: 'string' }, { name: 'formKey', type: 'string' }, { name: 'formTitle', type: 'string' },
      { name: 'page', type: 'string' }, { name: 'from', type: 'string' }, { name: 'message', type: 'text' },
    ] },
    { name: 'seo', type: 'object', fields: [{ name: 'title', type: 'string' }] },
  ],
}
const schema = new SchemaIndex(SCHEMA, 1)
const fakeProject = { id: 'x', name: 'X', settings: {} } as unknown as Project

const LEADS_STRUCTURE = {
  title: 'Content',
  items: [
    { kind: 'document', type: 'siteSettings', title: 'Settings' },
    { kind: 'type', type: 'post', title: 'Posts', ordering: [{ field: 'publishedAt', direction: 'desc' }] },
    { kind: 'group', id: 'leads', title: 'Leads from forms', icon: 'inbox', badge: { query: 'count(*[_type == "lead" && status == "new"])', tone: 'accent' }, children: [
      { kind: 'list', id: 'new', title: 'New', types: ['lead'], filter: 'status == "new"', badge: 'count', initialValues: { status: 'new' } },
      { kind: 'type', id: 'all', type: 'lead', title: 'All' },
      { kind: 'divider' },
      { kind: 'dynamic', id: 'forms', title: 'By form', source: { distinct: { type: 'lead', field: 'formKey', titleField: 'formTitle' } },
        child: { kind: 'type', type: 'lead', filter: 'formKey == $value', badge: 'count', initialValues: { formKey: '$value', formTitle: '$title' } } },
      { kind: 'list', id: 'secret', title: 'Admins only', types: ['lead'], filter: 'status == "spam"', roles: ['owner', 'admin'] },
    ] },
    { kind: 'divider' },
    { kind: 'link', title: 'Web', url: 'https://example.com' },
  ],
}

// ------------------------------------------------------------------ validation

test('validation: precise paths for unknown types, invalid GROQ, duplicate ids, unknown params', () => {
  const issues = checkStructure({ items: [
    { kind: 'type', type: 'nope' },
    { kind: 'type', type: 'seo' },
    { kind: 'group', id: 'g', title: 'G', children: [
      { kind: 'list', id: 'a', title: 'A', types: ['lead'], filter: 'status == ' },
      { kind: 'list', id: 'a', title: 'A again', types: ['lead'], filter: 'status == $missing' },
      { kind: 'type', type: 'lead', filter: 'formKey == $value' },
    ] },
    { kind: 'wat' },
    { kind: 'link', title: 'Bad', url: 'javascript:alert(1)' },
    { kind: 'document', type: 'post' },
    { kind: 'group', id: 'g2', title: 'G2', badge: 'count', children: [] },
    { kind: 'list', id: 'q', title: 'Q', filter: '*[_type == "post"]' },
  ] }, schema)
  const at = (path: string) => issues.filter((i) => i.path === path && i.level !== 'warning').map((i) => i.message).join(' | ')
  assert.match(at('items[0].type'), /Unknown document type "nope"/)
  assert.match(at('items[1].type'), /object type, not a document type/)
  assert.match(at('items[2].children[0].filter'), /Invalid GROQ-lite/)
  assert.match(at('items[2].children[1].id'), /Duplicate id "a" among siblings \(also used by items\[2\]\.children\[0\]\)/)
  assert.match(at('items[2].children[1].filter'), /Unknown parameter \$missing/)
  assert.match(at('items[2].children[2].filter'), /Unknown parameter \$value/, '$value only exists inside dynamic templates')
  assert.match(at('items[3].kind'), /Unknown item kind "wat"/)
  assert.match(at('items[4].url'), /must start with https/)
  assert.match(at('items[5].documentId'), /needs a documentId/)
  assert.match(at('items[6].badge'), /"count" badges count a document list/)
  assert.match(at('items[7].filter'), /not a whole query/)
})

test('validation: the leads example is valid; warnings are advisory', () => {
  assert.deepEqual(errorsOf(checkStructure(LEADS_STRUCTURE, schema)), [])
  const w = checkStructure({ items: [{ kind: 'type', type: 'lead', filter: 'staus == "new"', initialValues: { colour: 'red' }, extra: 1 }] }, schema)
  assert.equal(errorsOf(w).length, 0)
  const paths = w.map((i) => i.path)
  assert.ok(paths.includes('items[0].filter') && paths.includes('items[0].initialValues.colour') && paths.includes('items[0].extra'), JSON.stringify(w))
  assert.ok(w.every((i) => i.level === 'warning'))
  // bare arrays are accepted
  assert.deepEqual(errorsOf(checkStructure([{ kind: 'type', type: 'post' }], schema)), [])
  assert.equal(checkStructure({ nope: true }, schema)[0].path, '')
})

test('defineStructure: the builder compiles to the same JSON as the seed structure', () => {
  const built = defineStructure((S) => S.list().title('Content').items([
    S.document().schemaType('siteSettings').title('Site settings').icon('settings'),
    S.documentTypeList('page').title('Pages').icon('file-text'),
    S.documentTypeList('menu').title('Menus').icon('menu'), // TES-727: the menus plugin
    S.listItem().id('collections').title('Content collections').icon('library').child(S.list().items([
      S.documentTypeList('post').title('Blog posts').icon('pen-line').defaultOrdering([{ field: 'publishedAt', direction: 'desc' }]),
      S.documentTypeListItem('author').title('Authors').icon('user'),
      S.divider().title('Taxonomies'),
      S.listItem().title('Categories').icon('tag').schemaType('category'),
      S.documentTypeList('topic').title('Topics').icon('tags'),
      S.documentTypeList('country').title('Countries').icon('globe'),
      S.divider(),
      S.documentTypeList('fieldShowcase').title('Field showcase').icon('sliders-horizontal'), // L2
    ])),
    S.documentTypeList('handbook').title('Editorial handbook').icon('book-open'), // 0.43 (TES-379)
    S.documentTypeList('backlogItem').title('Handbook backlog').icon('square-check'), // TES-482 (N2), TES-828
    S.documentTypeList('guide').title('User guide').icon('circle-help'), // 0.43 (TES-412)
    S.documentTypeList('policy').title('Policies').icon('scale'), // TES-684
    S.documentTypeList('pressRelease').title('Press releases').icon('megaphone'), // TES-559
    S.documentTypeList('project').title('Client projects').icon('briefcase'), // TES-858: private fields
    S.divider(),
    S.link().title('Web').url('http://localhost:3000').icon('globe'),
  ]))
  assert.deepEqual(built, JSON.parse(JSON.stringify(DEMO_STRUCTURE)))
  // The Demo site switches the menus plugin on (TES-727), so its types join the schema the structure is checked against.
  assert.deepEqual(checkStructure(built, new SchemaIndex({ ...DEMO_SCHEMA, types: [...DEMO_SCHEMA.types, ...MENU_TYPES] } as SchemaDefinition)), [], 'the demo structure has no errors or warnings')
  // builders are immutable and report what is missing with a path
  const base = SB.documentTypeList('post')
  assert.notEqual(base.title('A'), base)
  assert.equal(base.getTitle(), undefined)
  assert.throws(() => defineStructure((S) => S.list().items([S.listItem().title('Broken')])), (e: Error) => e instanceof StructureBuilderError && /items\[0\]/.test(e.message))
  assert.throws(() => defineStructure((S) => [S.listItem().child((() => null) as any)]), /use S\.dynamic\(\)/)
  // a list item's title names the folder and its URL segment
  assert.deepEqual(defineStructure((S) => [S.listItem().title('Leads from forms').child(S.list().items([S.divider()]))]).items[0], { kind: 'group', title: 'Leads from forms', id: 'leads-from-forms', children: [{ kind: 'divider' }] })
  assert.deepEqual(defineStructure((S) => [...S.documentTypeListItems({ exclude: ['lead'] })]).items, [{ kind: 'documentTypes', exclude: ['lead'] }])
})

// ------------------------------------------------------------------ default generation

test('default structure: singletons first, then document types; contributors claim types', () => {
  const d = defaultStructure(schema, fakeProject)
  assert.deepEqual(d.items.map((i: any) => i.kind + ':' + (i.type ?? '')), ['document:siteSettings', 'divider:', 'type:post', 'type:lead'])
  assert.deepEqual(errorsOf(checkStructure(d, schema)), [])
  registerDefaultStructureContributor('test-inbox', ({ schema: s }) => ({ claimTypes: ['lead'], items: [{ kind: 'group', id: 'inbox', title: 'Inbox', children: [{ kind: 'type', type: 'lead' }] }] }))
  try {
    const d2 = defaultStructure(schema, fakeProject)
    assert.deepEqual(d2.items.map((i: any) => i.kind + ':' + (i.type ?? i.id ?? '')), ['document:siteSettings', 'divider:', 'type:post', 'divider:', 'type:lead'], 'few types: the group is a heading over its rows')
    assert.equal((d2.items[3] as any).title, 'Inbox')
  } finally { unregisterDefaultStructureContributor('test-inbox') }
  // built-in contributors pick up taxonomies (WS-H) and form types (WS-I) when present
  const extended = new SchemaIndex({ types: [...SCHEMA.types,
    { name: 'topic', type: 'document', taxonomy: {}, title: 'Topic', fields: [] },
    { name: 'contactSubmission', type: 'document', title: 'Contact', fields: [], ...({ visibility: 'private', form: { enabled: true } } as any) },
  ] })
  const d3 = defaultStructure(extended, fakeProject)
  // WS-G (0.15): no default Inbox group; form types are claimed (read in the Inbox screen), so the desk does not list them.
  assert.deepEqual(outlineOf(d3.items), ['siteSettings', '--', 'post', 'lead', '-- Taxonomies', 'topic'])
  assert.ok(!JSON.stringify(d3).includes('contactSubmission'), 'form types stay out of the generated desk')
})

// ------------------------------------------------------------------ HTTP: API, resolve, permissions

const dir = mkdtempSync(join(tmpdir(), 'separe-structure-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-123'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const resolve = (path: string, token?: string) => call('GET', `/p/${pid}/v1/structure/production/resolve?path=${encodeURIComponent(path)}`, token ? { token } : {})
const actions = (list: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: list } })
const token = async (permissions: string[], datasets?: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 't', permissions, datasets } })).json.secret as string

test('setup: project with schema and leads', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-123', email: 'owner@test.dev', password: 'password1234', projectName: 'Site' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  // 0.17: the Structure follows the schema owner: live edits need a takeover (the API tests below edit it live).
  const refused = await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: { items: [] } } })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.error.code, 'schema_managed_in_code')
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const leads = [['contact', 'Contact', 'new'], ['contact', 'Contact', 'resolved'], ['survey', 'Survey', 'new'], ['order', 'Order', 'spam']]
  const r = await actions(leads.map(([formKey, formTitle, status], i) => ({ actionType: 'sanity.action.document.create', publishedId: `lead-${i}`, attributes: { _type: 'lead', formKey, formTitle, status, from: `p${i}@x.test` } })))
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal((await actions(leads.map((_, i) => ({ actionType: 'sanity.action.document.publish', publishedId: `lead-${i}` })))).status, 200)
})

test('API: default when unset; PUT validates with paths; dryRun; ifVersion; versions; reset', async () => {
  const g = await call('GET', `/v1/projects/${pid}/structure`)
  assert.equal(g.json.source, 'default')
  assert.equal(g.json.version, 0)
  assert.equal(g.json.structure.items[0].type, 'siteSettings')
  const bad = await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: { items: [{ kind: 'group', id: 'g', title: 'G', children: [{ kind: 'list', id: 'l', title: 'L', filter: 'status ==' }] }] } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_structure')
  assert.equal(bad.json.error.details[0].path, 'items[0].children[0].filter')
  const dry = await call('PUT', `/v1/projects/${pid}/structure?dryRun=true`, { body: { structure: LEADS_STRUCTURE } })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.saved, false)
  assert.equal((await call('GET', `/v1/projects/${pid}/structure`)).json.source, 'default')
  const ok = await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: LEADS_STRUCTURE, ifVersion: 0 } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.saved, true)
  assert.equal(ok.json.version, 1)
  const stale = await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: LEADS_STRUCTURE, ifVersion: 0 } })
  assert.equal(stale.status, 409)
  assert.equal(stale.json.error.code, 'structure_conflict')
  const reset = await call('DELETE', `/v1/projects/${pid}/structure`)
  assert.equal(reset.json.source, 'default')
  assert.equal(reset.json.version, 2)
  assert.equal((await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: LEADS_STRUCTURE } })).json.version, 3)
  const versions = await call('GET', `/v1/projects/${pid}/structure/versions`)
  assert.deepEqual(versions.json.versions.map((v: any) => v.source), ['custom', 'default', 'custom'])
  assert.equal((await call('GET', `/v1/projects/${pid}/structure/versions/2`)).json.structure, null)
  assert.equal((await call('GET', `/v1/projects/${pid}/structure/versions/x`)).status, 400)
})

test('resolve: dynamic per-form folders, badges, document list spec, editor path', async () => {
  const root = await resolve('')
  assert.equal(root.status, 200)
  const items = root.json.panes[0].items
  assert.deepEqual(items.map((i: any) => i.id), ['siteSettings', 'post', 'leads', '', 'web'])
  assert.deepEqual(items[2].badge, { count: 2, tone: 'accent' })
  const r = await resolve('leads/contact/lead-0')
  assert.equal(r.json.panes.length, 3)
  const leads = r.json.panes[1]
  assert.deepEqual(leads.items.map((i: any) => i.id), ['new', 'all', '', 'contact', 'order', 'survey', 'secret'])
  assert.deepEqual(leads.items.find((i: any) => i.id === 'new').badge, { count: 2, tone: 'default' })
  const contact = leads.items.find((i: any) => i.id === 'contact')
  assert.equal(contact.title, 'Contact')
  assert.equal(contact.section, 'By form')
  assert.equal(contact.badge.count, 2)
  const pane = r.json.panes[2]
  assert.equal(pane.kind, 'documents')
  assert.deepEqual(pane.list.types, ['lead'])
  assert.equal(pane.list.filter, 'formKey == $value')
  assert.equal(pane.list.params.value, 'contact')
  assert.deepEqual(pane.list.initialValues, { formKey: 'contact', formTitle: 'Contact' })
  assert.deepEqual(r.json.rest, ['lead-0'])
  // the filter really selects what the pane shows
  const q = await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: `*[_type in $_types && (${pane.list.filter})]._id`, params: { ...pane.list.params, _types: pane.list.types }, perspective: 'drafts' } })
  assert.deepEqual(q.json.result.sort(), ['lead-0', 'lead-1'])
  // singleton editor + unknown segments
  const s = await resolve('siteSettings/siteSettings')
  assert.equal(s.json.panes[1].kind, 'document')
  assert.deepEqual(s.json.rest, [])
  assert.equal((await resolve('leads/nope')).json.notFound, 'nope')
})

test('resolve: badge and dynamic caches follow the dataset generation', async () => {
  await resolve('leads')
  const before = structureCacheStats()
  await resolve('leads')
  const after = structureCacheStats()
  assert.equal(after.misses, before.misses, 'a second resolve is served from cache')
  assert.ok(after.hits > before.hits)
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'lead-new', attributes: { _type: 'lead', formKey: 'newsletter', formTitle: 'Newsletter', status: 'new' } }])
  const r = await resolve('leads')
  const leads = r.json.panes[1]
  assert.ok(leads.items.some((i: any) => i.id === 'newsletter'), 'a new form key appears as a folder (drafts count)')
  assert.equal(leads.items.find((i: any) => i.id === 'new').badge.count, 3)
  assert.equal(r.json.panes[0].items.find((i: any) => i.id === 'leads').badge.count, 3)
})

test('resolve: legacy /content/<type>/<id> paths redirect to the canonical structure path', async () => {
  await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: { items: [{ kind: 'group', id: 'blog', title: 'Blog', children: [{ kind: 'type', type: 'post' }] }, { kind: 'type', id: 'fresh', type: 'lead', filter: 'status == "new"' }] } } })
  const r = await resolve('post/abc')
  assert.equal(r.json.redirect, 'blog/post/abc')
  assert.deepEqual(r.json.rest, ['abc'])
  const v = await resolve('lead/lead-0')
  assert.equal(v.json.redirect, undefined, 'only filtered lists exist for lead: show a virtual pane')
  assert.equal(v.json.panes[1].kind, 'documents')
  assert.equal(v.json.panes[1].list.filter, null)
  await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: LEADS_STRUCTURE } })
})

test('permissions: anonymous never, content:read per dataset, roles and hiddenFor, admin-only writes', async () => {
  assert.equal((await call('GET', `/p/${pid}/v1/structure/production/resolve?path=`, { noAuth: true })).status, 401)
  assert.equal((await call('GET', `/v1/projects/${pid}/structure`, { noAuth: true })).status, 401)
  const reader = await token(['content:read'])
  const r = await resolve('leads', reader)
  assert.equal(r.status, 200)
  assert.ok(!r.json.panes[1].items.some((i: any) => i.id === 'secret'), 'roles: [owner, admin] hides the item from tokens')
  assert.ok((await resolve('leads')).json.panes[1].items.some((i: any) => i.id === 'secret'), 'owners see it')
  assert.equal((await call('PUT', `/v1/projects/${pid}/structure`, { token: reader, body: { structure: LEADS_STRUCTURE } })).status, 403)
  await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  const stagingOnly = await token(['content:read'], ['staging'])
  assert.equal((await resolve('', stagingOnly)).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/structure/staging/resolve?path=`, { token: stagingOnly })).status, 200)
  // hiddenFor
  await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: { items: [{ kind: 'type', type: 'post', hiddenFor: ['token'] }, { kind: 'type', type: 'lead' }] } } })
  assert.deepEqual((await resolve('', reader)).json.panes[0].items.map((i: any) => i.id), ['lead'])
  await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: LEADS_STRUCTURE } })
  // preview of an unsaved structure is admin-only
  assert.equal((await call('POST', `/p/${pid}/v1/structure/production/resolve`, { token: reader, body: { structure: { items: [] } } })).status, 403)
  const preview = await call('POST', `/p/${pid}/v1/structure/production/resolve`, { body: { path: '', structure: { items: [{ kind: 'type', type: 'post', badge: 'count' }] } } })
  assert.deepEqual(preview.json.panes[0].items.map((i: any) => i.id), ['post'])
})

test('private types never leak: unreadable types drop out of items, dynamic sources and badge queries', () => {
  const project = app.project(pid)
  const ds = app.dataset(project)
  const owner = app.admin.listUsers()[0]
  const base = resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner')
  // WS-B custom role with a read scope that leaves out leads.
  const access = { ...base, types: { read: ['post', 'siteSettings'], write: ['post', 'siteSettings'] } }
  const svc = structureService(app)
  const r = svc.resolve({ project, ds, access }, ['leads'])
  const root = r.panes[0] as any
  assert.deepEqual(root.items.map((i: any) => i.id), ['siteSettings', 'post', '', 'web'], 'a group whose children are all unreadable disappears')
  assert.equal(r.notFound, 'leads')
  // a badge query that counts a hidden type sees an empty dataset
  const preview = svc.resolve({ project, ds, access }, [], { structure: { items: [{ kind: 'type', type: 'post', badge: { query: 'count(*[_type == "lead"])' } }, { kind: 'dynamic', id: 'd', source: { query: '*[_type == "lead"].formKey' }, child: { kind: 'type', type: 'post' } }] } })
  assert.deepEqual((preview.panes[0] as any).items.map((i: any) => [i.id, i.badge?.count]), [['post', 0]])
  const full = svc.resolve({ project, ds, access: base }, [], { structure: { items: [{ kind: 'type', type: 'post', badge: { query: 'count(*[_type == "lead"])' } }] } })
  assert.equal((full.panes[0] as any).items[0].badge.count, 5)
  // anonymous principals get nothing even when called in-process
  const anon = resolveAccess({ kind: 'anonymous' }, pid, () => undefined)
  const a = structureService(app).resolve({ project, ds, access: anon }, [])
  assert.deepEqual((a.panes[0] as any).items.filter((i: any) => i.kind !== 'link' && i.kind !== 'divider' && i.kind !== 'group'), [])
})

test('MCP: get_structure for readers, update_structure for admins only', async () => {
  const reader = await token(['content:read'])
  const admin = await token(['admin'])
  const rpc = async (tok: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const names = (await rpc(reader, 'tools/list')).result.tools.map((t: any) => t.name)
  assert.ok(names.includes('get_structure') && !names.includes('update_structure'))
  const got = await rpc(reader, 'tools/call', { name: 'get_structure', arguments: { path: 'leads' } })
  assert.equal(got.result.isError, false)
  assert.equal(got.result.structuredContent.panes[1].title, 'Leads from forms')
  const bad = await rpc(admin, 'tools/call', { name: 'update_structure', arguments: { structure: { items: [{ kind: 'type', type: 'ghost' }] } } })
  assert.equal(bad.result.isError, true)
  assert.match(bad.result.content[0].text, /items\[0\]\.type/)
  const ok = await rpc(admin, 'tools/call', { name: 'update_structure', arguments: { structure: LEADS_STRUCTURE, dryRun: true } })
  assert.equal(ok.result.structuredContent.saved, false)
})

test('sites (WS-C): per-site singletons follow the site switcher; site-scoped counts and `sites` visibility', () => {
  const sch = new SchemaIndex({ types: [
    { name: 'siteSettings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string' }] },
    { name: 'page', type: 'document', siteScoped: true, fields: [{ name: 'title', type: 'string' }] },
  ] } as any, 1)
  const structure = { items: [
    { kind: 'document', type: 'siteSettings', title: 'Settings' },
    { kind: 'type', type: 'page', badge: 'count' },
    { kind: 'link', title: 'Blog only', url: 'https://blog.test', sites: ['blog'] },
  ] } as any
  assert.deepEqual(errorsOf(checkStructure(structure, sch, { sites: ['main', 'blog'] })), [])
  assert.match(checkStructure({ items: [{ kind: 'document', type: 'siteSettings', documentId: 'other' }] }, sch).map((i) => i.message).join(), /look like "siteSettings--<site>"/)
  const docs = [
    { _id: 'siteSettings--main', _type: 'siteSettings' }, { _id: 'siteSettings--blog', _type: 'siteSettings' },
    { _id: 'p1', _type: 'page', _sites: ['main'] }, { _id: 'p2', _type: 'page', _sites: ['blog'] }, { _id: 'p3', _type: 'page', _sites: ['main', 'blog'] },
  ]
  const owner = app.admin.listUsers()[0]
  const env = (site?: string) => ({ schema: sch, structure, source: 'custom' as const, version: 1, view: viewFromDocs(docs as any), datasetId: 'sites-test', generation: 1,
    access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner'), dataset: 'production', sites: [{ id: 'main', name: 'Main' }, { id: 'blog', name: 'Blog' }], site, defaultLocale: 'en' })
  const all = new StructureResolver(env()).resolve(['siteSettings'])
  assert.equal(all.panes[1].kind, 'documents', 'no site selected: one row per site')
  assert.deepEqual((all.panes[0] as any).items.map((i: any) => [i.id, i.opens, i.badge?.count]), [['siteSettings', 'documents', undefined], ['page', 'documents', 3], ['blog-only', 'link', undefined]])
  const blog = new StructureResolver(env('blog')).resolve(['siteSettings'])
  assert.deepEqual([blog.panes[1].kind, (blog.panes[1] as any).documentId], ['document', 'siteSettings--blog'])
  const main = new StructureResolver(env('main')).resolve([])
  assert.deepEqual((main.panes[0] as any).items.map((i: any) => [i.id, i.badge?.count]), [['siteSettings', undefined], ['page', 2]], 'counts narrow to the site; blog-only link hidden')
  // an explicit site id in the URL still opens that document's list row
  const explicit = new StructureResolver(env('blog')).resolve(['siteSettings', 'siteSettings--main'])
  assert.deepEqual([explicit.panes[1].kind, explicit.rest], ['documents', ['siteSettings--main']])
})

test('0.54: items that show only private documents carry private (types, lists, groups of private types only)', () => {
  const sch = new SchemaIndex({ types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'handbook', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    { name: 'contact', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  ] } as any, 1)
  const structure = { items: [
    { kind: 'type', type: 'post' },
    { kind: 'type', type: 'handbook' },
    { kind: 'list', id: 'both', title: 'Both', types: ['post', 'handbook'] },
    { kind: 'list', id: 'secret', title: 'Secret', types: ['handbook', 'contact'] },
    { kind: 'group', id: 'forms', title: 'Form submissions', children: [{ kind: 'type', type: 'contact' }, { kind: 'divider' }, { kind: 'list', id: 'all', title: 'All', types: ['contact'] }] },
    { kind: 'group', id: 'mixed', title: 'Mixed', children: [{ kind: 'type', type: 'contact' }, { kind: 'link', title: 'Web', url: 'https://x.test' }] },
  ] } as any
  const owner = app.admin.listUsers()[0]
  const r = new StructureResolver({ schema: sch, structure, source: 'custom' as const, version: 1, view: viewFromDocs([]), datasetId: 'private-test', generation: 1,
    access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner'), dataset: 'production', defaultLocale: 'en' } as any).resolve([])
  assert.deepEqual((r.panes[0] as any).items.map((i: any) => [i.id, i.private ?? false]),
    [['post', false], ['handbook', true], ['both', false], ['secret', true], ['forms', true], ['mixed', false]])
})

test('roles: items match built-in roles, custom role ids and names (WS-B)', () => {
  const project = app.project(pid)
  const ds = app.dataset(project)
  const owner = app.admin.listUsers()[0]
  const base = resolveAccess({ kind: 'user', user: owner }, pid, () => 'editor')
  const structure = { items: [
    { kind: 'type', type: 'post', roles: ['role_blog'] },
    { kind: 'type', type: 'lead', roles: ['Sales'] },
    { kind: 'document', type: 'siteSettings', hiddenFor: ['editor'] },
  ] } as any
  const ids = (access: any) => (structureService(app).resolve({ project, ds, access }, [], { structure }).panes[0] as any).items.map((i: any) => i.id)
  assert.deepEqual(ids({ ...base, role: 'editor' }), [])
  assert.deepEqual(ids({ ...base, role: 'editor', customRole: { id: 'role_blog', name: 'Blog editor' } }), ['post'])
  assert.deepEqual(ids({ ...base, role: 'viewer', customRole: { id: 'role_x', name: 'Sales' } }), ['lead', 'siteSettings'])
})

test('resolve: dynamic group templates give four levels (form → New/All → list → document)', async () => {
  const structure = { items: [{ kind: 'group', id: 'leads', title: 'Leads', children: [
    { kind: 'dynamic', id: 'forms', source: { distinct: { type: 'lead', field: 'formKey', titleField: 'formTitle' } },
      child: { kind: 'group', title: '$title', children: [
        { kind: 'list', id: 'new', title: 'New', types: ['lead'], filter: 'formKey == $value && status == "new"', badge: 'count' },
        { kind: 'type', id: 'all', type: 'lead', title: 'All', filter: 'formKey == $value' },
      ] } },
  ] }] }
  assert.deepEqual(errorsOf(checkStructure(structure, schema)), [])
  const r = await call('POST', `/p/${pid}/v1/structure/production/resolve`, { body: { structure, path: 'leads/contact/new/lead-0' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.panes.map((x: any) => x.path), ['', 'leads', 'leads/contact', 'leads/contact/new'])
  assert.equal(r.json.panes[2].title, 'Contact')
  assert.deepEqual(r.json.panes[2].items.map((i: any) => [i.id, i.badge?.count]), [['new', 1], ['all', undefined]])
  assert.equal(r.json.panes[3].list.params.value, 'contact')
  assert.deepEqual(r.json.rest, ['lead-0'])
})

test('TES-160: a folder badge agrees with its "New" child for every site (custom structure with submissionsGroupFor, several form types)', () => {
  // The Inbox group is opt-in (custom structures). The folder badge used to be a separate query without the site
  // filter of the "New" list.
  const leads: [string, string, string][] = [
    ['contact', 'new', 'main'], ['contact', 'in_progress', 'main'], ['contact', 'spam', 'main'], ['message', 'new', 'blog'],
    ['metrology-order', 'new', 'main'], ['metrology-order', 'resolved', 'main'], ['quality-test', 'in_progress', 'main'],
    ['mystery-shopper', 'new', 'main'], ['survey', 'resolved', 'main'], ['consultation', 'new', 'main'],
  ]
  const docs: any[] = leads.map(([form, status, site], i) => ({ _id: `l${i}`, _type: 'lead', _sites: [site], _submission: { form, status } }))
  const lead = { name: 'lead', type: 'document', title: 'Leads', visibility: 'private', siteScoped: true, fields: [{ name: 'email', type: 'email' }],
    form: { enabled: true } } as any
  const demo = new SchemaIndex({ types: [...DEMO_SCHEMA.types, lead] } as any)
  const structure = { title: 'Content', items: [submissionsGroupFor(lead, 'en', { id: 'leads', title: 'Inbox', icon: 'inbox', description: SUBMISSIONS_DESCRIPTION })] }
  assert.deepEqual(errorsOf(checkStructure(structure as any, demo)), [])
  const access = resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, () => 'owner')
  const run = (sch: SchemaIndex, st: any, path: string[], site: string | undefined, datasetId: string) => new StructureResolver({ schema: sch, structure: st, source: 'custom', version: 1,
    view: viewFromDocs(docs), datasetId, generation: 1, access, dataset: 'production', sites: [{ id: 'main' }, { id: 'blog' }], site, defaultLocale: 'en' }).resolve(path)
  const badges = (pane: any): Record<string, number> => Object.fromEntries(pane.items.filter((i: any) => i.badge).map((i: any) => [i.id, i.badge.count]))
  const expected: Record<string, number> = { none: 5, main: 4, blog: 1 }
  for (const site of [undefined, 'main', 'blog']) {
    const r = run(demo, structure, ['leads'], site, 'tes160-seed')
    const inside = badges(r.panes[1])
    assert.equal(badges(r.panes[0]).leads, inside.new, `site ${site ?? 'none'}: folder vs New`)
    assert.equal(inside.new, expected[site ?? 'none'], `site ${site ?? 'none'}`)
  }
  // Several form types in one folder: Inbox = sum of the per-type folders = sum of their "New" lists.
  const order = { ...lead, name: 'order', title: 'Orders' }
  const two = new SchemaIndex({ types: [...DEMO_SCHEMA.types, lead, order] } as any)
  const multi = { title: 'Content', items: [{ kind: 'group', id: 'inbox', title: 'Inbox', badge: { from: ['lead', 'order'], tone: 'accent' },
    children: [lead, order].map((t) => submissionsGroupFor(t, 'en', { id: t.name, title: t.title })) }] }
  assert.deepEqual(errorsOf(checkStructure(multi as any, two)), [])
  docs.push({ _id: 'o1', _type: 'order', _sites: ['blog'], _submission: { form: 'contact', status: 'new' } }, { _id: 'o2', _type: 'order', _sites: ['main'], _submission: { form: 'contact', status: 'new' } })
  const r = run(two, multi, ['inbox', 'order'], 'blog', 'tes160-multi')
  assert.deepEqual([badges(r.panes[0]).inbox, badges(r.panes[1]), badges(r.panes[2]).new], [2, { lead: 1, order: 1 }, 1])
})

test('TES-160: badge "from" and "filter" are validated', () => {
  const issues = (badge: unknown, kind: 'group' | 'type' = 'group') => checkStructure({ items: [kind === 'group'
    ? { kind: 'group', title: 'G', badge, children: [{ kind: 'list', id: 'new', title: 'New', types: ['lead'], filter: 'status == "new"', badge: 'count' }, { kind: 'type', type: 'post' }] }
    : { kind: 'type', type: 'lead', badge }] }, schema).map((i) => `${i.level ?? 'error'} ${i.path}: ${i.message}`).join('\n')
  assert.equal(issues({ from: 'new' }), '')
  assert.match(issues({ from: 'nope' }), /warning items\[0\]\.badge\.from: No child with id "nope"/)
  assert.match(issues({ from: ['new', 'post'] }), /warning items\[0\]\.badge\.from\[1\]: Child "post" has no badge/)
  assert.match(issues({ from: 'new', query: 'count(*)' }), /one of "query", "filter" or "from"/)
  assert.match(issues({ from: 'x' }, 'type'), /only works on group items/)
  assert.match(issues({ filter: 'status == "new"' }), /only works on type and list items/)
  assert.equal(issues({ filter: 'status == "new"' }, 'type'), '')
  assert.match(issues({ filter: 'status == $nope' }, 'type'), /Unknown parameter \$nope/)
  assert.match(issues({ filter: 'colour == "red"' }, 'type'), /warning .*No field "colour"/)
})

// ------------------------------------------------------------------ inspect (Settings › Structure inspector)

test('coverage: types the Structure reaches (with paths) and the ones it does not', () => {
  const full = structureCoverage(LEADS_STRUCTURE as any, schema)
  assert.equal(full.documentTypes, 3)
  assert.deepEqual(full.unreached, [])
  assert.deepEqual(full.reached.find((r) => r.type === 'siteSettings')?.paths, ['items[0]'])
  assert.deepEqual(full.reached.find((r) => r.type === 'lead')?.paths, ['items[2].children[0]', 'items[2].children[1]', 'items[2].children[3].child', 'items[2].children[4]'])
  const partial = structureCoverage({ items: [{ kind: 'type', type: 'post' }, { kind: 'list', id: 'any', title: 'Any', filter: 'defined(title)' }] }, schema)
  assert.deepEqual(partial.unreached.map((u) => [u.type, u.singleton]), [['siteSettings', true], ['lead', false]], 'a list without types reaches none on its own')
  const rest = structureCoverage({ items: [{ kind: 'documentTypes', exclude: ['lead'] }] }, schema)
  assert.deepEqual(rest.unreached.map((u) => u.type), ['lead'])
  assert.equal(structureCoverage(null, schema).unreached.length, 3)
})

test('inspect: rows carry their JSON source path and the result adds coverage; plain resolves stay lean', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: LEADS_STRUCTURE } })).status, 200)
  const plain = await resolve('leads')
  assert.equal(plain.json.panes[1].items[0].source, undefined)
  assert.equal(plain.json.coverage, undefined)
  const r = await call('GET', `/p/${pid}/v1/structure/production/resolve?path=leads&inspect=true`)
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.panes[0].items.map((i: any) => i.source), ['items[0]', 'items[1]', 'items[2]', 'items[3]', 'items[4]'])
  const leads = r.json.panes[1].items
  assert.equal(leads.find((i: any) => i.id === 'new').source, 'items[2].children[0]')
  assert.equal(leads.find((i: any) => i.id === 'contact').source, 'items[2].children[3].child', 'generated rows point at the dynamic template')
  assert.deepEqual(r.json.coverage.unreached, [])
  // documentTypes rows point at the documentTypes item
  const preview = await call('POST', `/p/${pid}/v1/structure/production/resolve`, { body: { path: '', inspect: true, structure: { items: [{ kind: 'divider', title: 'All' }, { kind: 'documentTypes', exclude: ['lead'] }] } } })
  assert.equal(preview.status, 200, JSON.stringify(preview.json))
  assert.deepEqual(preview.json.panes[0].items.filter((i: any) => i.kind !== 'divider').map((i: any) => [i.id, i.source]), [['siteSettings', 'items[1]'], ['post', 'items[1]']])
  assert.deepEqual(preview.json.coverage.unreached.map((u: any) => u.type), ['lead'], 'coverage of the previewed (unsaved) Structure')
  // readers may inspect the stored Structure (no body structure); anonymous never, and unsaved previews stay admin-only
  const reader = await token(['content:read'])
  const asReader = await call('POST', `/p/${pid}/v1/structure/production/resolve`, { token: reader, body: { path: 'leads', inspect: true } })
  assert.equal(asReader.status, 200)
  assert.ok(asReader.json.panes[1].items.every((i: any) => i.id !== 'secret' && typeof i.source === 'string'))
  assert.equal((await call('GET', `/p/${pid}/v1/structure/production/resolve?path=&inspect=true`, { noAuth: true })).status, 401)
  assert.equal((await call('POST', `/p/${pid}/v1/structure/production/resolve`, { token: reader, body: { inspect: true, structure: { items: [] } } })).status, 403)
})

test('inspect: the state says who wrote the Structure and how (via), versions too', async () => {
  const st = await call('GET', `/v1/projects/${pid}/structure`)
  assert.equal(st.json.updatedVia, 'live')
  assert.equal(st.json.updatedByLabel, 'owner@test.dev')
  const admin = await token(['admin'])
  assert.equal((await call('PUT', `/v1/projects/${pid}/structure`, { token: admin, body: { structure: { items: [{ kind: 'type', type: 'post' }] } } })).status, 200)
  assert.equal((await call('GET', `/v1/projects/${pid}/structure`)).json.updatedByLabel, 'Token "t"')
  const deployed = structureService(app).save(pid, LEADS_STRUCTURE, { author: 'code', via: 'code', takeover: true })
  assert.equal(deployed.saved, true)
  const after = (await call('GET', `/v1/projects/${pid}/structure`)).json
  assert.equal(after.updatedVia, 'code')
  assert.equal(after.updatedByLabel, 'separe.config.ts')
  const versions = (await call('GET', `/v1/projects/${pid}/structure/versions`)).json.versions
  assert.deepEqual(versions.slice(0, 2).map((v: any) => v.via), ['code', 'live'])
})

test('inspect: MCP get_structure adds coverage and author; with a path, rows carry their source', async () => {
  const reader = await token(['content:read'])
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const tree = (await rpc('tools/call', { name: 'get_structure', arguments: {} })).result.structuredContent
  assert.equal(tree.coverage.documentTypes, 3)
  assert.equal(tree.updatedVia, 'code')
  const panes = (await rpc('tools/call', { name: 'get_structure', arguments: { path: 'leads' } })).result.structuredContent
  assert.equal(panes.panes[1].items[0].source, 'items[2].children[0]')
  assert.ok(Array.isArray(panes.coverage.reached))
})

// ------------------------------------------------------------------ TES-883: types at the root, pinned types

const D = (name: string, extra: object = {}) => ({ name, type: 'document', title: name[0].toUpperCase() + name.slice(1), fields: [{ name: 'title', type: 'string' }], ...extra })
const many = (n: number) => Array.from({ length: n }, (_, i) => D(`kind${i + 1}`))
const TERMS = [{ name: 'topic', type: 'document', taxonomy: {}, title: 'Topic', fields: [] }, { name: 'region', type: 'document', taxonomy: {}, title: 'Region', fields: [] }]
const outlineOf = (items: any[]): string[] => items.map((i) => (i.kind === 'divider' ? `-- ${i.title ?? ''}`.trim() : i.type ?? i.id))

test('TES-883: few types are all at the root, without folders; many keep them (the threshold counts the types)', () => {
  const small = defaultStructure(new SchemaIndex({ types: [D('page'), D('post'), ...TERMS] } as SchemaDefinition), fakeProject)
  assert.deepEqual(outlineOf(small.items), ['page', 'post', '-- Taxonomies', 'topic', 'region'])
  const at = (n: number) => defaultStructure(new SchemaIndex({ types: [...many(n - 2), ...TERMS] } as SchemaDefinition), fakeProject).items
  assert.ok(at(FLAT_ROOT_TYPES).every((i) => i.kind !== 'group'))
  assert.deepEqual(at(FLAT_ROOT_TYPES + 1).filter((i) => i.kind === 'group').map((i: any) => i.id), ['taxonomies'])
  // The form submissions of a project whose forms module is off: rows with the folder's description.
  const forms = defaultStructure(new SchemaIndex({ types: [D('post'), D('contact', { visibility: 'private', form: { enabled: true } })] } as SchemaDefinition), fakeProject, { formsOff: true })
  assert.deepEqual(outlineOf(forms.items), ['post', '-- Form submissions', 'contact'])
  assert.match((forms.items[2] as any).description, /module is off/)
})

const readAll = (over: object = {}) => ({ ...resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, () => 'viewer'), ...over })
const resolver = (types: any[], over: object = {}) => {
  const s = new SchemaIndex({ types } as SchemaDefinition)
  return new StructureResolver({ schema: s, structure: defaultStructure(s, fakeProject), source: 'default', version: 0, view: viewFromDocs([]), datasetId: 'x', generation: 1, access: readAll(), dataset: 'production', sites: [], defaultLocale: 'en', ...over } as any)
}
const rootOf = (r: StructureResolver) => (r.resolve([]).panes[0] as any).items.map((i: any) => (i.kind === 'divider' ? '--' : `${i.id}${i.section ? `@${i.section}` : ''}`))

test('TES-883: an address through a folder of the generated structure opens the type when the root is flat', () => {
  const few = [D('post'), ...TERMS]
  const term = resolver(few).resolve(['taxonomies', 'topic', 'news'])
  assert.equal(term.redirect, 'topic/news')
  assert.deepEqual([term.panes.at(-1)!.path, term.rest], ['topic', ['news']])
  assert.equal(resolver(few).resolve(['taxonomies']).redirect, '')
  assert.equal(resolver(few).resolve(['taxonomies', 'nope']).notFound, 'taxonomies')
  // The other way: the project grew, the folder is back, and the short address leads into it.
  const grown = resolver([...many(FLAT_ROOT_TYPES), ...TERMS])
  assert.equal(grown.resolve(['topic', 'news']).redirect, 'taxonomies/topic/news')
  // A structure the project made answers for itself.
  assert.equal(resolver(few, { source: 'custom' }).resolve(['taxonomies', 'topic']).notFound, 'taxonomies')
})

test('TES-883: pinned types come first; a custom structure keeps its order, folders and hidden items', () => {
  const types = [...many(FLAT_ROOT_TYPES), D('post'), ...TERMS]
  // Generated: a root type moves up, a type in a folder gets a shortcut and stays in the folder; unknown names are skipped.
  const gen = resolver(types, { pinned: ['region', 'post', 'gone'] })
  assert.deepEqual(rootOf(gen).slice(0, 4), ['region@Pinned', 'post@Pinned', '--', 'kind1'])
  assert.equal(rootOf(gen).filter((x: string) => x.startsWith('post')).length, 1)
  assert.equal(gen.resolve(['region', 'eu']).redirect, undefined, 'the pinned row is the type\'s address')
  assert.equal(gen.resolve(['taxonomies', 'region', 'eu']).notFound, undefined, 'the address through the folder still opens')
  const structure = { items: [
    { kind: 'type', type: 'kind1' },
    { kind: 'group', id: 'blog', title: 'Blog', children: [{ kind: 'type', type: 'post', title: 'Articles', icon: 'newspaper', ordering: [{ field: 'title' }] }] },
    { kind: 'group', id: 'admins', title: 'Admins', roles: ['admin'], children: [{ kind: 'type', type: 'kind2' }] },
    { kind: 'type', id: 'kind3', type: 'kind3', filter: 'title == "x"' },
  ] }
  const own = resolver(types, { source: 'custom', structure, pinned: ['kind1', 'post', 'kind2', 'kind3', 'kind4'] })
  assert.deepEqual(rootOf(own), ['post@Pinned', 'pinned-kind3@Pinned', 'kind4@Pinned', '--', 'kind1', 'blog', 'kind3'])
  const pane = own.resolve(['post']).panes[1] as any
  assert.deepEqual([pane.title, pane.icon, pane.list.ordering], ['Articles', 'newspaper', [{ field: 'title', direction: 'asc' }]])
  // A type the reader may not read is neither pinned nor among the types a list reaches.
  const scoped = resolver(types, { source: 'custom', structure, pinned: ['post'], access: readAll({ types: { read: ['kind1', 'kind3'], write: [] } }) })
  assert.deepEqual(rootOf(scoped), ['kind1', 'kind3'])
  assert.deepEqual((scoped.resolve([]).panes[0] as any).types, ['kind1', 'kind3'])
  assert.deepEqual((own.resolve(['blog']).panes[1] as any).types, ['post'])
})

test('TES-883: headings: one over hidden items does not end up over the next group', () => {
  const structure = { items: [{ kind: 'divider', title: 'Secret' }, { kind: 'type', type: 'post', roles: ['admin'] }, { kind: 'divider', title: 'Terms' }, { kind: 'type', type: 'topic' }] }
  const items = (resolver([D('post'), ...TERMS], { source: 'custom', structure }).resolve([]).panes[0] as any).items
  assert.deepEqual(items.map((i: any) => i.title), ['Terms', 'Topic'])
})

test('TES-883: pins are a project setting: admins set them (also while the code owns the Structure), others are refused', async () => {
  const P = `/v1/projects/${pid}`
  const set = (content: unknown, opts = {}) => call('PATCH', P, { body: { settings: { content } }, ...opts })
  for (const bad of [[], { nope: 1 }, { pinned: 'post' }, { pinned: ['a b'] }, { pinned: many(11).map((t) => t.name) }]) {
    const r = await set(bad)
    assert.deepEqual([r.status, r.json.error.code], [400, 'invalid_content_settings'], JSON.stringify(bad))
    assert.match(r.json.error.hint, /pinned/)
  }
  const writer = await token(['content:read', 'content:write', 'content:publish'])
  assert.equal((await set({ pinned: ['lead'] }, { token: writer })).status, 403)
  await call('PUT', `${P}/structure`, { body: { structure: { items: [{ kind: 'type', type: 'post' }, { kind: 'group', id: 'g', title: 'G', children: [{ kind: 'type', type: 'lead' }] }] } } })
  await call('PUT', `${P}/schema/owner`, { body: { owner: 'code' } })
  assert.equal((await set({ pinned: ['lead', 'lead'] })).status, 200)
  assert.deepEqual((await call('GET', P)).json.project.settings.content, { pinned: ['lead'] })
  assert.deepEqual((await resolve('', writer)).json.panes[0].items.map((i: any) => i.id), ['lead', '', 'post', 'g'])
  assert.equal((await set({ pinned: null })).status, 200)
  assert.deepEqual((await resolve('')).json.panes[0].items.map((i: any) => i.id), ['post', 'g'])
  await call('PUT', `${P}/schema/owner`, { body: { owner: 'live' } })
})
