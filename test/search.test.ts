// TES-432: built-in full-text search on the engine of the run (`npm test`: SQLite FTS5; `npm run test:pg`: Postgres
// tsvector + pg_trgm). Ranking by field weight, prefixes, diacritics, typos, words inside words, languages (field-level
// and document-level), filters and facets, highlights, perspectives, the read rules (private types, private documents,
// type-scoped tokens and roles, anonymous callers on private datasets, facets that must not count what the caller may
// not read), the index through every write path (edits, publish, unpublish, delete, the Trash and its restore, a dataset
// replace, copy and delete, a schema change) and reindex.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { search, BULK_WRITE } from '../src/search/service.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { stem, fold, snippet, distance } from '../src/search/text.ts'
import { extractRows } from '../src/search/extract.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { replaceDataset } from '../src/dataops/core.ts'
import { createClient } from '../sdk/index.js'
import { highlightParts, snippetText, readSearchParams, searchHref } from '../sdk/search.js'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const S = `${P}/search/production`

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

const SCHEMA = { types: [
  { name: 'topic', type: 'document', title: 'Topic', taxonomy: { hierarchical: false } },
  { name: 'post', type: 'document', title: 'Post', i18n: 'document', siteScoped: true, fields: [
    { name: 'title', type: 'string' },
    { name: 'excerpt', type: 'text' },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'internal', type: 'string', options: { search: false } },
    { name: 'status', type: 'string', options: { list: ['draft', 'review'] } },
    { name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }] }] },
    { name: 'published', type: 'date' },
  ] },
  { name: 'page', type: 'document', title: 'Page', fields: [
    { name: 'title', type: 'string', localized: true },
    { name: 'intro', type: 'text', localized: true, options: { search: { weight: 6 } } },
    { name: 'sections', type: 'array', of: [{ type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string', localized: true }] }] },
  ] },
  { name: 'memo', type: 'document', title: 'Memo', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'text' }] },
  { name: 'note', type: 'document', title: 'Note', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] },
] }

const mutate = async (mutations: unknown[], query = '') => {
  const r = await h.call('POST', `${P}/data/mutate/production${query}`, { body: { mutations } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const act = async (actions: unknown[]) => {
  const r = await h.call('POST', `${P}/data/actions/production`, { body: { actions } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const find = async (q: Record<string, unknown>, opts: { token?: string; anonymous?: boolean; cookie?: string; csrf?: string } = {}) => {
  const r = await h.call('POST', S, { body: q, ...opts })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const ids = (r: { hits: { id: string }[] }) => r.hits.map((x) => x.id)

let readToken = '', pagesToken = '', memoToken = '', formsToken = '', otherDatasetToken = ''

test('options.search: false, true or { weight: 1–10 } on a field (meta-validation)', () => {
  const errors = (options: unknown) => checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'title', type: 'string', options: { search: options } }] }] } as never).map((e) => e.message).join(' ')
  assert.equal(errors(false), '')
  assert.equal(errors(true), '')
  assert.equal(errors({ weight: 7 }), '')
  assert.match(errors({ weight: 11 }), /whole number from 1 to 10/)
  assert.match(errors({ weight: 2.5 }), /whole number from 1 to 10/)
  assert.match(errors({ boost: 2 }), /takes only "weight"/)
  assert.match(errors('high'), /must be false, true or/)
})

test('text analysis: folding, the English stemmer, typo distance, snippets', () => {
  assert.equal(fold('Čučoriedky Łódź Straße'), 'cucoriedky lodz strasse')
  assert.equal(stem('running'), 'run')
  assert.equal(stem('connections'), 'connect')
  assert.equal(stem('ponies'), 'poni')
  assert.equal(stem('generalizations'), 'gener')
  assert.equal(distance('tutoral', 'tutorial'), 1)
  assert.equal(distance('recieve', 'receive'), 1) // a swap of neighbours is one typo
  const s = snippet('The <quick> brown fox jumps over the lazy dog', (w) => w === 'fox')
  assert.equal(s, 'The &lt;quick&gt; brown <mark>fox</mark> jumps over the lazy dog')
  const long = `${'lorem '.repeat(80)}needle ${'ipsum '.repeat(80)}`
  const cut = snippet(long, (w) => w === 'needle')!
  assert.ok(cut.startsWith('…') && cut.endsWith('…') && cut.includes('<mark>needle</mark>') && cut.length < 260, cut)
})

test('extraction: weights, localized fields per language, document-level languages, sites, terms, opt-ins', () => {
  const schema = new SchemaIndex(SCHEMA as never, 1)
  const cx = { schema, languages: ['en', 'sk'], defaultLanguage: 'en' }
  const page = extractRows(cx, { _id: 'pg', _type: 'page', title: { en: 'About us', sk: 'O nás' }, intro: { en: 'We make tea' }, sections: [{ _type: 'hero', _key: 'h', heading: { en: 'Hello', sk: 'Ahoj' } }] } as never)!
  assert.deepEqual(page.map((r) => r.lang), ['en', 'sk'])
  assert.deepEqual(page[0].fields.map((f) => [f.path, f.level, f.text]), [['title', 0, 'About us'], ['intro', 1, 'We make tea'], ['sections', 3, 'Hello']])
  assert.deepEqual(page[1].fields.map((f) => f.text), ['O nás', 'Ahoj'])
  assert.equal(page[1].title, 'O nás')
  const post = extractRows(cx, { _id: 'drafts.ps', _type: 'post', _lang: 'sk', _sites: ['blog'], title: 'Ahoj', internal: 'hidden words', status: 'draft', topics: [{ _type: 'reference', _ref: 't1', _key: 'k' }], body: [block('b', 'Rich text')] } as never)!
  assert.equal(post.length, 1)
  assert.deepEqual([post[0].lang, post[0].draft, post[0].base, post[0].sites, post[0].terms], ['sk', true, 'ps', ['blog'], ['t1']])
  assert.deepEqual(post[0].fields.map((f) => [f.path, f.level]), [['title', 0], ['body', 3]], 'search: false and select codes are left out')
  assert.equal(extractRows(cx, { _id: 'image-1', _type: 'separe.imageAsset' } as never), null)
  assert.equal(extractRows(cx, { _id: 'x', _type: 'gone' } as never), null)
})

test('setup: schema, languages, sites, tokens and documents', async () => {
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  assert.equal((await h.call('PATCH', `${V}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } })).status, 200)
  assert.equal((await h.call('PUT', `${V}/sites`, { body: { sites: [{ id: 'blog', name: 'Blog', url: 'https://blog.example.test' }, { id: 'shop', name: 'Shop', url: 'https://shop.example.test' }] } })).status, 200)
  readToken = await h.token(['content:read'])
  pagesToken = await h.token(['content:read'], { types: { read: ['page'], write: null } })
  memoToken = await h.token(['content:read'], { types: { read: ['*', 'memo'], write: null } })
  formsToken = await h.token(['content:create'], { types: { write: ['memo'] } })
  assert.equal((await h.call('POST', `${V}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  otherDatasetToken = await h.token(['content:read'], { datasets: ['staging'] })
  await mutate([
    { createOrReplace: { _id: 't-tea', _type: 'topic', title: 'Tea' } },
    { createOrReplace: { _id: 't-travel', _type: 'topic', title: 'Travel' } },
    // Ranking: "harbor" in the title of h1, in the excerpt of h2, deep in the body of h3.
    { createOrReplace: { _id: 'h1', _type: 'post', _lang: 'en', _sites: ['blog'], title: 'Harbor lights', excerpt: 'A walk at night', topics: [{ _type: 'reference', _ref: 't-travel', _key: 'a' }] } },
    { createOrReplace: { _id: 'h2', _type: 'post', _lang: 'en', _sites: ['blog', 'shop'], title: 'Evening walk', excerpt: 'Down to the harbor', topics: [{ _type: 'reference', _ref: 't-travel', _key: 'a' }] } },
    { createOrReplace: { _id: 'h3', _type: 'post', _lang: 'en', _sites: ['shop'], title: 'Shop news', body: [block('b1', 'We moved the warehouse next to the old harbor.')], topics: [{ _type: 'reference', _ref: 't-tea', _key: 'a' }] } },
    // Languages and diacritics.
    { createOrReplace: { _id: 'sk1', _type: 'post', _lang: 'sk', _sites: ['blog'], title: 'Čučoriedkový koláč', excerpt: 'Recept na leto' } },
    { createOrReplace: { _id: 'pg1', _type: 'page', title: { en: 'About the oolong house', sk: 'O čajovni' }, intro: { en: 'Green oolong and running clubs', sk: 'Zelený čaj' } } },
    // Stems, typos and words inside words.
    { createOrReplace: { _id: 'st1', _type: 'post', _lang: 'en', _sites: ['blog'], title: 'Connections', excerpt: 'How connected teams ship faster with JavaScript', body: [block('b2', 'A tutorial for beginners')] } },
    // Words inside words are found in the weighted fields, not in rich text.
    { createOrReplace: { _id: 'st2', _type: 'post', _lang: 'en', _sites: ['blog'], title: 'Notes', body: [block('b3', 'TypeScript in the body only')] } },
    // Private content.
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Harbor board memo', text: 'Budget for the harbor festival' } },
    { createOrReplace: { _id: 'n-public', _type: 'note', title: 'Harbor note (public)' } },
    { createOrReplace: { _id: 'n-private', _type: 'note', title: 'Harbor note (private)', _visibility: 'private' } },
    // A document without any text (its row still exists, for the perspectives and the counts).
    { createOrReplace: { _id: 'empty1', _type: 'memo' } },
  ])
})

test('ranking: a title match ranks above an excerpt match, which ranks above a body match (field weights)', async () => {
  const r = await find({ q: 'harbor', types: ['post'] })
  assert.deepEqual(ids(r), ['h1', 'h2', 'h3'])
  assert.equal(r.matched, 'words')
  assert.equal(r.total, 3)
  assert.ok(r.hits[0].score >= r.hits[1].score && r.hits[1].score >= r.hits[2].score)
  assert.equal(r.hits[0].title, 'Harbor lights')
})

test('prefixes (as you type), every word must match, diacritics are folded both ways', async () => {
  assert.deepEqual(ids(await find({ q: 'harb' , types: ['post'] })), ['h1', 'h2', 'h3'])
  const both = ids(await find({ q: 'harbor walk' }))
  assert.deepEqual([...both].sort(), ['h1', 'h2'])
  assert.deepEqual(ids(await find({ q: 'cucoriedkovy' })), ['sk1'])
  assert.deepEqual(ids(await find({ q: 'ČUČORIEDKOVÝ' })), ['sk1'])
  assert.deepEqual(ids(await find({ q: 'čuč' })), ['sk1'])
})

test('English stems: "connect" finds "Connections" and "connected"', async () => {
  const r = await find({ q: 'connecting' })
  assert.deepEqual(ids(r), ['st1'])
  assert.ok(r.hits[0].highlights.some((x: { snippet: string }) => /<mark>Connections<\/mark>/.test(x.snippet)), JSON.stringify(r.hits[0].highlights))
})

test('typos: a misspelled word is corrected when nothing matches it, and the answer says so', async () => {
  const r = await find({ q: 'begniners' })
  assert.equal(r.matched, 'typos')
  assert.deepEqual(ids(r), ['st1'])
  assert.deepEqual(r.corrections, [{ word: 'begniners', matches: ['beginners'] }])
  assert.equal((await find({ q: 'begniners', typos: false })).total, 0)
  assert.equal((await find({ q: 'harbr' })).matched, 'typos')
})

test('words inside words: "script" finds "JavaScript" (in a weighted field, not in rich text) when no word starts with it', async () => {
  const features = search(h.app).engine.features()
  const r = await find({ q: 'script' })
  if (!features.substring) { assert.equal(r.total, 0); return }
  assert.equal(r.matched, 'substring')
  assert.deepEqual(ids(r), ['st1'])
  assert.ok(r.hits[0].highlights.some((x: { snippet: string }) => x.snippet.includes('<mark>JavaScript</mark>')))
  // A full page counts the matches (the count statement of each step, words inside words included).
  const counted = await find({ q: 'script', pageSize: 1, facets: ['type'] })
  assert.deepEqual([counted.total, counted.pages, counted.facets.type[0]], [1, 1, { value: 'post', count: 1, title: 'Post' }])
  assert.equal((await find({ q: 'ypescript', typos: false })).total, 0, 'rich text is not searched for words inside words')
})

test('languages: field-level translations are searched per language; a language filter narrows to it', async () => {
  const en = await find({ q: 'oolong', language: 'en' })
  assert.deepEqual(ids(en), ['pg1'])
  assert.equal(en.hits[0].lang, 'en')
  assert.equal(en.hits[0].title, 'About the oolong house')
  const sk = await find({ q: 'čajovni', language: 'sk' })
  assert.deepEqual(ids(sk), ['pg1'])
  assert.equal(sk.hits[0].title, 'O čajovni')
  assert.equal((await find({ q: 'čajovni', language: 'en' })).total, 0)
  // Without a filter a document appears once, in the language it matched.
  const any = await find({ q: 'cajovni' })
  assert.deepEqual(ids(any), ['pg1'])
  assert.equal(any.hits[0].lang, 'sk')
  const bad = await h.call('POST', S, { body: { q: 'x', language: 'fr' } })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.hint, /en, sk/)
})

test('filters: type, site (site-scoped documents of the site plus documents of every site), terms; facets with counts and titles', async () => {
  assert.deepEqual(ids(await find({ q: 'harbor', types: ['post'], site: 'shop' })).sort(), ['h2', 'h3'])
  assert.deepEqual(ids(await find({ q: 'harbor', types: ['post'], terms: ['t-travel'] })).sort(), ['h1', 'h2'])
  const tea = await find({ q: 'oolong', site: 'blog' })
  assert.deepEqual(ids(tea), ['pg1'], 'pages are not site scoped: they belong to every site')
  const r = await find({ q: 'harbor', facets: ['type', 'site', 'terms', 'language'], types: ['post'] })
  assert.deepEqual(r.facets.type.find((x: { value: string }) => x.value === 'post'), { value: 'post', count: 3, title: 'Post' })
  // Facets are disjunctive: the type facet counts every type although the search is narrowed to posts.
  assert.ok(r.facets.type.some((x: { value: string }) => x.value === 'note'))
  assert.deepEqual(r.facets.site, [{ value: 'blog', count: 2, title: 'Blog' }, { value: 'shop', count: 2, title: 'Shop' }])
  assert.deepEqual(r.facets.terms, [{ value: 't-travel', count: 2, title: 'Travel' }, { value: 't-tea', count: 1, title: 'Tea' }])
  assert.deepEqual(r.facets.language, [{ value: 'en', count: 3, title: 'English' }])
})

test('a GROQ filter and a projection over the hits, read through the caller\'s view', async () => {
  const r = await find({ q: 'harbor', types: ['post'], filter: 'count(topics[_ref == $t]) > 0', params: { t: 't-travel' }, projection: '{_id, title, "topics": topics[]->title}', facets: ['type'] })
  assert.deepEqual(ids(r), ['h1', 'h2'])
  assert.deepEqual(r.hits[0].document, { _id: 'h1', title: 'Harbor lights', topics: [{ en: 'Travel' }] })
  assert.deepEqual(r.facets.type, [{ value: 'post', count: 2, title: 'Post' }])
  const bad = await h.call('POST', S, { body: { q: 'harbor', filter: 'title ==' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'query_parse_error')
})

test('paging: page, pageSize, total and pages; sort by title or updatedAt', async () => {
  const p1 = await find({ q: 'harbor', types: ['post'], pageSize: 2 })
  assert.deepEqual([p1.page, p1.pageSize, p1.total, p1.pages, p1.sort, p1.order, p1.hits.length], [1, 2, 3, 2, 'relevance', 'desc', 2])
  const p2 = await find({ q: 'harbor', types: ['post'], pageSize: 2, page: 2 })
  assert.deepEqual(ids(p2), ['h3'])
  assert.equal(p2.total, 3)
  assert.deepEqual(ids(await find({ q: 'harbor', types: ['post'], sort: 'title', order: 'asc' })), ['h2', 'h1', 'h3'])
  assert.equal((await h.call('GET', `${S}?q=harbor&sort=bogus`)).status, 400)
})

test('highlights: the matched words in <mark>, HTML escaped, the title among them', async () => {
  const r = await find({ q: 'harbor', types: ['post'] })
  assert.deepEqual(r.hits[0].highlights[0], { path: 'title', snippet: '<mark>Harbor</mark> lights' })
  assert.deepEqual(r.hits[2].highlights, [{ path: 'body', snippet: 'We moved the warehouse next to the old <mark>harbor</mark>.' }])
})

test('the desk: a view\'s rows with `search` are the engine\'s matches, by relevance, with highlights and the read rules', async () => {
  const rows = (body: unknown, opts: { token?: string } = {}) => h.call('POST', `${V}/datasets/production/views/default.post.table/rows`, { body, ...opts })
  const r = await rows({ search: 'harbr', limit: 10 })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.rows.map((x: { _id: string }) => x._id), ['h1', 'h2', 'h3'])
  assert.equal(r.json.total, 3)
  assert.ok(r.json.rows[1].highlights.some((x: { snippet: string }) => x.snippet.includes('<mark>harbor</mark>')), JSON.stringify(r.json.rows[1]))
  // The view's other filters still apply (here: the desk's site filter as GROQ).
  const shop = await rows({ search: 'harbor', where: '"shop" in _sites' })
  assert.deepEqual(shop.json.rows.map((x: { _id: string }) => x._id).sort(), ['h2', 'h3'])
  const memo = await h.call('POST', `${V}/datasets/production/views/default.memo.table/rows`, { body: { search: 'harbor' }, token: readToken })
  assert.equal(memo.status === 200 ? memo.json.rows.length : 0, 0, 'a private type stays out of a reader\'s rows')
  assert.equal((await rows({ search: 42 })).status, 400)
})

test('drafts and published: the published perspective sees published versions only, drafts see the draft', async () => {
  await mutate([{ createOrReplace: { _id: 'drafts.h1', _type: 'post', _lang: 'en', _sites: ['blog'], title: 'Harbor lights at dawn', excerpt: 'Lantern festival' } }])
  assert.equal((await find({ q: 'lantern' })).total, 0)
  const d = await find({ q: 'lantern', perspective: 'drafts' })
  assert.deepEqual(ids(d), ['h1'])
  assert.equal(d.hits[0].title, 'Harbor lights at dawn')
  // A draft hides its published version in the drafts perspective.
  assert.equal((await find({ q: 'night', perspective: 'drafts' })).total, 0)
  assert.deepEqual(ids(await find({ q: 'night' })), ['h1'])
  // Publishing moves the words to the published version.
  await act([{ actionType: 'sanity.action.document.publish', draftId: 'drafts.h1', publishedId: 'h1' }])
  assert.deepEqual(ids(await find({ q: 'lantern' })), ['h1'])
  assert.equal((await find({ q: 'night' })).total, 0)
})

test('facts that change without the text (references, visibility, a publish of an unchanged draft) reach the index', async () => {
  const svc = search(h.app)
  const project = h.app.project(h.pid)
  const ds = h.app.dataset(project, 'production')
  svc.sync(project, ds) // current: the writes below take the paths that keep the text index
  await mutate([{ patch: { id: 'h2', set: { topics: [{ _type: 'reference', _ref: 't-tea', _key: 'b' }] } } }])
  assert.deepEqual(ids(await find({ q: 'harbor', types: ['post'], terms: ['t-tea'] })).sort(), ['h2', 'h3'])
  await act([{ actionType: 'separe.action.document.visibility', publishedId: 'n-public', visibility: 'private' }])
  assert.ok(!ids(await find({ q: 'harbor' }, { anonymous: true })).includes('n-public'), 'a document made private leaves anonymous results')
  await act([{ actionType: 'separe.action.document.visibility', publishedId: 'n-public', visibility: 'public' }])
  assert.ok(ids(await find({ q: 'harbor' }, { anonymous: true })).includes('n-public'))
  // A draft published as it is: its rows become the published rows.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'h2', patch: { set: { topics: [{ _type: 'reference', _ref: 't-travel', _key: 'a' }] } } }])
  assert.deepEqual(ids(await find({ q: 'harbor', terms: ['t-travel'], perspective: 'drafts' })), ['h2'])
  assert.deepEqual(ids(await find({ q: 'harbor', terms: ['t-travel'] })), [], 'the published version still has the other topic')
  await act([{ actionType: 'sanity.action.document.publish', draftId: 'drafts.h2', publishedId: 'h2' }])
  assert.deepEqual(ids(await find({ q: 'harbor', terms: ['t-travel'] })), ['h2'])
  assert.deepEqual(svc.sync(project, ds), { updated: 0, removed: 0 }, 'nothing left to repair')
  const rows = search(h.app).engine.rows(ds.id, ['h2'], 'drafts')
  assert.deepEqual(rows.map((r) => r.lang), ['en'], 'one row, the published one')
})

test('read rules: anonymous callers get published, public documents of public datasets only', async () => {
  const anon = await find({ q: 'harbor', facets: ['type'] }, { anonymous: true })
  assert.deepEqual(ids(anon).sort(), ['h1', 'h2', 'h3', 'n-public'])
  assert.ok(!anon.facets.type.some((x: { value: string }) => x.value === 'memo'), 'a private type never shows in facets')
  assert.equal(anon.facets.type.find((x: { value: string }) => x.value === 'note').count, 1, 'the private note is not counted')
  const drafts = await h.call('POST', S, { body: { q: 'harbor', perspective: 'drafts' }, anonymous: true })
  assert.equal(drafts.status, 401)
  const priv = await h.call('POST', `${P}/search/staging`, { body: { q: 'harbor' }, anonymous: true })
  assert.equal(priv.status, 404) // TES-743: like a missing dataset
  // Typo corrections never name a word that only private documents hold.
  const typo = await find({ q: 'budgt' }, { anonymous: true })
  assert.equal(typo.total, 0)
  assert.equal(typo.corrections, undefined)
})

test('read rules: a reader without the private grant sees public documents; a token named on the private type sees them', async () => {
  const read = await find({ q: 'harbor' }, { token: readToken })
  assert.ok(!ids(read).includes('m1') && !ids(read).includes('n-private'))
  assert.ok(ids(read).includes('n-public'))
  const memo = await find({ q: 'harbor', facets: ['type'] }, { token: memoToken })
  assert.ok(ids(memo).includes('m1'))
  assert.equal(memo.facets.type.find((x: { value: string }) => x.value === 'memo').count, 1)
  const owner = await find({ q: 'harbor' })
  assert.ok(ids(owner).includes('m1') && ids(owner).includes('n-private'), 'the owner reads everything')
})

test('read rules: a type-scoped token sees its types only, in hits, totals and facets', async () => {
  const r = await find({ q: 'harbor', types: ['post', 'memo'], facets: ['type'], perspective: 'drafts' }, { token: pagesToken })
  assert.equal(r.total, 0)
  const pages = await find({ q: 'oolong', facets: ['type', 'language'], perspective: 'drafts' }, { token: pagesToken })
  assert.deepEqual(ids(pages), ['pg1'])
  assert.deepEqual(pages.facets.type, [{ value: 'page', count: 1, title: 'Page' }])
  // Published reads of a public dataset stay public: a type scope hides only private content there.
  const pub = await find({ q: 'harbor', facets: ['type'] }, { token: pagesToken })
  assert.ok(!ids(pub).includes('m1'))
  assert.ok(!pub.facets.type.some((x: { value: string }) => x.value === 'memo'))
})

test('read rules: write-only tokens and tokens of another dataset', async () => {
  const w = await h.call('POST', S, { body: { q: 'harbor' }, token: formsToken })
  assert.equal(w.status, 403)
  assert.equal(w.json.error.code, 'write_only_token')
  const other = await find({ q: 'harbor', facets: ['type'] }, { token: otherDatasetToken })
  assert.ok(!ids(other).includes('m1') && !ids(other).includes('n-private'), 'no content:read here: the public view')
  assert.equal((await h.call('POST', S, { body: { q: 'harbor', perspective: 'drafts' }, token: otherDatasetToken })).status, 403) // TES-816: a credential is refused, not asked for one
})

test('the index follows every write path: edit, unpublish, delete to the Trash, restore', async () => {
  await mutate([{ patch: { id: 'h3', set: { title: 'Warehouse moved' } } }])
  assert.equal((await find({ q: 'warehouse' })).hits[0].title, 'Warehouse moved')
  await act([{ actionType: 'sanity.action.document.unpublish', draftId: 'drafts.h3', publishedId: 'h3' }])
  assert.equal((await find({ q: 'warehouse' })).total, 0)
  assert.deepEqual(ids(await find({ q: 'warehouse', perspective: 'drafts' })), ['h3'])
  await mutate([{ delete: { id: 'drafts.h3' } }])
  assert.equal((await find({ q: 'warehouse', perspective: 'drafts' })).total, 0)
  const trash = await h.call('POST', `${P}/trash/production/restore`, { body: { id: 'h3' } })
  assert.equal(trash.status, 200, trash.text)
  assert.deepEqual(ids(await find({ q: 'warehouse', perspective: 'drafts' })), ['h3'])
})

test('the index follows a dataset replace (import, restore, promote) and a copy; a deleted dataset leaves no rows', async () => {
  const app = h.app
  const project = app.project(h.pid)
  const ds = app.dataset(project, 'production')
  const docs = [...app.store.load(ds).values()].filter((d) => d._id !== 'pg1')
  docs.push({ _id: 'imp1', _type: 'post', _lang: 'en', _sites: ['blog'], title: 'Imported zeppelin' } as never)
  replaceDataset(app, project, ds, docs, { author: 'test', kind: 'import' })
  assert.deepEqual(ids(await find({ q: 'zeppelin' })), ['imp1'])
  assert.equal((await find({ q: 'oolong', types: ['page'] })).total, 0)
  // A large write (more than BULK_WRITE documents) is indexed right after its commit, in the background.
  const many = Array.from({ length: BULK_WRITE + 20 }, (_, i) => ({ _id: `bulk-${i}`, _type: 'post', _lang: 'en', _sites: ['blog'], title: `Bulk walrus ${i}` }))
  replaceDataset(app, project, ds, [...app.store.load(ds).values(), ...many] as never, { author: 'test', kind: 'import' })
  const during = await find({ q: 'walrus' })
  assert.ok(during.indexing || during.total === many.length, JSON.stringify({ total: during.total, indexing: during.indexing }))
  await search(app).catchUp(project, ds)
  assert.equal((await find({ q: 'walrus' })).total, many.length)
  assert.equal((await find({ q: 'walrus' })).indexing, undefined)
  replaceDataset(app, project, ds, [...app.store.load(ds).values()].filter((d) => !d._id.startsWith('bulk-')) as never, { author: 'test', kind: 'import' })
  await search(app).catchUp(project, ds)
  assert.equal((await find({ q: 'walrus' })).total, 0)
  const copy = await h.call('POST', `${V}/datasets/production/copy`, { body: { to: 'mirror', visibility: 'private' } })
  assert.equal(copy.status, 201, copy.text)
  const mirror = await h.call('POST', `${P}/search/mirror`, { body: { q: 'zeppelin' } })
  assert.deepEqual(ids(mirror.json), ['imp1'])
  const mirrorDs = app.dataset(project, 'mirror')
  assert.equal((await h.call('DELETE', `${V}/datasets/mirror?confirm=mirror`)).status, 200)
  assert.equal(search(app).engine.size(mirrorDs.id).rows, 0)
})

test('a schema change rebuilds the index: a field excluded from search stops matching', async () => {
  assert.deepEqual(ids(await find({ q: 'beginners' })), ['st1'])
  const schema = structuredClone(SCHEMA)
  const post = schema.types.find((t) => t.name === 'post')!
  post.fields = post.fields!.map((f) => (f.name === 'body' ? { ...f, options: { search: false } } : f)) as never
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema } })).status, 200)
  // 0.121: a small dataset is rebuilt during the search that finds the new schema, on both engines: the first answer
  // already follows it and does not say `indexing` (on Postgres it said so once, for a rebuild that was already over).
  const first = await find({ q: 'beginners' })
  assert.equal(first.indexing, undefined, JSON.stringify(first.indexing))
  assert.equal(first.total, 0)
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  const back = await find({ q: 'beginners' })
  assert.equal(back.indexing, undefined)
  assert.deepEqual(ids(back), ['st1'])
})

test('reindex: the admin route rebuilds every dataset (admins only); the status route reports each index', async () => {
  const denied = await h.call('POST', `${V}/search/reindex`, { body: {}, token: readToken })
  assert.equal(denied.status, 403)
  const r = await h.call('POST', `${V}/search/reindex`, { body: { dataset: 'production' } })
  assert.equal(r.status, 202, r.text)
  assert.deepEqual(r.json.started, ['production'])
  assert.equal(r.json.datasets[0].dataset, 'production')
  assert.ok(['building', 'ready'].includes(r.json.datasets[0].state), JSON.stringify(r.json))
  await search(h.app).idle()
  const st = await h.call('GET', `${V}/search/status`, { token: readToken })
  assert.equal(st.status, 200)
  const prod = st.json.datasets.find((d: { dataset: string }) => d.dataset === 'production')
  assert.equal(prod.state, 'ready')
  const own = (await h.call('GET', `${V}/search/status`)).json.datasets.find((d: { dataset: string }) => d.dataset === 'production')
  assert.ok(own.documents >= 10, 'a caller who reads the whole dataset sees the numbers')
  assert.ok(['sqlite', 'postgres'].includes(st.json.engine))
  assert.equal((await h.call('GET', `${V}/search/status`, { anonymous: true })).status, 401)
  // HTTP-11: the status is …/search/status (…/search alone was the status next to the search routes of /p/…/search).
  assert.equal((await h.call('GET', `${V}/search`)).status, 404)
})

test('consistency: the index matches the store after all of the above (a diff finds nothing to do)', () => {
  const app = h.app
  const project = app.project(h.pid)
  const ds = app.dataset(project, 'production')
  const svc = search(app)
  assert.deepEqual(svc.sync(project, ds), { updated: 0, removed: 0 })
})

test('the SDK: client.search (GET for short requests, POST for long ones) and the separe/search helpers', async () => {
  const seen: string[] = []
  const inproc = (url: string, init?: RequestInit) => { seen.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`); return h.http.request(url, init) }
  const client = createClient({ projectId: h.pid, dataset: 'production', apiHost: 'http://cms.test', apiVersion: '1', useCdn: false, fetch: inproc } as never)
  const r = await client.search<{ title: string }>('harbor', { types: ['post'], facets: ['site'], projection: '{title}', pageSize: 2 })
  assert.deepEqual(r.hits.map((x) => x.id), ['h1', 'h2'])
  assert.equal(r.hits[0].document!.title, 'Harbor lights at dawn')
  assert.equal(r.total, 2, 'without a token: published documents only (h3 is a draft since the write paths test)')
  assert.ok(r.facets!.site!.length)
  assert.equal(seen.at(-1), `GET /p/${h.pid}/v1/search/production`)
  await client.search('harbor', { filter: '!(_id in $skip)', params: { skip: Array.from({ length: 2000 }, (_, i) => `x${i}`) } })
  assert.equal(seen.at(-1), `POST /p/${h.pid}/v1/search/production`)
  // Without a token the client reads what anonymous callers may.
  assert.ok(!(await client.search('harbor')).hits.some((x) => x.id === 'm1'))
  assert.deepEqual(highlightParts('a &lt;b&gt; <mark>tea</mark>!'), [{ text: 'a <b> ', mark: false }, { text: 'tea', mark: true }, { text: '!', mark: false }])
  assert.equal(snippetText('<mark>Harbor</mark> &amp; lights'), 'Harbor & lights')
  assert.deepEqual(readSearchParams(new URLSearchParams('q=+tea+&page=2&type=post,page&language=sk')), { q: 'tea', page: 2, types: ['post', 'page'], languages: ['sk'] })
  assert.deepEqual(readSearchParams({ q: ['x'], page: '-3' }, { pageSize: 10 }), { pageSize: 10, q: 'x', page: 1 })
  assert.equal(searchHref('/en/search', { q: 'green tea', type: 'post', page: 2 }), '/en/search?q=green+tea&type=post&page=2')
  assert.equal(searchHref('/en/search', { q: '', page: 1 }), '/en/search')
})

test('anonymous searches are rate limited per address and project', async () => {
  let last = 0
  for (let i = 0; i < 125; i++) { last = (await h.call('GET', `${S}?q=harbor`, { anonymous: true })).status; if (last === 429) break }
  assert.equal(last, 429)
  // Signed-in callers are not limited by it.
  assert.equal((await h.call('GET', `${S}?q=harbor`, { token: readToken })).status, 200)
})
