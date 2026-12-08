// TES-570: the route index follows writes instead of being rebuilt, and a sync reads and writes only what changed.
// Both must give exactly what a full rebuild gives: after series of random writes on a seeded generator (a failure
// names its seed and step, so it reproduces), the incremental index is compared with buildRouteIndex and the stored
// paths and automatic redirects of an incremental sync with those of a full sync from the same starting state.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRouteIndex, routingConfigs, type RouteDoc, type RouteIndex, type TypeLike, type RouteConflict } from '../src/i18n/permalinks.ts'
import { RouteEngine, type RouteChange } from '../src/i18n/route-engine.ts'
import { indexFor } from '../src/i18n/routeIndex.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

// ---------------------------------------------------------------- a seeded generator

function rng(seed: number) {
  let s = seed >>> 0
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const int = (n: number) => Math.floor(next() * n)
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]
  const chance = (p: number) => next() < p
  return { next, int, pick, chance }
}
type Rng = ReturnType<typeof rng>

// ---------------------------------------------------------------- the engine against buildRouteIndex

const lang = (id: string) => ({ id, tag: id, title: id, nativeName: id, enabled: true })
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })

/** Every input a URL reads: document-level translations in a page tree on two sites, localized slugs with fallbacks,
 * {category}/{yyyy} with a taxonomy (merged terms, parents), private documents, archives, app routes, a front page. */
const TYPES: TypeLike[] = [
  { name: 'page', type: 'document', i18n: 'document', siteScoped: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'parent', type: 'reference', to: [{ type: 'page' }] }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true }] },
  { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'publishedAt', type: 'datetime' },
    { name: 'topics', type: 'array', options: { primary: { field: 'primaryTopic' } } }, { name: 'primaryTopic', type: 'reference' }] },
  { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'parent', type: 'reference', to: [{ type: 'topic' }] }] },
  { name: 'memo', type: 'document', visibility: 'private', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
]

function settingsFor(r: Rng) {
  const frontPage = r.chance(0.5) ? 'p1' : undefined
  return {
    i18n: {
      languages: [lang('en'), lang('sk'), lang('de')], defaultLanguage: 'en', fallbacks: { de: ['sk'] },
      routing: { strategy: r.pick(['prefix-except-default', 'prefix', 'none', 'query'] as const), trailingSlash: r.pick(['never', 'always'] as const), untranslated: r.pick(['hide', 'fallback'] as const) },
      permalinks: {
        page: { pattern: '/{path}', parentField: 'parent', untranslated: 'fallback' },
        post: { pattern: '/blog/{slug}', localized: { sk: '/clanky/{slug}' }, archive: true },
        article: { pattern: r.chance(0.5) ? '/{category}/{yyyy}/{slug}' : '/news/{slug}', archive: true },
        topic: { pattern: '/t/{slug}' },
        memo: { pattern: '/blog/{slug}' },
      },
      ...(frontPage ? { frontPage } : {}),
      pathnames: { '/contact': { sk: '/kontakt' }, '/blog': '/blog', '/shop/{category}': '/shop/{category}' },
    },
    sites: [{ id: 'main', url: 'https://main.example' }, { id: 'shop', url: 'https://shop.example', i18n: { languages: ['en', 'de'], routing: { domains: { de: 'https://shop.de' } } } }],
  }
}

const SLUGS = ['a', 'b', 'c', 'about', 'team', 'A', 'contact', 'kontakt', 'x-y']
const IDS = { page: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'], post: ['q1', 'q2', 'q3', 'q4'], article: ['r1', 'r2', 'r3', 'r4', 'r5'], topic: ['t1', 't2', 't3'], memo: ['m1', 'm2'] }
const DATES = ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z', '2025-06-01']

/** A random published version of a document (or undefined: unpublished or deleted). */
function randomDoc(r: Rng, id: string, type: string, prev?: RouteDoc): RouteDoc | undefined {
  if (r.chance(0.12)) return undefined
  const d: RouteDoc = { ...(prev ?? {}), _id: id, _type: type, _createdAt: prev && r.chance(0.8) ? prev._createdAt : r.pick(DATES), _updatedAt: `2026-02-0${r.int(9) + 1}T00:00:00Z` }
  const what = r.int(6)
  if (type === 'page') {
    if (!prev || what === 0) d.slug = r.chance(0.9) ? slug(r.pick(SLUGS)) : undefined
    if (!prev || what === 1) d.parent = r.chance(0.6) ? ref(r.pick([...IDS.page, 'gone'])) : undefined
    if (!prev || what === 2) { d._lang = r.pick(['en', 'sk', 'de', undefined]); d._translationOf = r.chance(0.5) ? r.pick(IDS.page) : undefined }
    if (!prev || what === 3) d._sites = r.pick([['main'], ['shop'], ['main', 'shop'], undefined])
  } else if (type === 'post') {
    if (!prev || what === 0) d.slug = { en: slug(r.pick(SLUGS)), ...(r.chance(0.5) ? { sk: slug(r.pick(SLUGS)) } : {}), ...(r.chance(0.3) ? { de: slug(r.pick(SLUGS)) } : {}) }
    if (!prev || what === 1) d.title = { en: 'T', ...(r.chance(0.5) ? { sk: 'T' } : {}) }
  } else if (type === 'article') {
    if (!prev || what === 0) d.slug = slug(r.pick(SLUGS))
    if (!prev || what === 1) d.publishedAt = r.chance(0.9) ? r.pick(DATES) : undefined
    if (!prev || what === 2) d.topics = r.chance(0.8) ? [ref(r.pick([...IDS.topic, 'gone'])), ref(r.pick(IDS.topic))] : undefined
    if (!prev || what === 3) d.primaryTopic = r.chance(0.5) ? ref(r.pick(IDS.topic)) : undefined
  } else if (type === 'topic') {
    if (!prev || what === 0) d.slug = r.chance(0.9) ? slug(r.pick(SLUGS)) : undefined
    if (!prev || what === 1) d.parent = r.chance(0.5) ? ref(r.pick(IDS.topic)) : undefined
    if (!prev || what === 2) d.mergedInto = r.chance(0.3) ? ref(r.pick(IDS.topic)) : undefined
  } else {
    if (!prev || what === 0) d.slug = slug(r.pick(SLUGS))
    if (!prev || what === 1) d._private = r.chance(0.5)
  }
  return d
}

const entries = <K, V>(m: Map<K, V>) => [...m].sort(([a], [b]) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0))
/** Everything a reader of a RouteIndex can see. */
function assertSameIndex(a: RouteIndex, b: RouteIndex, what: string) {
  assert.deepEqual(a.rows, b.rows, `${what}: rows`)
  assert.deepEqual(a.conflicts, b.conflicts, `${what}: conflicts`)
  assert.deepEqual(a.problems, b.problems, `${what}: problems`)
  assert.deepEqual(entries(a.byKey), entries(b.byKey), `${what}: byKey`)
  assert.deepEqual(entries(a.byLowerKey), entries(b.byLowerKey), `${what}: byLowerKey`)
  assert.deepEqual(entries(a.byGroup), entries(b.byGroup), `${what}: byGroup`)
  assert.deepEqual(entries(a.groupOfDoc), entries(b.groupOfDoc), `${what}: groupOfDoc`)
  assert.deepEqual(entries(a.aliases), entries(b.aliases), `${what}: aliases`)
  assert.deepEqual([...a.types.keys()], [...b.types.keys()], `${what}: types`)
}

const conflictKey = (c: RouteConflict) => `${c.site}|${c.origin}|${c.path}|${c.id}|${c.conflictsWith.id}`

test('the route engine equals buildRouteIndex after random writes (trees, translations, categories, merges, sites)', () => {
  const keep = (d: RouteDoc) => !d._private
  let steps = 0
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed)
    const configs = routingConfigs(settingsFor(r) as never)
    const state = new Map<string, RouteDoc>()
    const typeOf = new Map<string, string>()
    for (const [type, ids] of Object.entries(IDS)) for (const id of ids) { typeOf.set(id, type); const d = randomDoc(r, id, type); if (d) state.set(id, d) }
    const reference = () => buildRouteIndex({ configs, types: TYPES, docs: [...state.values()].filter(keep) })
    const engine = RouteEngine.build({ configs, types: TYPES, docs: state.values(), source: (id) => state.get(id), keep })
    assertSameIndex(engine.index, reference(), `seed ${seed}, build`)
    for (let step = 1; step <= 60; step++) {
      steps++
      const what = `seed ${seed}, step ${step}`
      // One write: one to four documents (a release publishes several), sometimes the same document twice over steps.
      const changes = new Map<string, RouteChange>()
      const n = r.chance(0.25) ? 2 + r.int(3) : 1
      for (let i = 0; i < n; i++) {
        const id = r.pick([...typeOf.keys()])
        const before = state.get(id)
        changes.set(id, { before, after: randomDoc(r, id, typeOf.get(id)!, before) })
      }
      // checkWrite: the conflicts the write introduces, without changing anything.
      const before = reference()
      const next = new Map(state)
      for (const [id, c] of changes) { if (c.after) next.set(id, c.after); else next.delete(id) }
      const after = buildRouteIndex({ configs, types: TYPES, docs: [...next.values()].filter(keep) })
      const known = new Set(before.conflicts.map(conflictKey))
      assert.deepEqual(engine.newConflicts(changes), after.conflicts.filter((c) => !known.has(conflictKey(c))), `${what}: new conflicts`)
      assertSameIndex(engine.index, before, `${what}: unchanged by the check`)
      // The write.
      for (const [id, c] of changes) { if (c.after) state.set(id, c.after); else state.delete(id) }
      const moved = engine.apply(changes)
      const ref = reference()
      assertSameIndex(engine.index, ref, what)
      // Every path whose row changed is reported (the sync reads only those).
      for (const k of new Set([...before.byKey.keys(), ...ref.byKey.keys()])) {
        const a = before.byKey.get(k), b = ref.byKey.get(k)
        if (JSON.stringify(a) !== JSON.stringify(b)) assert.ok(moved.has(k), `${what}: ${k.replace(/\u0000/g, ' ')} changed but was not reported`)
      }
    }
  }
  assert.equal(steps, 2400)
})

// ---------------------------------------------------------------- the server: stored paths and redirects

const dir = mkdtempSync(join(tmpdir(), 'separe-route-sync-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-route-sync'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = {}
  if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}

const SERVER_SCHEMA = { types: [
  { name: 'page', type: 'document', fields: [
    { name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true },
    { name: 'parent', type: 'reference', to: [{ type: 'page' }], weak: true },
  ] },
  { name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
] }
const SERVER_I18N = {
  languages: [lang('en'), lang('sk')], defaultLanguage: 'en',
  routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
  permalinks: { page: { pattern: '/{path}', parentField: 'parent' }, post: { pattern: '/blog/{slug}', localized: { sk: '/clanky/{slug}' }, untranslated: 'fallback' } },
}

test('stored paths and automatic redirects: an incremental sync writes what a full sync writes (random writes, releases, drafts, imports)', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-route-sync', email: 'owner@route-sync.dev', password: 'password1234', projectName: 'Route sync' })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: SERVER_SCHEMA })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { settings: { preview: { url: 'https://example.com/api/draft?path={path}' } } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { i18n: SERVER_I18N })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/redirect-settings`, { auto: true })).status, 200)
  const api = `/p/${pid}/v1/data`
  const mutate = (mutations: unknown[]) => call('POST', `${api}/mutate/production`, { mutations })
  const actions = (list: unknown[]) => call('POST', `${api}/actions/production`, { actions: list })
  const project = () => app.project(pid)
  const ds = () => app.dataset(project(), 'production')
  const db = app.admin.db
  const paths = () => (db.prepare('SELECT * FROM route_paths WHERE project_id = ? AND dataset = ?').all(pid, ds().id) as Record<string, unknown>[])
  const redirects = () => (db.prepare('SELECT * FROM redirects WHERE project_id = ? AND dataset = ?').all(pid, ds().id) as Record<string, unknown>[])
  const comparable = (rows: Record<string, unknown>[], drop: string[]) => rows.map((x) => JSON.stringify(Object.entries(x).filter(([k]) => !drop.includes(k)).sort())).sort()
  const restore = (table: string, rows: Record<string, unknown>[]) => {
    db.prepare(`DELETE FROM ${table} WHERE project_id = ? AND dataset = ?`).run(pid, ds().id)
    for (const x of rows) {
      const cols = Object.keys(x)
      db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => x[c] as never))
    }
  }
  const ensureSynced = () => call('GET', `/p/${pid}/v1/routes/production/resolve?path=%2F`)
  const raw = () => app.store.load(ds())
  const reference = () => indexFor(project().settings, app.schemas.get(pid), app.content.view(ds(), 'published').all())

  const PAGES = ['home', 'about', 'team', 'jobs', 'faq']
  const POSTS = ['hello', 'news', 'tips']
  const WORDS = ['a', 'b', 'about', 'About', 'team', 'Team', 'hello', 'ahoj']
  const pageDoc = (r: Rng, id: string): RouteDoc => ({ _id: id, _type: 'page', title: { en: id }, slug: { en: slug(r.pick(WORDS)), ...(r.chance(0.6) ? { sk: slug(r.pick(WORDS)) } : {}) },
    ...(r.chance(0.6) ? { parent: ref(r.pick(PAGES.filter((p) => p !== id))) } : {}) })
  const postDoc = (r: Rng, id: string): RouteDoc => {
    const tr = r.chance(0.4)
    return { _id: tr ? `${id}--sk` : id, _type: 'post', title: id, slug: slug(r.pick(WORDS)), _lang: tr ? 'sk' : 'en', ...(tr ? { _translationOf: id } : {}) }
  }
  const { replaceDataset } = await import('../src/dataops/core.ts')

  let checked = 0, changed = 0, refused = 0
  const syncs = { ...app.routes.syncs }
  for (let seed = 1; seed <= 3; seed++) {
    const r = rng(1000 + seed)
    app.routes.sync(project(), ds(), { full: true })
    let S0 = paths(), R0 = redirects()
    for (let step = 1; step <= 45; step++) {
      const what = `seed ${1000 + seed}, step ${step}`
      const op = r.int(10)
      const before = reference()
      let wrote: { status: number; json: any } | undefined
      let candidate: RouteDoc | undefined
      if (op <= 2) { candidate = pageDoc(r, r.pick(PAGES)); wrote = await mutate([{ createOrReplace: candidate }]) }
      else if (op <= 4) { candidate = postDoc(r, r.pick(POSTS)); wrote = await mutate([{ createOrReplace: candidate }]) }
      else if (op === 5) { // unpublish: the published version becomes the draft (the document still exists)
        const id = r.pick([...PAGES, ...POSTS, ...POSTS.map((p) => `${p}--sk`)])
        if (raw().has(id)) wrote = await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: id }])
      } else if (op === 6) { // delete for good (published and draft): the document no longer exists
        const id = r.pick([...PAGES, ...POSTS.map((p) => `${p}--sk`)])
        wrote = await mutate([{ delete: { id } }, { delete: { id: `drafts.${id}` } }])
      } else if (op === 7) { // draft-only writes: a draft appears or goes; the next read syncs
        const id = r.pick([...PAGES, ...POSTS])
        wrote = raw().has(`drafts.${id}`) ? await mutate([{ delete: { id: `drafts.${id}` } }])
          : await mutate([{ createOrReplace: { ...(PAGES.includes(id) ? pageDoc(r, id) : postDoc(r, id)), _id: `drafts.${id}` } }])
      } else if (op === 8) { // a release publishes several documents in one commit
        const rel = (await actions([{ actionType: 'sanity.action.release.create', metadata: { title: `R${seed}-${step}`, releaseType: 'asap' } }])).json.releases[0].id
        for (const d of [pageDoc(r, r.pick(PAGES)), postDoc(r, r.pick(POSTS))]) {
          const { _id, ...doc } = d
          await actions([{ actionType: 'sanity.action.document.version.create', publishedId: _id, versionId: `versions.${rel}.${_id}`, document: doc }])
        }
        wrote = await actions([{ actionType: 'sanity.action.release.publish', releaseId: rel }])
      } else { // a quiet import (no checks, no sync until the next read): pre-existing URL conflicts come in this way
        const next = [...raw().values()].map((d) => (r.chance(0.3) && !d._id.startsWith('drafts.') ? { ...d, slug: d._type === 'page' ? { en: slug(r.pick(WORDS)) } : slug(r.pick(WORDS)) } : d))
        replaceDataset(app, project(), ds(), next as never, { author: 'test', kind: 'import' })
      }
      // checkWrite: a publish refused with path_conflict adds a URL conflict.
      if (candidate && wrote?.json?.error?.code === 'path_conflict') {
        refused++
        const after = indexFor(project().settings, app.schemas.get(pid), [...app.content.view(ds(), 'published').all().filter((d) => d._id !== candidate!._id),
          { ...candidate, _createdAt: raw().get(candidate._id)?._createdAt ?? '9999' } as never])
        const known = new Set(before.conflicts.map(conflictKey))
        assert.ok(after.conflicts.some((c) => !known.has(conflictKey(c))), `${what}: refused without a new conflict`)
      }
      await ensureSynced()
      assert.equal(app.routes.syncs.full, syncs.full + checked + (seed - 1) + 1, `${what}: only the checks below sync in full`)
      assert.deepEqual(app.routes.index(project(), ds()).rows, reference().rows, `${what}: index rows`)
      // The incremental result, then a full sync from the same starting point.
      const S1 = paths(), R1 = redirects()
      restore('route_paths', S0)
      restore('redirects', R0)
      app.routes.sync(project(), ds(), { full: true })
      const S2 = paths(), R2 = redirects()
      assert.deepEqual(comparable(S1, ['updated_at']), comparable(S2, ['updated_at']), `${what} (op ${op}): stored paths`)
      assert.deepEqual(comparable(R1, ['id', 'created_at', 'updated_at']), comparable(R2, ['id', 'created_at', 'updated_at']), `${what} (op ${op}): redirects`)
      if (JSON.stringify(comparable(S0, ['updated_at'])) !== JSON.stringify(comparable(S1, ['updated_at']))) changed++
      checked++
      S0 = S2; R0 = R2
    }
  }
  assert.equal(checked, 135)
  assert.ok(app.routes.syncs.changed - syncs.changed > 50, 'the writes synced incrementally')
  assert.ok(changed > 40 && refused > 3, `${changed} steps changed stored paths, ${refused} publishes were refused`)
  assert.ok(paths().some((p) => p.kind === 'previous') && redirects().some((x) => Number(x.auto) === 1), 'moves left previous paths and automatic redirects')
})
