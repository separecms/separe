// TES-517: one commit path. Every content write ends in ContentService.commit(), which tells one ordered list of
// listeners (src/content/commit.ts). This file pins
//   - the list and the order in which a commit runs it: in-transaction listeners inside the store's commit, then the
//     listeners of every write, then the public content version, then the listeners of published changes;
//   - that every write path reaches every listener that should hear it: all of them when the write changes published
//     documents, the listeners of every write when it only touches drafts, assets or new private documents;
//   - the quiet path (imports without notify) and what a throwing listener does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { documentsArchive } from './archive-helpers.ts' // TES-517 C13
import { securityHarness } from './security-helpers.ts'
import { App } from '../src/server/context.ts'
import { replaceDataset } from '../src/dataops/core.ts'
import { ReleaseScheduler } from '../src/releases/scheduler.ts'
import { live } from '../src/live/index.ts'
import type { Ctx } from '../src/content/service.ts'
import type { Doc } from '../src/query/index.ts'

const h = await securityHarness()
const { app, call, pid } = h
test.after(() => { live(app).close(); h.cleanup() })

const P = `/p/${pid}/v1`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
const act = (actions: unknown[], dataset = 'production') => call('POST', `${P}/data/actions/${dataset}`, { body: { actions } })
const mutate = (mutations: unknown[]) => call('POST', `${P}/data/mutate/production`, { body: { mutations } })
const create = (id: string, type: string, attributes: Record<string, unknown>) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } })
const publish = (id: string) => ({ actionType: 'sanity.action.document.publish', publishedId: id })
const visibility = (id: string, v: string | null) => ({ actionType: 'separe.action.document.visibility', publishedId: id, visibility: v })

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  { name: 'post', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'views', type: 'number' }] },
  { name: 'page', type: 'document', perDocumentVisibility: true, tree: { maxDepth: 3 }, fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
  { name: 'article', type: 'document', i18n: 'document', translationSync: true, fields: [{ name: 'title', type: 'string' }, { name: 'code', type: 'string', options: { translate: 'copy' } }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
] } } }))
ok(await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } }))

const project = () => app.project(pid)
const ds = () => app.dataset(project(), 'production')
const raw = () => app.store.load(ds())
const owner = (): Ctx => ({ project: project(), ds: ds(), access: app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid) })

// ------------------------------------------------------------------------------------------------ instrumentation

/** The listeners as the app registered them, in the order `listeners` gives. */
const LISTENERS = ['routes', 'webhooks', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 'activity', 'cdn-purge-files', 'image-hashes', 'ai-tags', 'live', 'passages', 'plugins', 'releases', 'comments', 'notes', 'ai-goals', 'analytics', 'agent', 'translation', 'preview-links', 'cdn-purge', 'feeds-websub']
/** The listeners of every write (drafts included) after the commit; the others hear published changes only. */
const EVERY_WRITE = ['activity', 'cdn-purge-files', 'image-hashes', 'ai-tags', 'live', 'passages', 'plugins', 'releases', 'comments', 'notes', 'ai-goals', 'analytics', 'agent', 'translation', 'preview-links'] // TES-894: the core's, then the optional modules' (src/modules/index.ts); TES-763: passages (src/knowledge/passages.ts); TES-561: preview links end with their deleted document; TES-773: standing goals mark the goals that listen to a publish or an upload
/** TES-432: every listener that hears every write: the search index (inside the transaction), then EVERY_WRITE. */
const EVERY_COMMIT = ['routes', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', ...EVERY_WRITE] // TES-584: document reviews follow their drafts; TES-544: asset webhooks hear every write (inside the transaction); TES-551 (M2): an AI run's writes; TES-570: the route index follows every write

interface Heard { tx: string; ids: string[]; kinds: string[]; events: string[]; by: string[] }

/** Record what happens around commits of `a`: the store's commit, each listener, the public content version. `trace` is the live log. */
function instrument(a: App) {
  const trace: string[] = []
  const commits = new Map<string, Heard>()
  for (const l of a.content.listeners) {
    const run = l.run
    l.run = (ctx, w, events) => {
      trace.push(l.name)
      let c = commits.get(w.transactionId)
      if (!c) commits.set(w.transactionId, (c = { tx: w.transactionId, ids: [...w.upserts.map((d) => d._id), ...w.deletes], kinds: [...new Set(w.kinds.values())], events: events.map((e) => `${e.op}:${e.doc._id}`).sort(), by: [] }))
      c.by.push(l.name)
      return run.call(l, ctx, w, events)
    }
  }
  const commit = a.store.commit
  a.store.commit = (d, w) => { trace.push('store:begin'); try { commit.call(a.store, d, w) } finally { trace.push('store:end') } }
  const bump = a.admin.bumpContentVersion
  a.admin.bumpContentVersion = (id) => { trace.push('content-version'); return bump.call(a.admin, id) }
  /** Run `fn`; returns the trace and the commits the listeners heard meanwhile. */
  const during = async (fn: () => unknown): Promise<{ trace: string[]; commits: Heard[] }> => {
    trace.length = 0
    commits.clear()
    await fn()
    return { trace: [...trace], commits: [...commits.values()] }
  }
  return { during, trace }
}

const { during, trace } = instrument(app)

/**
 * Run a write path and check its commits: each one reached every listener that should hear it, in order, and one of
 * them wrote `id` with exactly `events` (the published-document changes).
 */
async function reaches(fn: () => unknown, id: string, events: string[], what: string): Promise<Heard> {
  const { commits } = await during(fn)
  assert.ok(commits.length, `${what}: a commit was announced`)
  for (const c of commits) {
    assert.deepEqual(c.by, c.events.length ? LISTENERS : EVERY_COMMIT, `${what}: commit ${c.tx} (${c.ids.join(', ')}; ${c.events.join(', ') || 'no events'}) reached every listener, in order`)
  }
  const mine = commits.find((c) => c.ids.includes(id))
  assert.ok(mine, `${what}: a commit wrote ${id} (${commits.map((c) => c.ids.join(',')).join(' | ')})`)
  assert.deepEqual(mine.events, [...events].sort(), `${what}: events`)
  return mine
}

// ------------------------------------------------------------------------------------------------ the list and the order

test('the listener list: in-transaction listeners first, then every write, then published changes', () => {
  assert.deepEqual(app.content.listeners.map((l) => l.name), LISTENERS)
  assert.deepEqual(app.content.listeners.map((l) => [l.name, l.inTransaction, l.drafts]), [
    ['routes', true, true],
    ['webhooks', true, false],
    ['asset-webhooks', true, true],
    ['document-reviews', true, true],
    ['search', true, true],
    ['ai-run-writes', true, true],
    ...EVERY_WRITE.map((n) => [n, false, true]),
    ['cdn-purge', false, false],
    ['feeds-websub', false, false], // 0.99 (TES-557): WebSub pings (only with the feeds module on and a hub set)
  ])
  // A new listener goes to the end of its group, wherever it is added from.
  const off = [
    app.content.listen({ name: 't-published', drafts: false, inTransaction: false, run() {} }),
    app.content.listen({ name: 't-every', drafts: true, inTransaction: false, run() {} }),
    app.content.listen({ name: 't-inside', drafts: true, inTransaction: true, run() {} }),
  ]
  assert.deepEqual(app.content.listeners.map((l) => l.name), ['routes', 'webhooks', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 't-inside', ...EVERY_WRITE, 't-every', 'cdn-purge', 'feeds-websub', 't-published'])
  for (const f of off) f()
  assert.deepEqual(app.content.listeners.map((l) => l.name), LISTENERS)
})

test('the order of one commit: transaction, store, every-write listeners, content version, published-change listeners', async () => {
  // A draft: no published-document change, so neither the webhooks nor the CDN purge hear it, and public caches stay.
  let r = await during(async () => ok(await act([create('o1', 'post', { title: 'Order' })])))
  assert.deepEqual(r.trace, ['store:begin', 'routes', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 'store:end', ...EVERY_WRITE])
  // A publish of a public document: the webhooks are enqueued inside the store's commit.
  r = await during(async () => ok(await act([publish('o1')])))
  assert.deepEqual(r.trace, ['store:begin', 'routes', 'webhooks', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 'store:end', ...EVERY_WRITE, 'content-version', 'cdn-purge', 'feeds-websub'])
  // A publish of a private document: the same listeners (each decides what it does with it), the public version stays.
  r = await during(async () => ok(await act([create('o2', 'note', { title: 'Private' }), publish('o2')])))
  assert.deepEqual(r.trace, ['store:begin', 'routes', 'webhooks', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 'store:end', ...EVERY_WRITE, 'cdn-purge', 'feeds-websub'])
  // A server-managed write (an upload): every-write listeners, then the public version.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  r = await during(async () => ok(await call('POST', `${P}/assets/images/production`, { raw: png, headers: { 'content-type': 'image/png' } }), 201))
  assert.deepEqual(r.trace, ['store:begin', 'routes', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 'store:end', ...EVERY_WRITE, 'content-version'])
})

test('a caller\'s inTransaction runs after the in-transaction listeners, inside the store\'s commit', async () => {
  let inside: string[] = []
  const r = await during(() => {
    app.content.actions(owner(), [{ actionType: 'create', type: 'post', id: 'o3', attributes: { title: 'T' } }, { actionType: 'publish', id: 'o3' }], { inTransaction: () => { inside = [...trace] } })
  })
  assert.deepEqual(inside, ['store:begin', 'routes', 'webhooks', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes'])
  assert.deepEqual(r.trace.slice(0, 8), ['store:begin', 'routes', 'webhooks', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes', 'store:end'])
})

// ------------------------------------------------------------------------------------------------ every write path

test('actions and mutations', async () => {
  await reaches(async () => ok(await act([create('p1', 'post', { title: 'Hello' })])), 'drafts.p1', [], 'create')
  await reaches(async () => ok(await act([publish('p1')])), 'p1', ['published:p1'], 'publish')
  await reaches(async () => ok(await mutate([{ patch: { id: 'p1', set: { title: 'Hello again' } } }])), 'p1', ['published:p1'], 'a mutation of the published version')
  await reaches(async () => ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Draft edit' } } }])), 'drafts.p1', [], 'edit')
  await reaches(async () => ok(await act([{ actionType: 'sanity.action.document.unpublish', publishedId: 'p1' }])), 'p1', ['unpublished:p1'], 'unpublish')
  await reaches(async () => ok(await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.p1' }])), 'drafts.p1', [], 'discard')
  ok(await act([create('p2', 'post', { title: 'Second' }), publish('p2')]))
  await reaches(async () => ok(await act([{ actionType: 'sanity.action.document.delete', publishedId: 'p2' }])), 'p2', ['deleted:p2'], 'delete')
  await reaches(async () => ok(await act([create('n1', 'note', { title: 'Secret' }), publish('n1')])), 'n1', ['published:n1'], 'a private type')
})

test('the Trash, visibility, page trees and the pages that inherit', async () => {
  await reaches(async () => ok(await call('POST', `${P}/trash/production/restore`, { body: { ids: ['p2'] } })), 'p2', ['published:p2'], 'Trash restore')
  await reaches(async () => ok(await act([visibility('p2', 'private')])), 'p2', ['published:p2'], 'visibility')

  ok(await act([create('a', 'page', { title: 'A' }), publish('a'), create('b', 'page', { title: 'B' }), publish('b')]))
  await reaches(async () => ok(await call('POST', `${P}/tree/production/page/move`, { body: { id: 'b', parent: 'a' } })), 'b', ['published:b'], 'tree move')
  // The child page inherits in the same transaction: one commit, both pages.
  const c = await reaches(async () => ok(await act([visibility('a', 'private')])), 'a', ['published:a', 'published:b'], 'visibility of a parent page')
  assert.ok(c.ids.includes('b') && c.kinds.includes('visibility'))
  assert.equal(raw().get('b')?._inheritedVisibility, 'private')

  // The repair of inherited visibility (data that did not pass through the pipeline) is a commit like any other.
  const old = { ...raw().get('b')! }
  delete old._inheritedVisibility
  app.store.commit(ds(), { transactionId: 'legacy-1', author: 'test', upserts: [{ ...old, _rev: 'legacy-1' }], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 })
  const repaired = await reaches(() => { app.content.recheckInherited(pid); raw() }, 'b', ['published:b'], 'inherited visibility repair')
  assert.deepEqual(repaired.kinds, ['visibility'])
  assert.equal(raw().get('b')?._inheritedVisibility, 'private')
})

test('translations that follow their source are part of the same commit', async () => {
  ok(await act([create('art', 'article', { title: 'Article', code: 'A-1', _lang: 'en' }), publish('art')]))
  ok(await act([{ actionType: 'separe.action.document.translate', publishedId: 'art', lang: 'sk', attributes: { title: 'Clanok' } }]))
  const tr = [...raw().values()].find((d) => d._translationOf === 'art')!
  assert.ok(tr, 'the translation draft exists')
  const c = await reaches(async () => ok(await mutate([{ patch: { id: 'art', set: { code: 'A-2' } } }])), 'art', ['published:art'], 'translation sync')
  assert.ok(c.ids.includes(tr._id), `the translation ${tr._id} is written in the same transaction (${c.ids.join(', ')})`)
  assert.ok(c.kinds.includes('sync'))
  assert.equal(raw().get(tr._id)?.code, 'A-2')
})

test('schedules and releases', async () => {
  ok(await act([create('p3', 'post', { title: 'Scheduled' })]))
  ok(await call('POST', `${P}/schedules/production`, { body: { documentId: 'p3', action: 'publish', at: new Date(Date.now() + 60_000).toISOString() } }), 201)
  await reaches(() => { new ReleaseScheduler(app, { holder: 'commit-path-test', intervalMs: 60_000 }).tick(new Date(Date.now() + 120_000)) }, 'p3', ['published:p3'], 'a schedule')

  const rel = ok(await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring', releaseType: 'asap' } }])).releases[0].id
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p3', versionId: `versions.${rel}.p3`, patch: { set: { title: 'Spring title' } } }]))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', versionId: `versions.${rel}.n1`, patch: { set: { title: 'Spring note' } } }]))
  await reaches(async () => ok(await act([{ actionType: 'sanity.action.release.publish', releaseId: rel }])), 'p3', ['published:n1', 'published:p3'], 'a release')
})

test('imports, promotions and field migrations', async () => {
  const file = await documentsArchive([{ _id: 'imp1', _type: 'post', title: 'Imported' }] as never)
  await reaches(async () => ok(await call('POST', `${P}/import/production?as=published`, { raw: file as BodyInit, headers: { 'content-type': 'application/gzip' } }), 201), 'imp1', ['published:imp1'], 'document import')

  app.admin.createDataset(pid, 'staging', 'public')
  ok(await call('POST', `/v1/projects/${pid}/datasets/production/promote`, { body: { to: 'staging', createTarget: false } }))
  ok(await act([create('promoted', 'post', { title: 'From staging' }), publish('promoted')], 'staging'))
  await reaches(async () => ok(await call('POST', `/v1/projects/${pid}/datasets/staging/promote`, { body: { to: 'production' } })), 'promoted', ['published:promoted'], 'dataset promotion')

  app.schemas.setOwner(pid, 'live') // a schema deployed from code is migrated from code
  ok(await mutate([{ patch: { id: 'imp1', set: { views: 3 } } }]))
  await reaches(async () => ok(await call('POST', `/v1/projects/${pid}/migrate/rename-field`, { body: { type: 'post', from: 'views', to: 'viewCount' } })), 'imp1', ['published:imp1'], 'field migration')
})

test('server-managed writes: uploads and asset deletes', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  let asset = ''
  const up = await during(async () => { asset = ok(await call('POST', `${P}/assets/images/production`, { raw: png, headers: { 'content-type': 'image/png' } }), 201).document._id })
  const c = up.commits.find((x) => x.ids.includes(asset))
  assert.ok(c, 'the upload was announced')
  assert.deepEqual([c.by, c.events], [EVERY_COMMIT, []], 'asset documents never fire webhooks; every other listener hears the upload')
  await reaches(async () => ok(await mutate([{ delete: { id: asset } }])), asset, [], 'asset delete')
})

test('forms and Submissions', async () => {
  ok(await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'https://site.test' } }), 201)
  let id = ''
  // A submission is a new private document: the `submitted` webhook is enqueued by the caller's inTransaction, there
  // are no published-document events, and the public content version stays.
  const sub = await during(async () => { id = ok(await call('POST', `${P}/forms/production/lead`, { anonymous: true, body: { email: 'visitor@site.test' }, headers: { origin: 'https://site.test', 'x-forwarded-for': '203.0.113.9' } }), 201).id })
  assert.deepEqual(sub.commits.map((c) => [c.ids, c.kinds, c.events, c.by]), [[[id], ['submit'], [], EVERY_COMMIT]])
  assert.ok(!sub.trace.includes('content-version'))
  assert.equal((app.admin.db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE document_id = ? AND operation = ?').get(id, 'submitted') as { n: number }).n, 0, 'no webhook asked for it')

  await reaches(async () => ok(await call('PATCH', `${P}/forms/production/lead/submissions`, { body: { ids: [id], status: 'in_progress' } })), id, [`published:${id}`], 'submission status')
  await reaches(async () => ok(await call('POST', `${P}/forms/production/lead/submissions/delete`, { body: { ids: [id] } })), id, [`deleted:${id}`], 'submission erasure')
})

// ------------------------------------------------------------------------------------------------ quiet paths, failures

test('an import without notify is stored and announced to nobody but the route and search indexes and the passages', async () => {
  const docs = [...raw().values(), { _id: 'quiet1', _type: 'post', title: 'Quiet' } as unknown as Doc]
  const r = await during(() => { replaceDataset(app, project(), ds(), docs, { author: 'test', kind: 'import' }) })
  assert.equal(raw().get('quiet1')?.title, 'Quiet')
  // TES-432: the search index is data derived inside the server (CommitListener.quiet); nothing leaves the server.
  // TES-570: so is the route index. TES-763: and the passages. TES-584: and the document reviews. TES-982: and the CDN purge of files that turned private.
  assert.deepEqual(r.commits.map((c) => c.by), [['routes', 'document-reviews', 'search', 'cdn-purge-files', 'passages']])
  assert.deepEqual(r.trace.filter((x) => LISTENERS.includes(x)), ['routes', 'document-reviews', 'search', 'cdn-purge-files', 'passages'])
})

test('a throw inside the transaction rolls the write back; a throw after the commit is logged and nothing else', async (t) => {
  const errors = t.mock.method(console, 'error', () => {})
  let off = app.content.listen({ name: 't-veto', drafts: true, inTransaction: true, run() { throw new Error('veto') } })
  let r = await during(() => {
    assert.throws(() => app.content.actions(owner(), [{ actionType: 'create', type: 'post', id: 'veto1', attributes: { title: 'Never stored' } }]), /veto/)
  })
  off()
  assert.equal(raw().get('drafts.veto1'), undefined, 'rolled back')
  assert.deepEqual(r.commits.map((c) => c.by), [['routes', 'asset-webhooks', 'document-reviews', 'search', 'ai-run-writes']], 'only the in-transaction listeners before the veto ran (their writes rolled back with it); no listener after the commit heard about it')
  assert.equal(r.commits.length, 1)

  off = app.content.listen({ name: 't-broken', drafts: true, inTransaction: false, run() { throw new Error('broken listener') } })
  const later: string[] = []
  const off2 = app.content.listen({ name: 't-later', drafts: true, inTransaction: false, run: (_ctx, w) => { later.push(w.transactionId) } })
  r = await during(() => { app.content.actions(owner(), [{ actionType: 'create', type: 'post', id: 'kept1', attributes: { title: 'Stored' } }, { actionType: 'publish', id: 'kept1' }]) })
  off(); off2()
  assert.equal(raw().get('kept1')?.title, 'Stored')
  assert.equal(later.length, 1, 'the listeners after the broken one still run')
  assert.deepEqual(r.commits[0].by, LISTENERS)
  assert.equal(errors.mock.calls.length, 1)
  assert.match(String(errors.mock.calls[0].arguments[0]), /commit listener "t-broken" failed/)
})
