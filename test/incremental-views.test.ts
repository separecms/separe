// TES-735: the dataset's views follow a commit instead of being built again on the first read after it. These tests
// run long seeded sequences of writes of every kind (drafts, edits, publishes, unpublishes, discards, deletes, ids
// deleted and created again, type changes, templates, per-document visibility, person mentions, linked views, several
// writes between two reads) and after each one compare every view the content service holds (raw, published, drafts,
// the public view, views without templates, a type-scoped reader's view) and queries that use the value, reference
// and word indexes with views built from scratch. Changes the views cannot follow exactly (a write rolled back, a bulk
// write, a dataset copied over) build them again, and anonymous readers never see private documents either way.
// TES-757: also carried now, and compared the same way: release views, the type-scoped reader's views and counts, the
// page tree, term hierarchies, translation groups and values kept with a view (ContentViews.memo).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { resolveAccess, expand } from '../src/auth/permissions.ts'
import { runActions } from '../src/releases/actions.ts'
import { viewAdvances } from '../src/content/views.ts'
import { indexBuildCount } from '../src/query/evaluate.ts'
import type { Ctx } from '../src/content/types.ts'
import type { DatasetView } from '../src/query/index.ts'
import { releases } from '../src/releases/service.ts'
import { treeService } from '../src/tree/service.ts'

const h = await securityHarness()
after(() => h.cleanup())
const app = h.app
const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'category', type: 'string' }, { name: 'featured', type: 'boolean' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] }, { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'page' }] }] },
    { name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', people: true }] }, { type: 'databaseView' }] },
  ] },
  { name: 'page', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'category', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'email', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [{ name: 'category', type: 'string' }] },
  { name: 'chapter', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'category', type: 'string' }] },
] } } })
assert.equal(r.status, 200, r.text)

const project = () => app.project(h.pid)
const ds = app.dataset(project(), 'production')
const owner = app.admin.userByEmail('owner@sec.test')!
const ownerCtx = (): Ctx => ({ project: project(), ds, access: resolveAccess({ kind: 'user', user: owner }, h.pid, () => 'owner') })
const anonCtx = (): Ctx => ({ project: project(), ds, access: resolveAccess({ kind: 'anonymous' }, h.pid, () => undefined) })
// A reader whose type scope names posts and authors only (C15): its views filter by canRead.
const scopedCtx = (): Ctx => ({ project: project(), ds, access: { principal: { kind: 'anonymous' }, projectId: h.pid, perms: expand(['content:read']), datasets: null, types: { read: ['post', 'author'], write: [] }, author: 'scoped' } as never })

/** Seeded randomness (mulberry32): the same sequence on every run. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TYPES = ['author', 'post', 'page', 'lead', 'topic', 'chapter', 'missing']
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo']
const QUERIES: [string, Record<string, unknown>][] = [
  ['*[_type == "post" && slug.current == $s]{_id, title, _originalId}', { s: 'post-3' }],
  ['*[_type == "post" && slug.current == $s]{_id, title}', { s: 'post-7' }],
  ['*[slug.current == $s]._id', { s: 'page-2' }],
  ['*[_type in ["post", "page"] && category == $c]._id', { c: 'b' }],
  ['*[_type == "post" && featured == true]._id', {}],
  ['*[_type == "post" && references($a)]._id', { a: 'author-1' }],
  ['*[references($a, $b)]._id', { a: 'post-2', b: 'author-2' }],
  ['*[_type == "post" && title match $w]._id', { w: 'bravo' }],
  ['*[_type == "post" && title match $w]._id', { w: 'ch*' }],
  ['*[_type == "post"] | order(title asc)[0...5]{_id, title, "author": author->name}', {}],
  ['{"posts": count(*[_type == "post"]), "pages": count(*[_type == "page"]), "all": count(*)}', {}],
  ['*[_type == "post"]{_id, body}', {}],
  // TES-757: term hierarchies and translation groups (carried with their views).
  ['separe::descendants("topic-0")', {}],
  ['separe::ancestors("topic-3")._id', {}],
  ['*[_type == "post"]{_id, "group": separe::translations(_id)._id}', {}],
  // TES-757: sorted indexes (ties keep the store's order; a full order and a page of it; a type changing in and out).
  ['*[_type == "post" && defined(slug.current)] | order(coalesce(category, "z") desc)[1...6]._id', {}],
  ['*[_type == "post"] | order(featured desc, lower(title) asc){_id, featured}', {}],
  ['*[_type == "page" && category != "a"] | order(category asc)[0]._id', {}],
]

/** Everything a reader of `v` can observe, as JSON (values, order, ids). */
function observe(v: DatasetView, ids: string[]) {
  return JSON.stringify({ all: v.all(), types: TYPES.map((t) => v.byType(t)), ids: ids.map((id) => v.byId(id) ?? null) })
}

const content = app.content
function snapshot(ids: string[]) {
  const out: Record<string, string> = {}
  const readers: [string, () => Ctx][] = [['owner', ownerCtx], ['anon', anonCtx], ['scoped', scopedCtx]]
  for (const [who, ctx] of readers) {
    for (const p of (who === 'owner' ? ['raw', 'published', 'drafts'] : who === 'scoped' ? ['drafts'] : ['published']) as ('raw' | 'published' | 'drafts')[]) {
      out[`${who}:${p}`] = observe(content.viewFor(ctx(), p), ids)
      if (who === 'owner') out[`${who}:${p}:templates`] = observe(content.viewFor(ctx(), p, { templates: true }), ids)
      out[`${who}:${p}:counts`] = JSON.stringify(content.typeCountsFor(ctx(), p))
      for (const [i, [q, params]] of QUERIES.entries()) out[`${who}:${p}:q${i}`] = JSON.stringify(content.query(ctx(), q, params, p).result)
      out[`${who}:${p}:memo`] = JSON.stringify(titled(ctx(), p))
    }
    // TES-010 / TES-757: release views, over published and over drafts.
    for (const p of (who === 'anon' ? [] : who === 'scoped' ? ['release:rel1,drafts'] : ['release:rel1', 'release:rel1,drafts']) as ('release:rel1')[]) {
      out[`${who}:${p}`] = observe(content.viewFor(ctx(), p), ids)
      out[`${who}:${p}:counts`] = JSON.stringify(content.typeCountsFor(ctx(), p))
      for (const [i, [q, params]] of [...QUERIES.slice(0, 7), ...QUERIES.slice(-3)].entries()) out[`${who}:${p}:q${i}`] = JSON.stringify(content.query(ctx(), q, params, p).result)
    }
  }
  // TES-757: the page tree (memoized per view and type).
  out.tree = JSON.stringify(treeService(app).tree(ownerCtx(), 'chapter'))
  out.treePublished = JSON.stringify(treeService(app).tree(ownerCtx(), 'chapter', { perspective: 'published' }))
  out.referrers = JSON.stringify(['author-1', 'author-2', 'post-2', 'page-1'].map((id) => content.referrers(ds, id).sort()))
  out.templates = JSON.stringify([...content.templateTypes(ds)].sort())
  return out
}

/**
 * TES-757: a value kept with a view (ContentViews.memo), updated from the ids the views report changed: the ids of the
 * documents whose title holds "alpha". Compared with the value computed from scratch on fresh views.
 */
function titled(ctx: Ctx, p: 'raw' | 'published' | 'drafts'): string[] {
  const has = (d: unknown) => { const t = (d as { title?: unknown } | undefined)?.title; return typeof t === 'string' && t.includes('alpha') }
  return content.memo<string[]>(ctx, p, 'test:alpha', (prev) => {
    const v = content.viewFor(ctx, p)
    if (!prev) return v.all().filter(has).map((d) => d._id).sort()
    const out = new Set(prev.value)
    for (const id of prev.changed) { if (has(v.byId(id))) out.add(id); else out.delete(id) }
    return [...out].sort()
  })
}

/** The views as the content service holds them, and as it builds them from scratch: equal, entry by entry. */
function assertSame(label: string) {
  const ids = [...app.store.load(ds).keys()].flatMap((id) => [id, id.replace(/^drafts\./, '')])
  const incremental = snapshot(ids)
  const fresh = content.withFreshViews(ds, () => snapshot(ids))
  for (const k of Object.keys(fresh)) assert.equal(incremental[k], fresh[k], `${label}: ${k}`)
  // C15 / WS-I: whatever the path, anonymous readers never see private documents.
  for (const d of content.viewFor(anonCtx(), 'published').all()) {
    assert.notEqual(d._type, 'lead', `${label}: a private type in the public view`)
    assert.notEqual(d._visibility, 'private', `${label}: a private page in the public view`)
    assert.notEqual(d._template, true, `${label}: a template in the public view`)
    assert.ok(!JSON.stringify(d).includes(`"user":"${owner.id}"`), `${label}: a person id in the public view`)
    assert.ok(!JSON.stringify(d).includes('databaseView'), `${label}: a linked view in the public view`)
  }
}

const mutate = (mutations: unknown[]) => content.mutate(ownerCtx(), mutations as never, { strict: false })
const act = (actions: unknown[]) => runActions(app, ownerCtx() as never, actions, { strict: false })

/** One random write of any kind (or a few in one transaction); writes the pipeline refuses change nothing. */
function randomWrite(rand: () => number, step: number) {
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
  const n = (k: number) => Math.floor(rand() * k)
  const kind = pick(['draft', 'draft', 'edit', 'publish', 'publish', 'replace', 'unpublish', 'discard', 'delete', 'recreate', 'visibility', 'type', 'batch', 'template'])
  // Mostly a document that exists in the state the write needs (a draft to publish, a published one to unpublish).
  const raw = app.store.load(ds)
  const wants = kind === 'publish' || kind === 'edit' || kind === 'discard' ? (k: string) => k.startsWith('drafts.') : kind === 'unpublish' || kind === 'visibility' ? (k: string) => !k.startsWith('drafts.') : null
  const existing = wants ? [...raw.keys()].filter((k) => wants(k) && !k.includes('tpl-')).map((k) => k.replace(/^drafts\./, '')) : []
  let type = pick(['post', 'post', 'post', 'page', 'author', 'lead', 'topic', 'chapter'])
  let id = `${type}-${n(type === 'author' ? 4 : 10)}`
  if (existing.length && rand() < 0.85) { id = pick(existing); type = (raw.get(id) ?? raw.get(`drafts.${id}`))!._type }
  // Slugs are unique per type: the document's own id.
  const body = (forId = id): Record<string, unknown> => {
    const base: Record<string, unknown> = { title: `${pick(WORDS)} ${pick(WORDS)} ${step}`, slug: { _type: 'slug', current: forId }, category: pick(['a', 'b', 'c']) }
    if (type === 'author') return { name: `Author ${step}` }
    // TES-757: hierarchies (a parent of the same type, sometimes missing) and translation groups.
    if ((type === 'topic' || type === 'chapter') && rand() < 0.7) base.parent = { _type: 'reference', _ref: `${type}-${n(10)}`, _weak: true }
    if (type === 'chapter' && rand() < 0.5) base.order = n(5)
    if (type === 'post' && rand() < 0.3) base._lang = pick(['en', 'sk'])
    if (type === 'post' && rand() < 0.2) base._translationOf = `post-${n(10)}`
    if (type === 'post') {
      base.featured = rand() < 0.5
      // Weak references: a target that does not exist (yet) is no validation error.
      if (rand() < 0.7) base.author = { _type: 'reference', _ref: `author-${n(4)}`, _weak: true }
      if (rand() < 0.4) base.related = [{ _type: 'reference', _key: 'r1', _ref: pick(['post-2', 'page-1', 'post-5']), _weak: true }]
      if (rand() < 0.3) base.body = [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Hi ', marks: [] }, { _type: 'mention', _key: 'm1', user: owner.id }] }]
      if (rand() < 0.2) base.body = [...(base.body as unknown[] ?? []), { _type: 'databaseView', _key: 'v1', view: 'view-1' }]
    }
    if (rand() < 0.1) base._template = true
    return base
  }
  try {
    switch (kind) {
      case 'draft': mutate([{ createOrReplace: { _id: `drafts.${id}`, _type: type, ...body() } }]); break
      case 'edit': mutate([{ patch: { id: `drafts.${id}`, set: { title: `${pick(WORDS)} edit ${step}` } } }]); break
      case 'publish': act([{ actionType: 'sanity.action.document.publish', publishedId: id }]); break
      case 'replace': mutate([{ createOrReplace: { _id: id, _type: type, ...body() } }]); break
      case 'unpublish': act([{ actionType: 'sanity.action.document.unpublish', publishedId: id }]); break
      case 'discard': act([{ actionType: 'sanity.action.document.discard', draftId: `drafts.${id}` }]); break
      case 'delete': mutate([{ delete: { id } }, { delete: { id: `drafts.${id}` } }]); break
      // Deleted and created again in separate writes: the id moves to the end of the store's order.
      case 'recreate': mutate([{ delete: { id } }]); mutate([{ create: { _id: id, _type: type, ...body() } }]); break
      case 'visibility': if (type === 'page') act([{ actionType: 'separe.action.document.visibility', publishedId: id, visibility: pick(['private', 'public', null]) }]); break
      // The same id with another type (the views must move it between type lists).
      case 'type': mutate([{ createOrReplace: { _id: id, _type: type === 'post' ? 'page' : 'post', title: `Moved ${step}`, slug: { _type: 'slug', current: `moved-${id}` } } }]); break
      case 'batch': { const x = `${type}-${n(10)}x`; mutate([
        { createOrReplace: { _id: `drafts.${id}`, _type: type, ...body() } },
        { createOrReplace: { _id: x, _type: type, ...body(x) } },
        { delete: { id: `${type}-${n(10)}x` } },
      ]); break }
      // Templates come and go: a type gains its first template or loses its last (the views that hide them are built again).
      case 'template': {
        const t = `tpl-${n(3)}`, x = rand()
        if (x < 0.3) mutate([0, 1, 2].flatMap((k) => [{ delete: { id: `tpl-${k}` } }, { delete: { id: `drafts.tpl-${k}` } }]))
        else { mutate([{ createOrReplace: { _id: `drafts.${t}`, _type: 'post', _template: x < 0.8, title: 'Template', slug: { _type: 'slug', current: t } } }]); if (rand() < 0.7) act([{ actionType: 'sanity.action.document.publish', publishedId: t }]) }
        break
      }
    }
  } catch { /* refused by the pipeline (a missing document, validation, a type change): nothing written */ }
}

test('a long random sequence of writes: after each one every held view equals one built from scratch', () => {
  const rand = rng(735)
  // Some content, then the views and their indexes (each query twice: value indexes are built on their second use).
  for (let i = 0; i < 40; i++) randomWrite(rand, i)
  // TES-757: a release that changes, adds and unpublishes documents (its views follow writes of other documents).
  const rel = releases(app)
  rel.create(ownerCtx(), { id: 'rel1', title: 'Release' })
  const live = [...app.store.load(ds).values()].filter((d) => !d._id.startsWith('drafts.') && (d._type === 'post' || d._type === 'page'))
  for (const d of live.slice(0, 3)) rel.putVersion(ownerCtx(), 'rel1', d._id, { patch: { set: { title: `alpha release ${d._id}` } } })
  if (live[3]) rel.putVersion(ownerCtx(), 'rel1', live[3]._id, { action: 'unpublish' })
  rel.putVersion(ownerCtx(), 'rel1', 'post-only-in-release', { type: 'post', document: { title: 'alpha new in the release', slug: { _type: 'slug', current: 'post-only-in-release' } } })
  for (let k = 0; k < 2; k++) assertSame('warm-up')
  const before = { ...viewAdvances }
  let writes = 0
  for (let step = 0; step < 400; step++) {
    const g = app.store.generation(ds)
    const held = content.view(ds, 'drafts')
    randomWrite(rand, step)
    if (app.store.generation(ds) !== g) writes++
    // A caller that still holds a view of the last generation reads through it after the write (its lists are stale,
    // its lookups by id read the store): the next generation's views stay exact.
    if (step % 5 === 0) for (const id of app.store.load(ds).keys()) held.byId(id.replace(/^drafts\./, ''))
    // Several writes between two reads now and then: the views follow all of them at once.
    if (step % 17 === 0) { randomWrite(rand, step + 1000); randomWrite(rand, step + 2000) }
    assertSame(`step ${step}`)
  }
  assert.ok(writes > 250, `most steps wrote something (${writes})`)
  assert.ok(viewAdvances.advanced - before.advanced >= writes, `the views followed the writes (${viewAdvances.advanced - before.advanced} advances)`)
  assert.equal(viewAdvances.rebuilt, before.rebuilt, 'no write of the sequence made the views build again')
})

test('a write does not cost the next reads their value indexes', () => {
  const q = '*[_type == "post" && slug.current == $s]._id'
  for (let i = 0; i < 3; i++) content.query(anonCtx(), q, { s: 'post-1' }, 'published')
  mutate([{ createOrReplace: { _id: 'post-1', _type: 'post', title: 'One', slug: { _type: 'slug', current: 'post-1' } } }])
  const builds = indexBuildCount()
  assert.deepEqual(content.query(anonCtx(), q, { s: 'post-1' }, 'published').result, ['post-1'])
  assert.deepEqual(content.query(anonCtx(), q, { s: 'post-2' }, 'published').result, content.withFreshViews(ds, () => content.query(anonCtx(), q, { s: 'post-2' }, 'published').result))
  assert.equal(indexBuildCount(), builds, 'the index was carried, not built again')
})

test('TES-757: a reader with a type scope and a release perspective keep their views and indexes over a write', () => {
  const q = '*[_type == "post" && slug.current == $s]._id'
  const readers: [string, () => Ctx, 'drafts' | 'release:rel1'][] = [['scoped', scopedCtx, 'drafts'], ['owner', ownerCtx, 'release:rel1'], ['scoped', scopedCtx, 'release:rel1,drafts' as never]]
  for (const [who, ctx, p] of readers) {
    for (let i = 0; i < 3; i++) content.query(ctx(), q, { s: 'post-1' }, p)
    content.typeCountsFor(ctx(), p)
    const before = { ...viewAdvances }
    // A document neither the release nor the scope's private files involve.
    mutate([{ createOrReplace: { _id: 'author-3', _type: 'author', name: `Author ${who} ${p}` } }])
    const builds = indexBuildCount()
    const got = content.query(ctx(), q, { s: 'post-2' }, p).result
    assert.equal(indexBuildCount(), builds, `${who} ${p}: the index was carried, not built again`)
    assert.equal(viewAdvances.rebuilt, before.rebuilt, `${who} ${p}: the views followed the write`)
    assert.deepEqual(got, content.withFreshViews(ds, () => content.query(ctx(), q, { s: 'post-2' }, p).result))
    assert.deepEqual(content.typeCountsFor(ctx(), p), content.withFreshViews(ds, () => content.typeCountsFor(ctx(), p)))
  }
})

test('TES-757: a query that sorts a whole type keeps its sorted index over a write', () => {
  const q = '*[_type == "post" && defined(title)] | order(lower(title) desc, _id asc)[0...3]._id'
  content.query(ownerCtx(), q, {}, 'drafts')
  const b0 = indexBuildCount()
  content.query(ownerCtx(), q, {}, 'drafts')
  assert.equal(indexBuildCount(), b0 + 1, 'built on the second use')
  mutate([{ createOrReplace: { _id: 'drafts.post-zz', _type: 'post', title: 'Zzz on top', slug: { _type: 'slug', current: 'post-zz' } } }])
  const b1 = indexBuildCount()
  const got = content.query(ownerCtx(), q, {}, 'drafts').result as string[]
  assert.equal(indexBuildCount(), b1, 'carried, not built again')
  assert.equal(got[0], 'post-zz')
  assert.deepEqual(got, content.withFreshViews(ds, () => content.query(ownerCtx(), q, {}, 'drafts').result))
  // A sort key that reads more than the document (a reference) never uses an index.
  const deref = '*[_type == "post"] | order(author->name asc)[0...3]._id'
  for (let i = 0; i < 3; i++) content.query(ownerCtx(), deref, {}, 'drafts')
  assert.equal(indexBuildCount(), b1)
})

test('changes the views cannot follow build them again: a rolled-back write, a bulk write, a dataset copied over', () => {
  content.viewFor(anonCtx(), 'published').all()
  // A write whose transaction fails after the mirror took it (an in-transaction listener throws): restored, not followed.
  let fail = true
  const stop = content.listen({ name: 'test-fail', inTransaction: true, drafts: true, quiet: true, run: () => { if (fail) throw new Error('outbox down') } } as never)
  assert.throws(() => mutate([{ createOrReplace: { _id: 'post-rolled-back', _type: 'post', title: 'Never' } }]))
  fail = false
  stop()
  let rebuilt = viewAdvances.rebuilt
  assertSame('after a rolled-back write')
  assert.ok(viewAdvances.rebuilt > rebuilt, 'built again')
  assert.equal(content.viewFor(ownerCtx(), 'raw').byId('post-rolled-back'), undefined)

  // A bulk write (more than a quarter of the dataset).
  const size = app.store.load(ds).size
  content.viewFor(anonCtx(), 'published').all()
  rebuilt = viewAdvances.rebuilt
  mutate(Array.from({ length: Math.max(70, size) }, (_, i) => ({ createOrReplace: { _id: `bulk-${i}`, _type: 'post', title: `Bulk ${i}`, slug: { _type: 'slug', current: `bulk-${i}` } } })))
  assertSame('after a bulk write')
  assert.ok(viewAdvances.rebuilt > rebuilt, 'built again')

  // Another dataset copied over this one (the store reloads the mirror).
  const other = app.admin.createDataset(h.pid, 'staging', 'public')
  content.viewFor(anonCtx(), 'published').all()
  rebuilt = viewAdvances.rebuilt
  const target = app.dataset(project(), 'production')
  app.store.copyDataset(other, target)
  assertSame('after a copy')
  assert.ok(viewAdvances.rebuilt > rebuilt, 'built again')
})
