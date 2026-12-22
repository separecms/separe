// TES-858: public and private fields in one document type. `visibility: "private"` on a field, a group or a fieldset;
// only principals with content:private-fields read and write the values. Part 1: the schema rules. Part 2: every read
// path as the principals that must not see the values (anonymous, a website's read token, a viewer), and as those who
// must (editor, admin). Part 3: writes. Part 4: the side channels (webhooks, history, releases, search, schema, MCP).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { ROLE_PERMISSIONS, resolveAccess } from '../src/auth/permissions.ts'
import { live, eventFor } from '../src/live/index.ts'
import { readTarToMap } from '../src/dataops/tar.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; anonymous?: boolean }
const anon: Auth = { anonymous: true }
const owner: Auth = {}
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: h.pid, ...args } } } })
  return { error: r.json.result?.isError as boolean, text: String(r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)) }
}
const query = async (q: string, auth: Auth = anon, perspective = 'published', params: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective, params } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const act = (actions: unknown[], auth: Auth = owner) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const mutate = (mutations: unknown[], auth: Auth = owner, q = '') => h.call('POST', `${P}/data/mutate/production${q}`, { ...auth, body: { mutations } })

const SECRET = 'BUDGET-48000'
const NOTE = 'INTERNAL-NOTE-CLIENT-IS-SLOW'
const SCHEMA = { types: [
  { name: 'client', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'project', type: 'document',
    groups: [{ name: 'content', title: 'Content', default: true }, { name: 'internal', title: 'Internal', visibility: 'private' }],
    fieldsets: [{ name: 'contact', title: 'Client contact', visibility: 'private' }],
    fields: [
      { name: 'title', type: 'string', group: 'content' },
      { name: 'slug', type: 'slug', group: 'content' },
      { name: 'summary', type: 'text', group: 'content' },
      { name: 'budget', type: 'number', group: 'internal' },
      { name: 'notes', type: 'text', group: ['content', 'internal'] },
      { name: 'contactEmail', type: 'string', fieldset: 'contact' },
      { name: 'client', type: 'reference', to: [{ type: 'client' }], visibility: 'private' },
      { name: 'details', type: 'object', visibility: 'private', fields: [{ name: 'rate', type: 'number' }] },
    ] },
  { name: 'showcase', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'project', type: 'reference', to: [{ type: 'project' }] }] },
] }

let site = '', viewer = '', editor = '', admin = ''

test('schema: visibility on fields, groups and fieldsets is checked', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  const issues = (types: unknown[]) => checkSchema({ types }).map((i) => i.message).join('\n')
  assert.match(issues([{ name: 'a', type: 'document', fields: [{ name: 'x', type: 'string', visibility: 'secret' }] }]), /must be "public" or "private"/)
  assert.match(issues([{ name: 'o', type: 'object', fields: [{ name: 'x', type: 'string', visibility: 'private' }] }]), /document types only/)
  assert.match(issues([{ name: 'a', type: 'document', fields: [{ name: 'o', type: 'object', fields: [{ name: 'x', type: 'string', visibility: 'private' }] }] }]), /top-level fields of document types only/)
  assert.match(issues([{ name: 'a', type: 'document', fields: [{ name: 's', type: 'slug', visibility: 'private' }] }]), /slug cannot be private/)
  assert.match(issues([{ name: 'a', type: 'document', groups: [{ name: 'g', title: 'G', visibility: 'private' }], fields: [{ name: 'x', type: 'string', group: 'g', visibility: 'public' }] }]), /cannot be more public than its group/)
  assert.match(issues([{ name: 'a', type: 'document', groups: [{ name: 'g', title: 'G' }, { name: 'p', title: 'P', visibility: 'private' }], fields: [{ name: 'x', type: 'string', group: ['g', 'p'], visibility: 'public' }] }]), /private group "p"/)
  assert.match(issues([{ name: 'a', type: 'document', fieldsets: [{ name: 'f', title: 'F', visibility: 'nope' }], fields: [{ name: 'x', type: 'string', fieldset: 'f' }] }]), /must be "public" or "private"/)
})

test('roles: editing roles hold content:private-fields, viewers do not', () => {
  for (const r of ['owner', 'admin', 'developer', 'editor', 'contributor'] as const) assert.ok(ROLE_PERMISSIONS[r].includes('content:private-fields'), r)
  assert.ok(!ROLE_PERMISSIONS.viewer.includes('content:private-fields'))
})

test('setup: a project with public and private fields', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  const w = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'acme', attributes: { _type: 'client', name: 'Acme' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'acme' },
    { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'project', title: 'Bridge', slug: { _type: 'slug', current: 'bridge' }, summary: 'A public summary',
      budget: 48000, notes: NOTE, contactEmail: 'jane@acme.test', client: { _type: 'reference', _ref: 'acme' }, details: { rate: 120 } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    { actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'showcase', title: 'Case', project: { _type: 'reference', _ref: 'p1' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 's1' },
  ])
  assert.equal(w.status, 200, w.text)
  site = await h.token(['content:read'])
  viewer = await h.token(undefined as never, { role: 'viewer' })
  editor = await h.token(undefined as never, { role: 'editor' })
  admin = await h.token(['admin'])
  assert.ok(viewer && editor, 'role tokens')
})

const PRIVATE = ['budget', 'notes', 'contactEmail', 'client', 'details']

test('reads: anonymous, a read token and a viewer never get private values', async () => {
  for (const [who, auth] of [['anonymous', anon], ['site', { token: site }], ['viewer', { token: viewer }]] as const) {
    const doc = await query('*[_id == "p1"][0]', auth)
    assert.equal(doc.title, 'Bridge', who)
    for (const f of PRIVATE) assert.equal(f in doc, false, `${who}: ${f}`)
    // Explicit projections, spreads, select and coalesce: the fields are absent.
    const p = await query('*[_id == "p1"][0]{title, budget, notes, "c": client->name, "rate": details.rate, ...,"sel": select(budget > 1 => "rich", "poor"), "co": coalesce(budget, -1)}', auth)
    assert.equal(p.budget, null, who); assert.equal(p.notes, null, who); assert.equal(p.c, null, who); assert.equal(p.rate, null, who)
    assert.equal(p.sel, 'poor', who); assert.equal(p.co, -1, who)
    // Filters and ordering learn nothing.
    assert.deepEqual(await query('*[_type == "project" && budget == 48000]._id', auth), [], who)
    assert.deepEqual(await query('*[_type == "project" && notes match "INTERNAL"]._id', auth), [], who)
    assert.deepEqual(await query('*[_type == "project" && defined(budget)]._id', auth), [], who)
    assert.deepEqual(await query('*[_type == "project"] | order(budget desc){budget}', auth), [{ budget: null }], who)
    // Dereferencing from another document.
    const s = await query('*[_id == "s1"][0]{"b": project->budget, "p": project->{...}}', auth)
    assert.equal(s.b, null, who); assert.equal('budget' in s.p, false, who)
    // Documents by id.
    const byId = await h.call('GET', `${P}/data/doc/production/p1`, auth)
    assert.equal(byId.status, 200, `${who}: ${byId.text}`)
    assert.ok(!byId.text.includes(SECRET.slice(7)) && !byId.text.includes(NOTE) && !byId.text.includes('jane@'), who)
  }
  // Drafts perspective for the tokens too.
  for (const t of [site, viewer]) {
    const d = await query('*[_id in ["p1", "drafts.p1"]]', { token: t }, 'drafts')
    assert.ok(!JSON.stringify(d).includes(NOTE))
  }
})

test('reads: editors and admins get the private values', async () => {
  for (const t of [editor, admin]) {
    const doc = await query('*[_id == "p1"][0]', { token: t })
    assert.equal(doc.budget, 48000); assert.equal(doc.notes, NOTE); assert.equal(doc.contactEmail, 'jane@acme.test')
    assert.deepEqual(await query('*[_type == "project" && budget == 48000]._id', { token: t }), ['p1'])
    assert.equal((await query('*[_id == "s1"][0]{"b": project->budget}', { token: t })).b, 48000)
  }
  // The owner's session in the Studio.
  assert.equal((await query('*[_id == "p1"][0].budget', owner)).budget ?? (await query('*[_id == "p1"][0].budget', owner)), 48000)
})

test('reads: a custom permission list can grant private fields to a token', async () => {
  const granted = await h.token(['content:read', 'content:private-fields'])
  assert.equal(await query('*[_id == "p1"][0].budget', { token: granted }), 48000)
})

test('reads: the query cache never serves one audience the other\'s result', async () => {
  const q = '*[_id == "p1"][0]{budget}'
  assert.equal((await query(q, { token: editor })).budget, 48000)
  assert.equal((await query(q, { token: site })).budget, null)
  assert.equal((await query(q, { token: editor })).budget, 48000)
  assert.equal((await query(q, anon)).budget, null)
})

test('writes: a writer without the permission keeps the private values and cannot change them', async () => {
  const writer = await h.token(['content:read', 'content:write', 'content:publish'])
  // Its edits of public fields keep the private values it never saw.
  const ok = await mutate([{ patch: { id: 'p1', set: { summary: 'New summary' } } }], { token: writer })
  assert.equal(ok.status, 200, ok.text)
  // A full replace without the private fields keeps them.
  const doc = await query('*[_id == "p1"][0]', { token: writer })
  const r = await mutate([{ createOrReplace: { ...doc, title: 'Bridge 2' } }], { token: writer }, '?returnDocuments=true')
  assert.equal(r.status, 200, r.text)
  assert.ok(!r.text.includes(NOTE), 'the returned document has no private values')
  const now = await query('*[_id == "p1"][0]', { token: editor })
  assert.equal(now.title, 'Bridge 2'); assert.equal(now.budget, 48000); assert.equal(now.notes, NOTE); assert.equal(now.details.rate, 120)
  // Setting, unsetting or replacing a private value is refused.
  for (const m of [{ patch: { id: 'p1', set: { budget: 1 } } }, { patch: { id: 'p1', unset: ['notes'] } }, { patch: { id: 'p1', set: { 'details.rate': 1 } } }, { createOrReplace: { ...doc, budget: 2 } }]) {
    const x = await mutate([m], { token: writer })
    assert.equal(x.status, 403, x.text)
    assert.equal(x.json.error.code, 'private_field_forbidden')
    assert.ok(x.json.error.hint)
  }
  // A new document may bring private values (a form, an import).
  const n = await mutate([{ create: { _id: 'p2', _type: 'project', title: 'New', budget: 5 } }], { token: writer })
  assert.equal(n.status, 200, n.text)
  assert.equal(await query('*[_id == "p2"][0].budget', { token: editor }), 5)
  // An editor changes them.
  assert.equal((await mutate([{ patch: { id: 'p1', set: { budget: 50000 } } }], { token: editor })).status, 200)
  assert.equal((await mutate([{ patch: { id: 'p1', set: { budget: 48000 } } }], { token: editor })).status, 200)
})

const leaks = (x: unknown) => { const t = JSON.stringify(x) ?? ''; return t.includes(NOTE) || t.includes('48000') || t.includes('jane@acme') }

test('history: revisions and diffs leave private fields out for readers without the permission', async () => {
  const revs = (await h.call('GET', `${P}/data/history/production/documents/p1`, { token: viewer })).json.revisions
  assert.ok(revs.length)
  for (const r of revs) {
    const one = await h.call('GET', `${P}/data/history/production/documents/p1?revision=${r.rev ?? r.id}`, { token: viewer })
    if (one.status !== 200) continue
    assert.ok(!leaks(one.json), one.text)
  }
  const first = revs[revs.length - 1]
  const diff = await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=${first.rev ?? first.id}`, { token: viewer })
  assert.equal(diff.status, 200, diff.text)
  assert.ok(!leaks(diff.json), diff.text)
  const full = await h.call('GET', `${P}/data/history/production/documents/p1?revision=${first.rev ?? first.id}`, { token: editor })
  assert.ok(leaks(full.json), 'an editor sees the stored revision')
})

test('TES-950: the changed fields of a history list never name a private field to somebody who cannot read it', async () => {
  const url = `${P}/data/history/production/documents/p1`
  const [last] = (await h.call('GET', url, { token: viewer })).json.revisions
  assert.ok('previous' in last)
  const all = await h.call('GET', `${url}/changes?pairs=~${last.rev}`, { token: editor })
  assert.equal(all.status, 200, all.text)
  for (const f of ['title', ...PRIVATE]) assert.ok(all.json.changes[0].fields.includes(f), `an editor sees ${f}`)
  for (const [who, auth] of [['viewer', { token: viewer }], ['read token', { token: site }]] as const) {
    const r = await h.call('GET', `${url}/changes?pairs=~${last.rev}`, auth)
    assert.equal(r.status, 200, r.text)
    assert.ok(r.json.changes[0].fields.includes('title'), who)
    for (const f of PRIVATE) assert.ok(!r.text.includes(f), `${who}: ${f}`)
  }
  // The same access as the history itself.
  assert.equal((await h.call('GET', `${url}/changes?pairs=~${last.rev}`, anon)).status, (await h.call('GET', url, anon)).status)
})

test('releases: versions are read without private fields; a version cannot change them blindly', async () => {
  const created = await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Next', releaseType: 'asap' } }])
  const rel = created.json.releases[0].id
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { title: 'Bridge (next)' } } }])).status, 200)
  const v = await h.call('GET', `${P}/releases/production/${rel}/documents/p1`, { token: viewer })
  assert.equal(v.status, 200, v.text)
  assert.ok(!leaks(v.json), v.text)
  assert.ok(leaks((await h.call('GET', `${P}/releases/production/${rel}/documents/p1`, { token: editor })).json))
  // The release perspective in a query.
  assert.equal((await query('*[_id == "p1"][0]', { token: viewer }, `release:${rel}`)).budget, undefined)
  // A writer without the permission edits the version's public fields only.
  const writer = await h.token(['content:read', 'content:write'])
  const bad = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { budget: 1 } } }], { token: writer })
  assert.equal(bad.status, 403, bad.text)
  assert.equal(bad.json.error.code, 'private_field_forbidden')
  const ok = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { summary: 'Next summary' } } }], { token: writer })
  assert.equal(ok.status, 200, ok.text)
  assert.equal((await h.call('GET', `${P}/releases/production/${rel}/documents/p1`, { token: editor })).json.document.budget, 48000)
})

test('webhooks: private fields only reach hooks with includePrivate', async () => {
  const hook = async (name: string, includePrivate: boolean) => {
    const r = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { name, url: 'https://hooks.example.test/x', dataset: 'production', events: ['published'], includePrivate, projection: '{...}' } })
    return r.json.hook?.id ?? r.json.id
  }
  const pub = await hook('site', false), priv = await hook('crm', true)
  assert.equal((await mutate([{ patch: { id: 'p1', set: { summary: 'Hooked' } } }])).status, 200)
  const body = (id: string) => (h.app.admin.db.prepare('SELECT body FROM webhook_deliveries WHERE webhook_id = ?').all(id) as { body: string }[]).map((r) => r.body).join('\n')
  assert.ok(body(pub).includes('Hooked'), body(pub))
  assert.ok(!body(pub).includes(NOTE) && !body(pub).includes('48000'), body(pub))
  assert.ok(body(priv).includes(NOTE), body(priv))
})

test('search: private fields are not indexed; hits carry no private values', async () => {
  for (const auth of [anon, { token: viewer }, { token: editor }] as Auth[]) {
    const r = await h.call('GET', `${P}/search/production?q=${encodeURIComponent('INTERNAL-NOTE-CLIENT')}`, auth)
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.hits.map((x: { id: string }) => x.id), [])
  }
  const r = await h.call('GET', `${P}/search/production?q=Bridge&projection=${encodeURIComponent('{_id, budget, notes}')}`, { token: viewer })
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.hits.length)
  assert.ok(!leaks(r.json), r.text)
})

test('schema: the public schema leaves private fields out; readers see them marked', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { exposeSchema: true } } })).status, 200)
  const pub = await h.call('GET', `${P}/schema.json`, anon)
  assert.equal(pub.status, 200, pub.text)
  const project = pub.json.types.find((t: { name: string }) => t.name === 'project')
  assert.deepEqual(project.fields.map((f: { name: string }) => f.name), ['title', 'slug', 'summary'])
  assert.ok(!JSON.stringify(project).includes('internal'))
  const llms = await h.call('GET', `${P}/llms.txt`, anon)
  assert.ok(!/budget|contactEmail/.test(llms.text), 'llms.txt for anonymous readers')
  const full = await h.call('GET', `${P}/llms.txt`, { token: site })
  assert.match(full.text, /budget:number\S*.*\[private\]/)
})

test('MCP: get_document, query, search_documents and get_schema follow the credential', async () => {
  for (const [t, sees] of [[viewer, false], [editor, true]] as const) {
    const doc = await mcp(t, 'get_document', { id: 'p1' })
    assert.equal(doc.error, false, doc.text)
    assert.equal(doc.text.includes(NOTE), sees, `get_document ${doc.text.slice(0, 300)}`)
    const q = await mcp(t, 'query', { query: '*[_type == "project" && budget > 1]{_id, budget, notes}' })
    assert.equal(q.error, false, q.text)
    assert.equal(q.text.includes(NOTE), sees, q.text)
    const s = await mcp(t, 'search_documents', { q: 'Bridge' })
    assert.equal(s.error, false, s.text)
    assert.ok(!s.text.includes(NOTE) || sees, s.text)
  }
  const schema = await mcp(viewer, 'get_schema', {})
  assert.match(schema.text, /\[private\]/)
})

test('trash: a deleted document\'s private values only for readers of private fields', async () => {
  assert.equal((await mutate([{ create: { _id: 'gone', _type: 'project', title: 'Gone', notes: NOTE } }], { token: editor })).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 'gone' }], { token: admin })).status, 200)
  const v = await h.call('GET', `${P}/trash/production/gone`, { token: viewer })
  assert.equal(v.status, 200, v.text)
  assert.ok(!v.text.includes(NOTE), v.text)
  assert.ok((await h.call('GET', `${P}/trash/production/gone`, { token: editor })).text.includes(NOTE))
})

test('live: the names of changed private fields only reach readers of private fields', async () => {
  const ds = () => h.app.admin.datasets(h.pid).find((d) => d.name === 'production')!
  const hub = live(h.app)
  const head = hub.head(ds().id)
  assert.equal((await mutate([{ patch: { id: 'p1', set: { summary: 'Live summary', budget: 50000 } } }], { token: editor })).status, 200)
  await new Promise((r) => setImmediate(r)) // the hub publishes after the write
  const r = hub.since(ds().id, head) as { kind: string; records: never[] }
  assert.equal(r.kind, 'replay')
  const fields = (secret: string) => {
    const t = h.app.admin.tokenBySecret(secret)!
    const ctx = { project: h.app.project(h.pid), ds: ds(), access: resolveAccess({ kind: 'token', token: t }, h.pid, () => undefined) }
    return r.records.flatMap((rec) => Object.values((eventFor(h.app, { ctx, perspective: 'raw' } as never, rec) as { fields?: Record<string, string[]> } | null)?.fields ?? {}).flat())
  }
  assert.ok(fields(editor).includes('budget'), JSON.stringify(fields(editor)))
  assert.ok(fields(viewer).includes('summary') && !fields(viewer).includes('budget'), JSON.stringify(fields(viewer)))
})

test('TES-954: the activity log never names a changed private field to somebody who cannot read it', async () => {
  const A = `/v1/projects/${h.pid}/activity`
  const log = `${A}?view=content&limit=100`
  await mutate([{ patch: { id: 'p1', set: { summary: 'Logged summary', budget: 51000, 'details.rate': 90 } } }], { token: editor })
  await mutate(['bulk-a', 'bulk-b'].map((id) => ({ create: { _id: id, _type: 'project', title: id, budget: 7 } })), { token: editor })
  const names = (r: { json: any }) => r.json.events.flatMap((e: any) => [...(e.changes ?? []), ...(e.details?.documents ?? []).flatMap((d: any) => d.changes ?? [])]).map((p: string) => p.split(/[.[]/)[0])
  const PRIVATE = ['budget', 'notes', 'contactEmail', 'client', 'details']
  const seen = await h.call('GET', log, { token: viewer })
  assert.equal(seen.status, 200, seen.text)
  assert.ok(names(seen).includes('summary'), 'the public fields stay')
  assert.deepEqual(names(seen).filter((n: string) => PRIVATE.includes(n)), [])
  const doc = await h.call('GET', `${A}/documents/p1?dataset=production`, { token: viewer })
  if (doc.status === 200) assert.deepEqual(names(doc).filter((n: string) => PRIVATE.includes(n)), [])
  // A token with the log and without the permission: the list, one event and the export.
  const auditor = await h.token(['content:read', 'activity:read'])
  for (const url of [`${A}?limit=100`, `${A}/export?format=json`]) {
    const r = await h.call('GET', url, { token: auditor })
    assert.equal(r.status, 200, `${url} ${r.text}`)
    assert.ok(names(r).includes('summary'), url)
    assert.deepEqual(names(r).filter((n: string) => PRIVATE.includes(n)), [], url)
  }
  assert.ok(!(await mcp(auditor, 'list_activity', { view: 'content' })).text.includes('budget'))
  const all = names(await h.call('GET', log, { token: editor }))
  assert.ok(all.includes('budget') && all.includes('details'), 'readers of private fields see them')
})

test('export: a dataset export carries private fields only for exporters allowed to read them', async () => {
  const exported = async (token: string) => {
    const res = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production&assets=false`, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(res.status, 200)
    const files = await readTarToMap((async function* () { yield new Uint8Array(await res.arrayBuffer()) })())
    return files.get('data.ndjson')!.toString()
  }
  const forViewer = await exported(viewer)
  assert.match(forViewer, /Bridge/)
  assert.ok(!forViewer.includes(NOTE) && !forViewer.includes('jane@acme'), 'viewer export')
  assert.ok((await exported(editor)).includes(NOTE), 'editor export')
  assert.ok((await exported(admin)).includes(NOTE), 'admin export')
})
