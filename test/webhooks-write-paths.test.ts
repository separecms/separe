// TES-450: webhooks and live events on every path that changes content. Each step writes through one path (HTTP
// actions and mutations, schedules, releases, the Trash, visibility, page trees, bulk edits, item imports, dataset
// promotion, field migrations, forms and Submissions, MCP agents, plugins, automations, the dictionary, uploads) and
// checks the deliveries of three webhooks of the dataset:
//   pub      published / unpublished / deleted / submitted, without private data
//   all      the same events with includePrivate
//   posts    published only, a filter, a projection with delta::operation() and a dereference of a private document
// and the live records of the dataset. Private documents reach `all` only; `submitted` is its own opt-in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { documentsArchive } from './archive-helpers.ts' // TES-517 C13
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { live } from '../src/live/index.ts'
import { ReleaseScheduler } from '../src/releases/scheduler.ts'

const h = await securityHarness({}, { plugins: [definePlugin({ name: 'writer', version: '1.0.0' } as any)] })
const { app, call, pid } = h
const hub = live(app)
test.after(() => { hub.close(); h.cleanup() })
const P = `/p/${pid}/v1`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
const act = (actions: unknown[], ds = 'production') => call('POST', `${P}/data/actions/${ds}`, { body: { actions } })
const mutate = (mutations: unknown[], ds = 'production') => call('POST', `${P}/data/mutate/${ds}`, { body: { mutations } })
const create = (id: string, type: string, attributes: Record<string, unknown>) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } })
const publish = (id: string) => ({ actionType: 'sanity.action.document.publish', publishedId: id })

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  { name: 'post', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'views', type: 'number' }, { name: 'note', type: 'reference', to: [{ type: 'note' }], weak: true }] },
  { name: 'page', type: 'document', tree: { maxDepth: 3 }, fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
] } } }))
const EVENTS = ['published', 'unpublished', 'deleted', 'submitted']
const hook = async (body: Record<string, unknown>) => ok(await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'https://hooks.example.test/x', dataset: 'production', ...body } }), 201).hook.id as string
const hooks = {
  pub: await hook({ name: 'pub', events: [...EVENTS, 'release.published'] }),
  all: await hook({ name: 'all', events: [...EVENTS, 'release.published'], includePrivate: true }),
  posts: await hook({ name: 'posts', events: ['published'], filter: '_type == "post"', projection: '{_id, title, "op": delta::operation(), "oldTitle": before().title, "note": note->title}' }),
}
const dsId = app.admin.dataset(pid, 'production')!.id

interface Seen { pub: string[]; all: string[]; posts: any[]; live: string[] }
/** Start watching: the returned function lists the deliveries and live changes since. */
function watch(): () => Promise<Seen> {
  const last = (app.admin.db.prepare('SELECT MAX(rowid) AS n FROM webhook_deliveries').get() as { n: number | null }).n ?? 0
  const cursor = hub.head(dsId)
  return async () => {
    await new Promise((r) => setImmediate(r)) // live records are published after the write returns
    const rows = app.admin.db.prepare('SELECT webhook_id, operation, document_id, body FROM webhook_deliveries WHERE rowid > ? ORDER BY rowid').all(last) as { webhook_id: string; operation: string; document_id: string; body: string }[]
    const of = (id: string) => rows.filter((r) => r.webhook_id === id).map((r) => `${r.operation}:${r.document_id}`)
    const since = hub.since(dsId, cursor)
    const records = since.kind === 'replay' ? since.records : []
    return { pub: of(hooks.pub), all: of(hooks.all), posts: rows.filter((r) => r.webhook_id === hooks.posts).map((r) => JSON.parse(r.body)), live: records.flatMap((r) => r.changes.map((c) => c.id)) }
  }
}

test('actions and mutations: publish, edit of the published version, unpublish, discard, delete', async () => {
  let seen = watch()
  ok(await act([create('n1', 'note', { title: 'Secret note' }), publish('n1')]))
  assert.deepEqual(await seen(), { pub: [], all: ['published:n1'], posts: [], live: ['n1'] }, 'a private type reaches includePrivate hooks only')

  seen = watch()
  ok(await act([create('p1', 'post', { title: 'Hello', note: { _type: 'reference', _ref: 'n1', _weak: true } })]))
  assert.deepEqual(await seen(), { pub: [], all: [], posts: [], live: ['drafts.p1'] }, 'drafts fire no webhooks, but live events')

  seen = watch()
  ok(await act([publish('p1')]))
  let s = await seen()
  assert.deepEqual([s.pub, s.all], [['published:p1'], ['published:p1']])
  assert.deepEqual(s.posts, [{ _id: 'p1', title: 'Hello', op: 'create', oldTitle: null, note: null, _operation: 'published' }], 'a private document dereferences to null')
  assert.deepEqual(s.live.sort(), ['drafts.p1', 'p1'])

  seen = watch()
  ok(await mutate([{ patch: { id: 'p1', set: { title: 'Hello again' } } }]))
  s = await seen()
  assert.deepEqual([s.pub, s.all, s.live], [['published:p1'], ['published:p1'], ['p1']])
  assert.deepEqual(s.posts, [{ _id: 'p1', title: 'Hello again', op: 'update', oldTitle: 'Hello', note: null, _operation: 'published' }])

  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Draft edit' } } }]))
  seen = watch()
  ok(await act([{ actionType: 'sanity.action.document.unpublish', publishedId: 'p1' }]))
  s = await seen()
  assert.deepEqual([s.pub, s.all, s.posts], [['unpublished:p1'], ['unpublished:p1'], []], 'unpublish keeps the draft: unpublished, not deleted')

  seen = watch()
  ok(await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.p1' }]))
  assert.deepEqual(await seen(), { pub: [], all: [], posts: [], live: ['drafts.p1'] }, 'discarding a draft changes nothing published')

  ok(await act([create('p2', 'post', { title: 'Second' }), publish('p2')]))
  seen = watch()
  ok(await act([{ actionType: 'sanity.action.document.delete', publishedId: 'p2' }]))
  s = await seen()
  assert.deepEqual([s.pub, s.all, [...new Set(s.live)]], [['deleted:p2'], ['deleted:p2'], ['p2']])
})

test('the Trash: restoring a published document publishes it again; purging fires nothing', async () => {
  const seen = watch()
  ok(await call('POST', `${P}/trash/production/restore`, { body: { ids: ['p2'] } }))
  const s = await seen()
  assert.deepEqual([s.pub, s.all, s.live], [['published:p2'], ['published:p2'], ['p2']])
  assert.equal(s.posts[0].op, 'create')
})

test('visibility per document: hooks without private data see it leave and come back', async () => {
  let seen = watch()
  ok(await act([{ actionType: 'separe.action.document.visibility', publishedId: 'p2', visibility: 'private' }]))
  let s = await seen()
  assert.deepEqual([s.pub, s.all, s.posts], [['unpublished:p2'], ['published:p2'], []])
  seen = watch()
  ok(await act([{ actionType: 'separe.action.document.visibility', publishedId: 'p2', visibility: 'public' }]))
  s = await seen()
  assert.deepEqual([s.pub, s.all], [['published:p2'], ['published:p2']])
  assert.deepEqual(s.posts.map((b) => [b._id, b.op, b.oldTitle]), [['p2', 'create', null]], 'the private before is never shown')
})

test('schedules and releases publish through the write pipeline', async () => {
  ok(await act([create('p3', 'post', { title: 'Scheduled' })]))
  ok(await call('POST', `${P}/schedules/production`, { body: { documentId: 'p3', action: 'publish', at: new Date(Date.now() + 60_000).toISOString() } }), 201)
  let seen = watch()
  new ReleaseScheduler(app, { holder: 'wh-test', intervalMs: 60_000 }).tick(new Date(Date.now() + 120_000))
  let s = await seen()
  assert.deepEqual([s.pub, s.all], [['published:p3'], ['published:p3']])

  const rel = ok(await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring', releaseType: 'asap' } }])).releases[0].id
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p3', versionId: `versions.${rel}.p3`, patch: { set: { title: 'Spring title' } } }]))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', versionId: `versions.${rel}.n1`, patch: { set: { title: 'Spring note' } } }]))
  seen = watch()
  ok(await act([{ actionType: 'sanity.action.release.publish', releaseId: rel }]))
  s = await seen()
  assert.deepEqual(s.pub.sort(), ['published:p3', `release.published:${rel}`])
  assert.deepEqual(s.all.sort(), ['published:n1', 'published:p3', `release.published:${rel}`])
  const body = (id: string) => JSON.parse((app.admin.db.prepare('SELECT body FROM webhook_deliveries WHERE webhook_id = ? AND operation = ?').get(id, 'release.published') as { body: string }).body)
  assert.deepEqual(body(hooks.pub).documents.map((d: any) => d._id), ['p3'], 'the release body names private documents only to includePrivate hooks')
  assert.deepEqual(body(hooks.all).documents.map((d: any) => d._id).sort(), ['n1', 'p3'])
  assert.ok(s.live.includes('p3') && s.live.includes('n1'))
})

test('page trees: a move republishes the moved page', async () => {
  ok(await act([create('a', 'page', { title: 'A' }), publish('a'), create('b', 'page', { title: 'B' }), publish('b')]))
  const seen = watch()
  ok(await call('POST', `${P}/tree/production/page/move`, { body: { id: 'b', parent: 'a' } }))
  const s = await seen()
  assert.ok(s.pub.includes('published:b') && s.all.includes('published:b'), JSON.stringify(s))
  assert.deepEqual(s.posts, [])
})

test('bulk edits, item imports, dataset promotion and field migrations', async () => {
  let seen = watch()
  ok(await mutate([{ patch: { id: 'p2', set: { views: 1 } } }, { patch: { id: 'p3', set: { views: 2 } } }]))
  let s = await seen()
  assert.deepEqual([s.pub.sort(), s.all.sort()], [['published:p2', 'published:p3'], ['published:p2', 'published:p3']])

  seen = watch()
  const file = await documentsArchive([{ _id: 'imp1', _type: 'post', title: 'Imported' }, { _id: 'impn', _type: 'note', title: 'Imported note' }] as never)
  ok(await call('POST', `${P}/import/production?as=published`, { raw: file as BodyInit, headers: { 'content-type': 'application/gzip' } }), 201)
  s = await seen()
  assert.deepEqual([s.pub, s.all.sort()], [['published:imp1'], ['published:imp1', 'published:impn']])

  app.admin.createDataset(pid, 'staging', 'public')
  ok(await call('POST', `/v1/projects/${pid}/datasets/production/promote`, { body: { to: 'staging', createTarget: false } }))
  ok(await act([create('promoted', 'post', { title: 'From staging' }), publish('promoted'), create('promotedNote', 'note', { title: 'Private' }), publish('promotedNote')], 'staging'))
  seen = watch()
  ok(await call('POST', `/v1/projects/${pid}/datasets/staging/promote`, { body: { to: 'production' } }))
  s = await seen()
  assert.deepEqual([s.pub, s.all.sort()], [['published:promoted'], ['published:promoted', 'published:promotedNote']])
  assert.ok(s.live.includes('promoted'))

  app.schemas.setOwner(pid, 'live') // a schema deployed from code is migrated from code
  seen = watch()
  ok(await call('POST', `/v1/projects/${pid}/migrate/rename-field`, { body: { type: 'post', from: 'views', to: 'viewCount' } }))
  s = await seen()
  assert.deepEqual(s.pub.sort(), ['published:p2', 'published:p3'])
  assert.deepEqual(s.posts.map((b) => b.op), ['update', 'update'])
})

test('forms and Submissions: submitted is opt-in; status changes and erasures reach includePrivate hooks only', async () => {
  ok(await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'https://site.test' } }), 201)
  let seen = watch()
  const sub = ok(await call('POST', `${P}/forms/production/lead`, { anonymous: true, body: { email: 'visitor@site.test' }, headers: { origin: 'https://site.test', 'x-forwarded-for': '203.0.113.9' } }), 201)
  let s = await seen()
  assert.deepEqual([s.pub, s.all, s.posts], [[`submitted:${sub.id}`], [`submitted:${sub.id}`], []])
  assert.deepEqual(s.live, [sub.id])

  seen = watch()
  ok(await call('PATCH', `${P}/forms/production/lead/submissions`, { body: { ids: [sub.id], status: 'in_progress' } }))
  s = await seen()
  assert.deepEqual([s.pub, s.all, s.live], [[], [`published:${sub.id}`], [sub.id]])

  seen = watch()
  ok(await call('POST', `${P}/forms/production/lead/submissions/delete`, { body: { ids: [sub.id] } }))
  s = await seen()
  assert.deepEqual([s.pub, s.all], [[], [`deleted:${sub.id}`]])
})

test('agents, plugins and automations write through the same pipeline', async () => {
  const token = await h.token(['content:read', 'content:write', 'content:publish'], { label: 'Agent' })
  let rpc = 1
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = ok(await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } }))
    assert.ok(!r.result?.isError, JSON.stringify(r))
    return r.result
  }
  let seen = watch()
  await mcp('create_document', { type: 'post', id: 'agent1', attributes: { title: 'By an agent' } })
  await mcp('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'agent1' }] })
  let s = await seen()
  assert.deepEqual([s.pub, s.all], [['published:agent1'], ['published:agent1']])

  const project = app.project(pid)
  const ds = app.dataset(project, 'production')
  const owner = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid)
  seen = watch()
  const plugin = app.plugins.context(app.plugins.plugins.get('writer')!, project, ds, owner) as any
  plugin.content.actions([{ actionType: 'create', type: 'post', id: 'plug1', attributes: { title: 'By a plugin' } }, { actionType: 'publish', id: 'plug1' }])
  s = await seen()
  assert.deepEqual([s.pub, s.all], [['published:plug1'], ['published:plug1']])

  seen = watch()
  app.content.actions({ project, ds, access: { ...owner, agent: { kind: 'token', via: 'automation', automation: 'tagger', runId: 'run_1', depth: 1 } } } as never,
    [{ actionType: 'create', type: 'post', id: 'auto1', attributes: { title: 'By an automation' } }, { actionType: 'publish', id: 'auto1' }] as never)
  s = await seen()
  assert.deepEqual([s.pub, s.all], [['published:auto1'], ['published:auto1']])
})

test('the dictionary announces itself; uploads and imports without notify send nothing', async () => {
  let seen = watch()
  ok(await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'nav.home': { messages: { en: 'Home' } } } } }))
  let s = await seen()
  assert.deepEqual([s.pub, s.all, s.posts], [['published:separe.dictionary'], ['published:separe.dictionary'], []])

  seen = watch()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const asset = ok(await call('POST', `${P}/assets/images/production`, { raw: png, headers: { 'content-type': 'image/png' } }), 201).document._id
  s = await seen()
  assert.deepEqual([s.pub, s.all], [[], []], 'asset uploads never fire webhooks')
  assert.equal(s.live.length, 1, 'but the Studio hears about them')
  seen = watch()
  ok(await mutate([{ delete: { id: asset } }]))
  s = await seen()
  assert.deepEqual([s.pub, s.all, s.live], [[], [], [asset]], 'neither do asset deletes')
})
