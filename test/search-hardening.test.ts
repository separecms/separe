// TES-432: the search index under pressure, on the engine of the run (`npm test`: SQLite; `npm run test:pg`: Postgres).
// What the reviews of the first version found, each as a test:
//  - leaks: the vocabulary as an existence oracle and erased words kept in it, counts and private type names while a
//    large write or a schema change is being indexed, stale text in highlights, the status route outside the caller's
//    datasets, form submissions in the index, the anonymous limiter per /64, Unicode that broke a Postgres query,
//    a huge page, long input, the anonymous count and facet caps, the shared GROQ budget, `visibility: "public"`;
//  - correctness: words of every script found as typed and folded, a bulk write that keeps `_rev`, the index state
//    after an import, no empty window while a dataset is rebuilt, a schema change that does not touch search, a rebuild
//    from another process, a large vocabulary, `indexing` and `truncated` in the desk, the event loop during a
//    catch-up, ranking with several datasets, an index error during a write, rebuild back-off, prefixes and stems.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { search, BULK_WRITE, SYNC_REBUILD_LIMIT, MERGE_AFTER_WRITES, MERGE_QUIET_MS, TOTAL_CAP } from '../src/search/service.ts'
import { searchLimitKey } from '../src/server/routes/search.ts'
import { fold, words } from '../src/search/text.ts'
import { replaceDataset } from '../src/dataops/core.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const PG = process.env.SEPARE_TEST_DB === 'postgres'
const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const S = `${P}/search/production`
const app = h.app
const project = () => app.project(h.pid)
const ds = () => app.dataset(project(), 'production')
const svc = search(app)
const db = app.admin.db as unknown as { prepare(sql: string): { all(...p: unknown[]): any[]; get(...p: unknown[]): any } }

const TYPES = [
  { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'excerpt', type: 'text' }] },
  { name: 'memo', type: 'document', title: 'Secret Memo Type', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'text' }] },
  { name: 'note', type: 'document', title: 'Hidden Handbook', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', title: 'Lead', visibility: 'private', form: { enabled: true }, fields: [{ name: 'name', type: 'string' }, { name: 'message', type: 'text' }] },
]
const deploy = async (types: unknown[]) => { const r = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types } } }); assert.equal(r.status, 200, r.text) }
const mutate = async (mutations: unknown[]) => { const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations } }); assert.equal(r.status, 200, r.text); return r.json }
const find = async (q: Record<string, unknown>, opts: { token?: string; anonymous?: boolean } = {}) => {
  const r = await h.call('POST', S, { body: q, ...opts })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const anon = (q: Record<string, unknown>) => find(q, { anonymous: true })
const terms = (list: string[]): string[] => db.prepare(`SELECT term FROM search_terms WHERE term IN (${list.map(() => '?').join(', ')})`).all(...list).map((r) => r.term).sort()
const importDocs = async (docs: unknown[], keep: (d: { _id: string }) => boolean = () => true) => {
  replaceDataset(app, project(), ds(), [...[...app.store.load(ds()).values()].filter(keep), ...docs] as never, { author: 'test', kind: 'import' })
  await svc.idle(ds())
}

test('setup', async () => {
  await deploy(TYPES)
  await mutate([
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'Project overview', excerpt: 'public words about the harbour' } },
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Projectxenon acquisition', text: 'confidential' } },
    { create: { _id: 'drafts.p2', _type: 'post', title: 'Projectquasar unannounced' } },
  ])
})

// ------------------------------------------------------------------------------------------------ leaks

test('S1 the vocabulary is no existence oracle: a private or draft-only word answers like a word nobody wrote', async () => {
  const shape = (r: any) => JSON.stringify([r.matched, r.total, (r.corrections ?? []).map((c: any) => c.matches), r.hits.map((x: any) => x.id)])
  const none = shape(await anon({ q: 'projectz' }))
  assert.equal(shape(await anon({ q: 'projectx' })), none, 'a prefix of a word of a private type')
  assert.equal(shape(await anon({ q: 'projectxe' })), none)
  assert.equal(shape(await anon({ q: 'projectq' })), none, 'a prefix of a word only a draft has')
  // Typo candidates of callers who do not read everything come from published, public words only.
  assert.equal((await anon({ q: 'projectxenonn' })).matched, 'none')
  assert.equal((await find({ q: 'projectxenonn', perspective: 'drafts' })).matched, 'typos', 'the owner reads everything: corrected')
  const counts = db.prepare("SELECT term, total, public FROM search_terms WHERE term IN ('projectxenon', 'projectquasar', 'overview')").all()
    .map((r) => [r.term, Number(r.total), Number(r.public)]).sort()
  assert.deepEqual(counts, [['overview', 1, 1], ['projectquasar', 1, 0], ['projectxenon', 1, 0]])
})

test('S1 deleted and erased words leave the vocabulary, the rows and (SQLite) the FTS shadow tables', async () => {
  await mutate([{ delete: { id: 'drafts.p2' } }])
  assert.deepEqual(terms(['projectquasar', 'unannounced']), [])
  await mutate([{ createOrReplace: { _id: 'gdpr1', _type: 'post', title: 'Zebulonquist Hargreavesson', excerpt: 'lives at Quimbleton Lane' } }])
  await mutate([{ patch: { id: 'gdpr1', set: { excerpt: 'lives at Quimbleton Lane, Fernwhistle' } } }])
  assert.deepEqual(terms(['fernwhistle', 'quimbleton', 'zebulonquist']), ['fernwhistle', 'quimbleton', 'zebulonquist'])
  assert.equal(Number(db.prepare("SELECT total FROM search_terms WHERE term = 'quimbleton'").get().total), 1, 'an edit does not count a word twice')
  await mutate([{ delete: { id: 'gdpr1' } }])
  const purge = await h.call('POST', `${P}/trash/production/purge`, { body: { id: 'gdpr1' } })
  assert.equal(purge.status, 200, purge.text)
  assert.deepEqual(terms(['fernwhistle', 'hargreavesson', 'quimbleton', 'zebulonquist']), [])
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM search_docs WHERE id IN ('gdpr1', 'drafts.gdpr1')").get().n), 0)
  await svc.idle(ds())
  if (!PG) {
    const raw = (t: string) => db.prepare(`SELECT block FROM ${t}`).all().map((r) => Buffer.from(r.block).toString('latin1')).join('')
    assert.ok(!raw('search_fts_data').includes('zebulonquist'), 'optimized after the purge: no tombstoned token is left')
    assert.ok(!raw('search_grams_data').includes('ebulonquis'))
  }
})

test('S1 form submissions are not indexed; the desk still searches them through its own path', async () => {
  await mutate([{ createOrReplace: { _id: 'lead1', _type: 'lead', name: 'Wilhelmina Quarterstaff', message: 'please call me back' } }])
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM search_docs WHERE type = 'lead'").get().n), 0)
  assert.deepEqual(terms(['quarterstaff', 'wilhelmina']), [])
  assert.equal((await find({ q: 'quarterstaff', perspective: 'drafts' })).total, 0)
  const desk = await h.call('POST', `${V}/datasets/production/views/default.lead.table/rows`, { body: { search: 'quarterst' } })
  assert.equal(desk.status, 200, desk.text)
  assert.deepEqual(desk.json.rows.map((r: { _id: string }) => r._id), ['lead1'])
})

test('S2 a large visibility change: counts and facets never count the documents that became private', async () => {
  await mutate([{ createOrReplace: { _id: 'bw0', _type: 'post', title: 'bulkword public post' } }])
  const n = BULK_WRITE + 100
  await mutate(Array.from({ length: n }, (_, i) => ({ createOrReplace: { _id: `n${i}`, _type: 'note', title: `bulkword note ${i}` } })))
  await svc.idle(ds())
  assert.equal((await anon({ q: 'bulkword' })).total, n + 1)
  const ar = await h.call('POST', `${P}/data/actions/production`, { body: { actions: Array.from({ length: n }, (_, i) => ({ actionType: 'separe.action.document.visibility', publishedId: `n${i}`, visibility: 'private' })) } })
  assert.equal(ar.status, 200, ar.text)
  const r = await anon({ q: 'bulkword', facets: ['type'], pageSize: 5 })
  assert.equal(r.total, 1, JSON.stringify({ total: r.total, indexing: r.indexing }))
  assert.deepEqual(r.hits.map((x: { id: string }) => x.id), ['bw0'])
  assert.ok(!JSON.stringify(r.facets).includes('Hidden Handbook'), JSON.stringify(r.facets))
  await svc.idle(ds())
  assert.equal((await anon({ q: 'bulkword' })).total, 1)
})

test('S2 a large write is searchable at once; until it is indexed, highlights never show the old text', async () => {
  const n = BULK_WRITE + 50
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `hl-${i}`, _type: 'post', title: `Ancient mollusc ${i}`, excerpt: 'the original paragraph' })))
  replaceDataset(app, project(), ds(), [...app.store.load(ds()).values()].map((d) => (d._id.startsWith('hl-') ? { ...d, excerpt: 'a rewritten paragraph', _rev: `${d._rev}x` } : d)) as never, { author: 'test', kind: 'import' })
  const r = await find({ q: 'mollusc', pageSize: 3 })
  assert.equal(r.total, n, 'the documents stay found while their text is indexed')
  for (const hit of r.hits) assert.ok(!JSON.stringify(hit.highlights).includes('original'), JSON.stringify(hit.highlights))
  await svc.idle(ds())
  assert.equal((await find({ q: 'original' })).total, 0)
  assert.equal((await find({ q: 'rewritten' })).total, n)
})

test('S2 a schema change that makes a type private hides it before the rebuild has run', async () => {
  const n = SYNC_REBUILD_LIMIT + 100
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `z${i}`, _type: 'note', title: `zebraword ${i}` })))
  assert.equal((await anon({ q: 'zebraword' })).total, n)
  await deploy(TYPES.map((t) => (t.name === 'note' ? { ...t, perDocumentVisibility: undefined, visibility: 'private' } : t)))
  const r = await anon({ q: 'zebraword', facets: ['type'] })
  assert.equal(r.total, 0, JSON.stringify({ total: r.total, indexing: r.indexing }))
  assert.ok(!JSON.stringify(r).includes('Hidden Handbook'))
  // The rows' facts changed before the rebuild started (not only the answer's re-check through the view).
  const notes = db.prepare("SELECT MIN(private) AS low, COUNT(*) AS n FROM search_docs WHERE dataset_id = ? AND type = 'note' AND id LIKE 'z%'").get(ds().id)
  assert.deepEqual([Number(notes.low), Number(notes.n)], [1, n])
  await svc.idle(ds())
  await deploy(TYPES)
  await svc.idle(ds())
  await importDocs([], (d) => !/^(z\d|hl-|n\d)/.test(d._id))
})

test('S2 the signature holds the visibility rules of a type (tree and taxonomy)', async () => {
  const { indexSignature } = await import('../src/search/extract.ts')
  const { SchemaIndex } = await import('../src/schema/builtins.ts')
  const sig = (extra: Record<string, unknown>) => indexSignature({ schema: new SchemaIndex({ types: [{ name: 'page', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }], ...extra }] } as never), languages: ['en'], defaultLanguage: 'en' }, 'sqlite')
  assert.notEqual(sig({}), sig({ tree: { maxDepth: 3 } }))
  assert.notEqual(sig({ tree: { maxDepth: 3 } }), sig({ tree: { maxDepth: 3 }, taxonomy: { hierarchical: true } }))
})

test('S5 the status route: the caller\'s datasets only; counts for callers who read everything; no database errors for non-admins', async () => {
  assert.equal((await h.call('POST', `${V}/datasets`, { body: { name: 'secret-board', visibility: 'private' } })).status, 201)
  const scoped = await h.token(['content:read'], { datasets: ['production'], types: { read: ['post'], write: null } })
  const st = await h.call('GET', `${V}/search/status`, { token: scoped })
  assert.equal(st.status, 200, st.text)
  assert.deepEqual(st.json.datasets.map((d: { dataset: string }) => d.dataset), ['production'])
  assert.equal(st.json.datasets[0].documents, undefined, 'a type-scoped token gets no counts')
  assert.equal(st.json.features.degraded, undefined)
  const owner = await h.call('GET', `${V}/search/status`)
  assert.ok(owner.json.datasets.some((d: { dataset: string }) => d.dataset === 'secret-board'))
  assert.equal(typeof owner.json.datasets.find((d: { dataset: string }) => d.dataset === 'production').documents, 'number')
})

test('S3 the anonymous limiter counts an IPv6 /64 as one address', () => {
  assert.equal(searchLimitKey('2001:db8:1:2::1'), searchLimitKey('2001:db8:1:2:ffff::9'))
  assert.notEqual(searchLimitKey('2001:db8:1:2::1'), searchLimitKey('2001:db8:1:3::1'))
  assert.notEqual(searchLimitKey('203.0.113.7'), searchLimitKey('203.0.113.8'))
  assert.equal(searchLimitKey('local'), 'local')
})

test('S3 input limits: q, filter and projection lengths, the page reach, one-letter words, anonymous counts and facets', async () => {
  const bad = async (body: Record<string, unknown>, anonymous = false) => { const r = await h.call('POST', S, { body, anonymous }); assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 80)}: ${r.status} ${r.text.slice(0, 200)}`); return r.json.error }
  await bad({ q: 'x'.repeat(201) })
  await bad({ q: 'harbour', filter: `_id != "${'x'.repeat(5000)}"` })
  await bad({ q: 'harbour', projection: `{_id, "x": "${'x'.repeat(5000)}"}` })
  for (const page of ['99999999999999999999', '9007199254740993', '100000000000', '1000']) {
    const e = await bad({ q: 'harbour', page, pageSize: 20 })
    assert.ok(e.hint, 'a hint says what to do instead')
  }
  assert.equal((await h.call('POST', S, { body: { q: 'harbour', page: 500, pageSize: 20 } })).status, 200, 'page 500 of 20 is the last page within reach')
  await bad({ q: 'harbour', facets: ['type', 'language', 'site'] }, true)
  assert.equal((await h.call('POST', S, { body: { q: 'harbour', facets: ['type', 'language', 'site'] } })).status, 200, 'signed-in callers may ask for every facet')
  // A one-letter word matches whole words only; two letters are a prefix.
  await mutate([{ createOrReplace: { _id: 'k1', _type: 'post', title: 'k kayak' } }])
  assert.deepEqual((await anon({ q: 'k' })).hits.map((x: { id: string }) => x.id), ['k1'])
  assert.equal((await anon({ q: 'k', typos: false })).total, 1)
  assert.equal((await anon({ q: 'ka' })).total, 1)
  await mutate([{ patch: { id: 'k1', set: { title: 'kayak' } } }])
  assert.equal((await anon({ q: 'k' })).total, 0, '"k" is no prefix')
})

test('S3 a GROQ filter shares one budget across the words, typo and substring steps', async () => {
  const { content } = app
  const seen: number[] = []
  const orig = content.evaluateEach.bind(content)
  content.evaluateEach = ((ctx: never, p: never, expr: string, params: never, docs: never[], budget?: { left: number; limit: number }) => { seen.push(budget ? budget.left : -1); return orig(ctx, p, expr, params, docs, budget) }) as never
  try {
    await find({ q: 'harbourr', filter: '_type == "post"', projection: '{_id}' })
  } finally { content.evaluateEach = orig as never }
  assert.ok(seen.length >= 2, 'the words step, the typo step and the projection evaluate')
  assert.ok(seen.every((x) => x !== -1), 'every evaluation gets the shared budget')
})

test('S3 visibility "public": a website searching with a read token gets public documents only', async () => {
  await mutate([{ createOrReplace: { _id: 'pv1', _type: 'note', title: 'Lanternfish public' } }, { createOrReplace: { _id: 'pv2', _type: 'note', _visibility: 'private', title: 'Lanternfish private' } }])
  assert.equal((await find({ q: 'lanternfish' })).total, 2, 'the owner reads both')
  const pub = await find({ q: 'lanternfish', visibility: 'public', facets: ['type'] })
  assert.deepEqual(pub.hits.map((x: { id: string }) => x.id), ['pv1'])
  assert.equal(pub.facets.type[0].count, 1)
  assert.equal((await h.call('POST', S, { body: { q: 'x', visibility: 'secret' } })).status, 400)
})

test('S6 Unicode that folds into punctuation is searched, not a 500', async () => {
  for (const q of ['½', '⑴', '¹', '²³', 'ǅ', '㍱', '\u{1E030}', 'हिंदी', '١٢٣', 'NOT', 'AND OR', '"', 'a*', "o'clock", 'x:*', '!', '(a', '<->']) {
    const r = await h.call('POST', S, { body: { q }, anonymous: true })
    assert.equal(r.status, 200, `${JSON.stringify(q)}: ${r.text.slice(0, 200)}`)
  }
})

// ------------------------------------------------------------------------------------------------ correctness

test('C1 words of every script are found as typed and folded', async () => {
  await mutate([
    { createOrReplace: { _id: 'u1', _type: 'post', title: 'Straße in Łódź' } },
    { createOrReplace: { _id: 'u2', _type: 'post', title: 'Søren æble' } },
    { createOrReplace: { _id: 'u3', _type: 'post', title: 'Ελληνικά νέα' } },
    { createOrReplace: { _id: 'u4', _type: 'post', title: 'Новогодняя ёлка и йод' } },
    { createOrReplace: { _id: 'u5', _type: 'post', title: 'नमस्ते दुनिया' } },
    { createOrReplace: { _id: 'u6', _type: 'post', title: 'שָׁלוֹם עולם' } },
    { createOrReplace: { _id: 'u7', _type: 'post', title: 'The ﬁnance office' } },
    { createOrReplace: { _id: 'u8', _type: 'post', title: 'Dvořák Čučoriedka' } },
  ])
  const want: [string, string][] = [['Straße', 'u1'], ['strasse', 'u1'], ['Łódź', 'u1'], ['lodz', 'u1'], ['Søren', 'u2'], ['soren', 'u2'], ['æble', 'u2'], ['aeble', 'u2'],
    ['Ελληνικά', 'u3'], ['ελληνικα', 'u3'], ['ёлка', 'u4'], ['елка', 'u4'], ['йод', 'u4'], ['नमस्ते', 'u5'], ['दुनिया', 'u5'], ['שָׁלוֹם', 'u6'], ['שלום', 'u6'],
    ['finance', 'u7'], ['ﬁnance', 'u7'], ['dvorak', 'u8'], ['Dvořák', 'u8'], ['cucoriedka', 'u8']]
  const missed: string[] = []
  for (const [q, id] of want) { const r = await find({ q, typos: false }); if (!r.hits.some((x: { id: string }) => x.id === id)) missed.push(q) }
  assert.deepEqual(missed, [])
  const r = await find({ q: 'lodz' })
  assert.match(r.hits[0].highlights[0].snippet, /<mark>Łódź<\/mark>/)
  // Folding never leaves punctuation in a word (Postgres reads the words as a tsquery).
  for (const s of ['⑴', '½', 'ǅemal', 'ﬁ']) for (const w of words(s)) assert.match(w, /^[\p{L}\p{M}\p{N}]+$/u, `${s} → ${w}`)
  assert.equal(fold('नमस्ते'), 'नमस्ते'.normalize('NFKD'), 'the vowel signs of Indic scripts stay: they are letters, not accents')
})

test('C2 an imported dataset is ready after its catch-up: the first search does not rebuild it', async () => {
  const n = BULK_WRITE + 200
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `fr-${i}`, _type: 'post', title: `Fresh heron ${i}` })))
  const st = svc.status(project()).datasets.find((d) => d.dataset === 'production')!
  assert.equal(st.state, 'ready')
  const r = await find({ q: 'heron' })
  assert.equal(r.total, n)
  assert.equal(r.indexing, undefined)
})

test('C2 a rebuild replaces rows in place: every search during it finds every document', async () => {
  const n = 1200
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `rb-${i}`, _type: 'post', title: `Rebuild ibex ${i}` })))
  const running = svc.reindex(project(), ds())
  const seen = new Set<number>()
  let indexing = false
  while (svc.status(project()).datasets.find((d) => d.dataset === 'production')!.state !== 'ready') {
    const r = await find({ q: 'ibex' })
    seen.add(r.total)
    if (r.indexing) indexing = true
    await new Promise((x) => setImmediate(x))
  }
  await running
  assert.ok(indexing, 'searches said the index was being rebuilt')
  assert.deepEqual([...seen], [n])
  await importDocs([], (d) => !/^(fr-|rb-)/.test(d._id))
})

test('C3 a schema change that does not touch search keeps the index; one that does is shown as indexing everywhere', async () => {
  const before = svc.status(project()).datasets.find((d) => d.dataset === 'production')!.builtAt
  await deploy(TYPES.map((t) => (t.name === 'post' ? { ...t, fields: [...t.fields, { name: 'featured', type: 'boolean' }, { name: 'rating', type: 'number' }] } : t)))
  const r = await find({ q: 'harbour' })
  assert.equal(r.indexing, undefined)
  assert.equal(svc.status(project()).datasets.find((d) => d.dataset === 'production')!.builtAt, before)
  await importDocs(Array.from({ length: SYNC_REBUILD_LIMIT + 100 }, (_, i) => ({ _id: `ix-${i}`, _type: 'post', title: `Indexing yak ${i}` })))
  await deploy(TYPES.map((t) => (t.name === 'post' ? { ...t, fields: t.fields.map((f) => (f.name === 'excerpt' ? { ...f, options: { search: { weight: 3 } } } : f)) } : t)))
  const searched = await find({ q: 'yak' })
  assert.ok(searched.indexing, 'the search answer')
  const desk = await h.call('POST', `${V}/datasets/production/views/default.post.table/rows`, { body: { search: 'yak' } })
  assert.equal(desk.status, 200, desk.text)
  assert.ok(desk.json.indexing, `the desk rows: ${Object.keys(desk.json)}`)
  await svc.idle(ds())
  await deploy(TYPES)
  await svc.idle(ds())
  await importDocs([], (d) => !d._id.startsWith('ix-'))
})

test('C4 a bulk import that keeps _rev but changes the text is indexed with the new text', async () => {
  const n = BULK_WRITE + 100
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `b-${i}`, _type: 'post', title: `Old platypus ${i}` })))
  assert.equal((await find({ q: 'platypus' })).total, n)
  const edited = [...app.store.load(ds()).values()].map((d) => (d._id.startsWith('b-') ? { ...d, title: String(d.title).replace('Old platypus', 'New wombat') } : d))
  replaceDataset(app, project(), ds(), edited as never, { author: 'test', kind: 'import' })
  assert.equal(app.store.load(ds()).get('b-1')!.title, 'New wombat 1')
  await svc.idle(ds())
  assert.equal((await find({ q: 'wombat' })).total, n)
  assert.equal((await find({ q: 'platypus' })).total, 0)
  await importDocs([], (d) => !d._id.startsWith('b-'))
})

test('C5 a catch-up keeps the event loop running (chunks of about 50 ms)', async () => {
  const n = 3000
  const docs = Array.from({ length: n }, (_, i) => ({ _id: `t-${i}`, _type: 'post', title: `Timing marmot ${i}`, excerpt: `Some text about marmots number ${i} and a few more words to index here, ${words('the quick brown fox jumps over the lazy dog').join(' ')}` }))
  replaceDataset(app, project(), ds(), [...app.store.load(ds()).values(), ...docs] as never, { author: 'test', kind: 'import' })
  let maxGap = 0, last = performance.now(), stop = false
  const tick = () => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; if (!stop) setImmediate(tick) }
  setImmediate(tick)
  const t0 = performance.now()
  await svc.idle(ds())
  stop = true
  console.log(`# C5 ${PG ? 'postgres' : 'sqlite'}: ${n} documents in ${Math.round(performance.now() - t0)} ms, longest stall ${Math.round(maxGap)} ms`)
  assert.ok(maxGap < 400, `longest stall ${Math.round(maxGap)} ms`)
  assert.equal((await find({ q: 'marmot' })).total, n)
  await importDocs([], (d) => !d._id.startsWith('t-'))
})

test('C6 a rebuild in another process (the CLI) while the server writes: the server ends up current', async () => {
  await importDocs([...Array.from({ length: 1200 }, (_, i) => ({ _id: `c-${String(i).padStart(4, '0')}`, _type: 'post', title: `Cli gecko ${i}` })), { _id: 'zzz-last', _type: 'post', title: 'Original iguana' }])
  assert.equal((await find({ q: 'iguana' })).total, 1)
  const cli = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' }))
  const cliSvc = search(cli)
  const p = cliSvc.reindex(cli.project(h.pid), cli.dataset(cli.project(h.pid), 'production'))
  await new Promise((r) => setImmediate(r))
  await mutate([{ patch: { id: 'zzz-last', set: { title: 'Renamed axolotl' } } }])
  await p
  await cliSvc.idle()
  ;(cli.admin.db as unknown as { close(): void }).close?.()
  const axolotl = await find({ q: 'axolotl' })
  await svc.idle(ds())
  assert.equal((await find({ q: 'axolotl' })).total, 1, JSON.stringify({ first: axolotl.total }))
  assert.equal((await find({ q: 'iguana' })).total, 0)
  await importDocs([], (d) => !/^(c-|zzz-)/.test(d._id))
})

test('C7 typo correction with a large vocabulary (6,000 words that start with "s")', async () => {
  const L = 'abcdefghijklmnopqrstuvwxyz'
  let x = 1
  const r = () => { x = (x * 48271) % 2147483647; return x }
  const list = Array.from({ length: 6000 }, () => 's' + Array.from({ length: 8 }, () => L[r() % 26]).join(''))
  await mutate([...Array.from({ length: 60 }, (_, i) => ({ createOrReplace: { _id: `v-${i}`, _type: 'post', title: `Vocab ${i}`, excerpt: list.slice(i * 100, i * 100 + 100).join(' ') } })),
    { createOrReplace: { _id: 'target', _type: 'post', title: 'The swordfish', excerpt: 'x' } }])
  for (const q of ['swordfsh', 'sowrdfish', 'swrodfish', 'sxordfish']) {
    const ok = await find({ q })
    assert.equal(ok.total, 1, `${q}: ${JSON.stringify({ total: ok.total, matched: ok.matched })}`)
  }
  await mutate([...Array.from({ length: 60 }, (_, i) => ({ delete: { id: `v-${i}` } })), { delete: { id: 'target' } }])
})

test('C8 status says indexing while a catch-up runs; a sorted desk view says when its matches were cut', async () => {
  replaceDataset(app, project(), ds(), [...app.store.load(ds()).values(), ...Array.from({ length: BULK_WRITE + 10 }, (_, i) => ({ _id: `st-${i}`, _type: 'post', title: `Status lemur ${i}` }))] as never, { author: 'test', kind: 'import' })
  assert.equal(svc.status(project()).datasets.find((d) => d.dataset === 'production')!.state, 'indexing')
  await svc.idle(ds())
  assert.equal(svc.status(project()).datasets.find((d) => d.dataset === 'production')!.state, 'ready')
  const view = { name: 'Sorted', kind: 'table', sort: [{ field: 'title', dir: 'asc' }] }
  const desk = await h.call('POST', `${V}/datasets/production/views/default.post.table/rows`, { body: { search: 'lemur', view, limit: 10 } })
  assert.equal(desk.status, 200, desk.text)
  assert.equal(desk.json.truncated, undefined, 'below the cap: complete')
  await importDocs([], (d) => !d._id.startsWith('st-'))
})

test('C8 the desk view cap: more matches than the cap are flagged as truncated', async () => {
  const { RANK_CAP } = await import('../src/search/service.ts')
  await importDocs(Array.from({ length: RANK_CAP + 5 }, (_, i) => ({ _id: `cut-${i}`, _type: 'post', title: `Cut tapir ${i}` })))
  const desk = await h.call('POST', `${V}/datasets/production/views/default.post.table/rows`, { body: { search: 'tapir', limit: 10, view: { name: 'By relevance', kind: 'table', sort: [] } } })
  assert.equal(desk.status, 200, desk.text)
  assert.equal(desk.json.truncated, true)
  assert.equal(desk.json.total, RANK_CAP)
  const sorted = await h.call('POST', `${V}/datasets/production/views/default.post.table/rows`, { body: { search: 'tapir', limit: 10 } })
  assert.equal(sorted.json.truncated, undefined, 'a view with its own sort takes up to RANK_CAP_SORTED matches')
  assert.equal(sorted.json.total, RANK_CAP + 5)
  await importDocs([], (d) => !d._id.startsWith('cut-'))
})

test('C9 several datasets: a search ranks and counts the documents of its own dataset only', async () => {
  assert.equal((await h.call('POST', `${V}/datasets`, { body: { name: 'crowded', visibility: 'public' } })).status, 201)
  const crowded = app.dataset(project(), 'crowded')
  replaceDataset(app, project(), crowded, Array.from({ length: 3000 }, (_, i) => ({ _id: `cr-${i}`, _type: 'post', title: `Narwhal narwhal narwhal ${i}` })) as never, { author: 'test', kind: 'import' })
  await svc.idle(crowded)
  await mutate([{ createOrReplace: { _id: 'nw1', _type: 'post', title: 'Narwhal', excerpt: 'x' } }, { createOrReplace: { _id: 'nw2', _type: 'post', title: 'Other', excerpt: 'a narwhal' } }])
  const r = await find({ q: 'narwhal' })
  assert.deepEqual(r.hits.map((x: { id: string }) => x.id), ['nw1', 'nw2'])
  assert.equal(r.total, 2)
  if (!PG) {
    // The dataset is part of the MATCH (its token in column k), so FTS5 never reads the other dataset's rows.
    const k = db.prepare("SELECT COUNT(*) AS n FROM search_fts WHERE search_fts MATCH 'narwhal'").get().n
    const own = db.prepare('SELECT COUNT(*) AS n FROM search_fts WHERE search_fts MATCH ?').get(`k : "${svc.engine.datasetToken!(ds().id)}" AND narwhal`).n
    assert.ok(Number(k) > 3000 && Number(own) === 2, JSON.stringify({ k, own }))
  }
  assert.equal((await h.call('DELETE', `${V}/datasets/crowded?confirm=crowded`)).status, 200)
})

test('C10 an index error does not fail the content write; the catch-up repairs the index', async () => {
  const engine = svc.engine as unknown as { write: (...a: unknown[]) => void; replace: (...a: unknown[]) => void }
  const orig = [engine.write, engine.replace]
  engine.write = engine.replace = () => { throw new Error('forced index failure') }
  const errors: unknown[] = []
  const log = console.error
  console.error = (...a: unknown[]) => { errors.push(a) }
  try {
    const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'err1', _type: 'post', title: 'Resilient quokka' } }] } })
    assert.equal(r.status, 200, r.text)
  } finally { [engine.write, engine.replace] = orig; console.error = log }
  assert.ok(errors.length, 'the failure is logged')
  assert.ok(app.store.load(ds()).get('err1'), 'the document is saved')
  assert.equal((await find({ q: 'quokka' })).total, 1, 'the next search repairs the index')
})

test('C10 Postgres: a database error in a commit\'s index write is caught in the database; the next search repairs it', { skip: !PG && 'Postgres only' }, async () => {
  const pgdb = app.admin.db as unknown as { exec(sql: string): void }
  await find({ q: 'harbour' }) // the index is current, as this process knows it
  pgdb.exec("ALTER TABLE search_text ADD CONSTRAINT forced_failure CHECK (fields NOT LIKE '%pangolin%')")
  try {
    const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'err2', _type: 'post', title: 'Brittle pangolin' } }] } })
    assert.equal(r.status, 200, r.text)
  } finally { pgdb.exec('ALTER TABLE search_text DROP CONSTRAINT forced_failure') }
  assert.ok(app.store.load(ds()).get('err2'), 'the document is saved')
  assert.equal((await find({ q: 'pangolin' })).total, 1, 'the generation moved on: the next search compared and repaired the index')
})

test('C10 a rebuild that keeps failing is not restarted by every search (back-off)', async () => {
  let calls = 0
  const s = svc as unknown as { reindex: (...a: unknown[]) => Promise<unknown> }
  const orig = s.reindex
  const anyDeploy = TYPES.map((t) => (t.name === 'post' ? { ...t, fields: t.fields.map((f) => (f.name === 'excerpt' ? { ...f, options: { search: { weight: 4 } } } : f)) } : t))
  const log = console.error
  console.error = () => {}
  s.reindex = function (this: unknown, ...a: unknown[]) { calls++; return Promise.reject(new Error('forced rebuild failure')) }
  try {
    await deploy(anyDeploy)
    for (let i = 0; i < 5; i++) { await find({ q: 'harbour' }); await new Promise((r) => setImmediate(r)) }
  } finally { s.reindex = orig; console.error = log }
  assert.ok(calls <= 1, `rebuild attempts: ${calls}`)
  svc.resetBackoff(ds())
  await deploy(TYPES)
  await find({ q: 'harbour' })
  await svc.idle(ds())
})

test('prefixes: only the last word is a prefix; the others match whole words and their stems', async () => {
  await mutate([{ createOrReplace: { _id: 'pf1', _type: 'post', title: 'Today we sail' } }, { createOrReplace: { _id: 'pf2', _type: 'post', title: 'To sailors' } }])
  assert.deepEqual((await find({ q: 'to sail' })).hits.map((x: { id: string }) => x.id), ['pf2'])
  assert.deepEqual((await find({ q: 'sail to' })).hits.map((x: { id: string }) => x.id), ['pf1'], '"sail" is a whole word here: not "sailors"')
  assert.deepEqual((await find({ q: 'sailing today' })).hits.map((x: { id: string }) => x.id), ['pf1'], 'a stem of a word that is not the last')
})

test('highlights: a stemmed match is highlighted in the row of the language it matched in', async () => {
  assert.equal((await h.call('PATCH', `${V}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }, { id: 'de', title: 'Deutsch' }], defaultLanguage: 'en' } } })).status, 200)
  await deploy([...TYPES, { name: 'article', type: 'document', title: 'Article', i18n: 'document', fields: [{ name: 'title', type: 'string' }] }])
  await svc.idle(ds())
  // SQLite stems English only: the stem of the query ("connect") is a word of the Slovak row; Postgres stems each
  // language with its configuration: "Häuser" matches the German row's "Haus".
  const [doc, q, mark] = PG ? [{ _id: 'de1', _type: 'article', _lang: 'de', title: 'Das Haus am See' }, 'Häuser', /<mark>Haus<\/mark>/]
    : [{ _id: 'sk1', _type: 'article', _lang: 'sk', title: 'Connect všetko' }, 'connections', /<mark>Connect<\/mark>/]
  await mutate([{ createOrReplace: doc }])
  const r = await find({ q })
  const hit = r.hits.find((x: { id: string }) => x.id === doc._id)
  assert.ok(hit, JSON.stringify(r.hits.map((x: { id: string }) => x.id)))
  assert.match(hit.highlights[0]?.snippet ?? '', mark)
})

// ------------------------------------------------------------------------------------------------ re-review (R1–R5)

const R_TYPES = [
  ...TYPES.map((t) => (t.name === 'post' ? { ...t, fields: [...t.fields, { name: 'author', type: 'reference', to: [{ type: 'person' }] }] } : t)),
  { name: 'person', type: 'document', title: 'Person', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'phone', type: 'string' }] },
  { name: 'article', type: 'document', title: 'Article', i18n: 'document', fields: [{ name: 'title', type: 'string' }] },
]

test('R setup: a public post by a private person, and a private memo', async () => {
  await deploy(R_TYPES)
  await svc.idle(ds())
  await mutate([
    { createOrReplace: { _id: 'ppl1', _type: 'person', _visibility: 'private', title: 'Hidden Personname', phone: '+421 900 SECRETPHONE' } },
    { createOrReplace: { _id: 'rp1', _type: 'post', title: 'Lighthouse keeper', excerpt: 'public text', author: { _type: 'reference', _ref: 'ppl1' } } },
    { createOrReplace: { _id: 'rm1', _type: 'memo', title: 'Confidential merger', text: 'merger talks' } },
  ])
})

test('R1 visibility "public": a projection reaches no private document (references, *[…])', async () => {
  const r = await find({ q: 'lighthouse', visibility: 'public', projection: '{_id, "author": author->{title, phone}, "memo": *[_type == "memo"][0].title, "n": count(*[_type == "memo"])}' })
  assert.deepEqual(r.hits.map((x: { id: string }) => x.id), ['rp1'])
  assert.deepEqual(r.hits[0].document, { _id: 'rp1', author: null, memo: null, n: 0 })
  assert.equal((await h.call('POST', S, { body: { q: 'lighthouse', visibility: 'public', perspective: 'drafts' } })).status, 400, 'visibility "public" is the published perspective')
})

test('R2 visibility "public": a filter cannot test private documents', async () => {
  const yes = await find({ q: 'lighthouse', visibility: 'public', filter: 'count(*[_type == "memo" && title match "confidential"]) > 0' })
  const no = await find({ q: 'lighthouse', visibility: 'public', filter: 'count(*[_type == "memo" && title match "zzzz"]) > 0' })
  assert.equal(yes.total, no.total, 'the answer does not depend on private documents')
  assert.equal(yes.total, 0)
})

test('R3 while the index catches up, callers who do not read everything learn no numbers', async () => {
  const n = BULK_WRITE + 123
  replaceDataset(app, project(), ds(), [...app.store.load(ds()).values(), ...Array.from({ length: n }, (_, i) => ({ _id: `rmemo-${i}`, _type: 'memo', _rev: `r${i}`, title: `quarterly ${i}`, text: 'x' }))] as never, { author: 'test', kind: 'import' })
  const a = await anon({ q: 'lighthouse' })
  const owner = await find({ q: 'lighthouse' })
  await svc.idle(ds())
  assert.equal(a.indexing, true, `anonymous sees ${JSON.stringify(a.indexing)}`)
  assert.equal(typeof owner.indexing?.total, 'number', 'a caller who reads everything sees the progress')
  await importDocs([], (d) => !d._id.startsWith('rmemo-'))
})

test('R4 anonymous totals and facet counts stop at the cap, and say so; signed-in totals are exact below theirs', async () => {
  const n = 1300
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `rcap-${i}`, _type: 'post', _rev: `c${i}`, title: `Capybara ${i}` })))
  const a = await anon({ q: 'capybara', facets: ['type', 'language'] })
  assert.equal(a.total, 1000)
  assert.equal(a.capped, true)
  assert.ok(a.facets.type[0].count <= 1000, `facet count ${a.facets.type[0].count}`)
  assert.equal(a.facets.type[0].capped, true)
  const small = await anon({ q: 'lighthouse', facets: ['type'] })
  assert.deepEqual(small.facets.type, [{ value: 'post', count: 1, title: 'Post' }], 'below the cap: exact, not marked')
  const o = await find({ q: 'capybara', facets: ['type'] })
  assert.equal(o.facets.type[0].count, n, 'signed-in callers count every match')
  assert.equal(o.total, n) // S3 (merged here): signed-in totals are exact and not marked
  assert.equal(o.capped, undefined)
  await importDocs([], (d) => !d._id.startsWith('rcap-'))
})

test('R4b TES-738: signed-in totals stop where pages stop (TOTAL_CAP) and say so; the hits stay the best ones', async () => {
  const n = TOTAL_CAP + 40
  await importDocs(Array.from({ length: n }, (_, i) => ({ _id: `rtot-${i}`, _type: 'post', _rev: `t${i}`, ...(i === 7077 ? { title: 'Wombat' } : { title: `Note ${i}`, excerpt: `a wombat ${i}` }) })))
  const o = await find({ q: 'wombat', pageSize: 5 })
  assert.equal(o.total, TOTAL_CAP)
  assert.equal(o.capped, true)
  assert.equal(o.pages, TOTAL_CAP / 5)
  assert.equal(o.hits[0].id, 'rtot-7077', 'the best match of every match (a title), not of the counted ones')
  const below = await find({ q: 'wombat', types: ['memo'] })
  assert.equal(below.capped, undefined)
  await importDocs([], (d) => !d._id.startsWith('rtot-'))
})

test('R4c TES-738: the matches of a search are kept in the query cache until the dataset changes, per caller access', async () => {
  await mutate([{ createOrReplace: { _id: 'rcache1', _type: 'post', title: 'Okapi one' } }, { createOrReplace: { _id: 'rcache2', _type: 'memo', title: 'Okapi secret' } }])
  const stats = () => app.content.queryCache.stats(h.pid)
  const first = await find({ q: 'okapi' })
  const hits = stats().hits
  const again = await find({ q: 'okapi' })
  assert.equal(stats().hits, hits + 1, 'the second search is a cache hit')
  assert.deepEqual(again.hits.map((x: { id: string }) => x.id), first.hits.map((x: { id: string }) => x.id))
  assert.equal(first.total, 2)
  // Another caller's access is another entry: the anonymous search never sees the private memo.
  const a = await anon({ q: 'okapi' })
  assert.deepEqual(a.hits.map((x: { id: string }) => x.id), ['rcache1'])
  assert.equal(a.total, 1)
  // A write moves the dataset's generation: the next search finds the new document.
  await mutate([{ createOrReplace: { _id: 'rcache3', _type: 'post', title: 'Okapi three' } }])
  assert.equal((await find({ q: 'okapi' })).total, 3)
  assert.equal((await anon({ q: 'okapi' })).total, 2)
  await mutate(['rcache1', 'rcache2', 'rcache3'].map((id) => ({ delete: { id } })))
  assert.equal((await find({ q: 'okapi' })).total, 0)
})

test('R5 erasure: the words of a document in a merged segment leave the FTS pages', async () => {
  await mutate([{ createOrReplace: { _id: 'rgd1', _type: 'post', title: 'Xylophrastic Bumbleworthy', excerpt: 'lives at Quaggledorf' } }])
  const raw = (t: string) => db.prepare(`SELECT block FROM ${t}`).all().map((r) => Buffer.from(r.block).toString('latin1')).join('')
  if (!PG) {
    // Everything in one segment first, as a long-running server's background merges leave it.
    const x = app.admin.db as unknown as { exec(sql: string): void }
    x.exec("INSERT INTO search_fts (search_fts) VALUES ('optimize')"); x.exec("INSERT INTO search_grams (search_grams) VALUES ('optimize')")
    assert.ok(raw('search_fts_data').includes('quaggle'), 'precondition')
  }
  await mutate([{ delete: { id: 'rgd1' } }])
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { body: { id: 'rgd1' } })).status, 200)
  await svc.idle(ds())
  assert.deepEqual(terms(['bumbleworthy', 'quaggledorf', 'xylophrastic']), [])
  if (!PG) {
    assert.ok(!raw('search_fts_data').includes('quaggle') && !raw('search_fts_data').includes('bumble'), 'fts pages keep the erased word')
    assert.ok(!raw('search_grams_data').includes('aggledo'), 'gram pages keep the erased word')
  }
})

test('R6 SQLite merges the text index after a run of small writes or a pause, not after each write; searches find every write meanwhile', { skip: PG && 'SQLite only' }, async () => {
  const segments = () => Number(db.prepare('SELECT COUNT(DISTINCT segid) AS n FROM search_fts_idx').get().n)
  const until = async (ok: () => boolean, ms: number) => {
    const end = performance.now() + ms
    while (!ok() && performance.now() < end) await new Promise((r) => setTimeout(r, 5))
    return ok()
  }
  const ids: string[] = []
  const write = async (i: number) => { ids.push(`rmerge-${i}`); await mutate([{ createOrReplace: { _id: `rmerge-${i}`, _type: 'post', title: `Mergeworthy ${i}` } }]) }
  await svc.idle(ds())
  const settled = segments()
  // A few writes: a segment each, none merged yet.
  for (let i = 0; i < 6; i++) await write(i)
  assert.ok(segments() >= settled + 6, `${segments()} segments after 6 writes from ${settled}: a write merged`)
  assert.equal((await find({ q: 'mergeworthy' })).total, 6, 'every write is found before any merge')
  // A pause merges them, without anyone waiting for it.
  assert.ok(await until(() => segments() < settled + 6, MERGE_QUIET_MS + 5000), 'the segments are merged after a pause in writes')
  // A run of writes is merged after MERGE_AFTER_WRITES of them, before the pause timer would fire.
  const before = segments()
  for (let i = 0; i < MERGE_AFTER_WRITES; i++) await write(100 + i)
  assert.ok(await until(() => segments() < before + MERGE_AFTER_WRITES / 2, MERGE_QUIET_MS - 150), `${segments()} segments: the run was not merged`)
  assert.equal((await find({ q: 'mergeworthy', pageSize: 1 })).total, 6 + MERGE_AFTER_WRITES)
  await mutate(ids.map((id) => ({ delete: { id } })))
  await svc.idle(ds())
})

test('consistency after everything: a diff finds nothing to do and the vocabulary matches the rows', async () => {
  await svc.idle(ds())
  assert.deepEqual(svc.sync(project(), ds()), { updated: 0, removed: 0 })
  // Recount the vocabulary from the rows: the counts the writes kept are the counts of the rows.
  const rows = db.prepare('SELECT d.is_draft, d.private, t.fields FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang WHERE d.dataset_id = ?').all(ds().id)
  const want = new Map<string, [number, number]>()
  for (const r of rows) {
    const pub = Number(r.is_draft) === 0 && Number(r.private) === 0 ? 1 : 0
    const set = new Set<string>()
    for (const f of JSON.parse(r.fields)) for (const w of words(f.text)) if ([...w].length >= 3 && [...w].length <= 40) set.add(w)
    for (const w of set) { const c = want.get(w) ?? [0, 0]; c[0]++; c[1] += pub; want.set(w, c) }
  }
  const have = new Map<string, [number, number]>(db.prepare('SELECT term, total, public FROM search_terms WHERE dataset_id = ?').all(ds().id).map((r) => [r.term, [Number(r.total), Number(r.public)]]))
  const diff = [...new Set([...want.keys(), ...have.keys()])].filter((t) => JSON.stringify(want.get(t)) !== JSON.stringify(have.get(t))).slice(0, 10).map((t) => [t, want.get(t), have.get(t)])
  assert.deepEqual(diff, [])
  void resolveAccess
})
