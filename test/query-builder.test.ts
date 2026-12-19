// VV: the Query page's visual builder (admin/src/screens/query/builder.ts) writes GROQ-lite from a form state. The
// generator is checked text-for-text per field kind and operator, and its output is run against the seeded demo
// project through the real query pipeline and the HTTP query API, so every construct it emits parses and returns
// the expected documents.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { parse } from '../src/query/parser.ts'
import type { Ctx } from '../src/content/service.ts'
import {
  decodeState, defaultExpand, defaultState, encodeState, fieldsOf, generate, opsFor, refFields, str, titleField,
  type BuilderContext, type BuilderState, type SchemaLike,
} from '../admin/src/screens/query/builder.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const schema: SchemaLike = {
  types: [
    { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string', localized: true }, { name: 'noIndex', type: 'boolean' }, { name: 'ogImage', type: 'image' }] },
    { name: 'author', type: 'document', title: 'Author', fields: [{ name: 'name', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'bio', type: 'text', localized: true }] },
    { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }] },
    {
      name: 'post', type: 'document', title: 'Blog post', i18n: 'document', fields: [
        { name: 'title', type: 'string' },
        { name: 'slug', type: 'slug' },
        { name: 'publishedAt', type: 'datetime' },
        { name: 'day', type: 'date' },
        { name: 'views', type: 'number' },
        { name: 'featured', type: 'boolean' },
        { name: 'tone', type: 'string', options: { list: ['info', { value: 'warning', title: 'Warning' }] } },
        { name: 'author', type: 'reference', to: [{ type: 'author' }] },
        { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] },
        { name: 'tags', type: 'array', of: [{ type: 'string' }] },
        { name: 'mainImage', type: 'image' },
        { name: 'body', type: 'array', of: [{ type: 'block' }] },
        { name: 'note', type: 'message' },
        { name: 'seo', type: 'seo' },
        { name: 'box', type: 'object', fields: [{ name: 'inner', type: 'object', fields: [{ name: 'deep', type: 'object', fields: [{ name: 'tooDeep', type: 'string' }] }] }] },
      ],
    },
  ],
}
const ctx: BuilderContext = { schema, locales: [{ id: 'en', title: 'English' }, { id: 'sk' }, { id: 'pt-BR' }], defaultLocale: 'en', types: ['author', 'category', 'post'] }
const base = (over: Partial<BuilderState> = {}): BuilderState => ({ type: 'post', filters: [], order: [], limit: null, offset: 0, all: false, pick: [], lang: 'en', params: false, ...over })
const q = (over: Partial<BuilderState>) => generate(base(over), ctx).query

test('field catalogue: system fields, slugs, nested objects (two levels), localized fields, lists and references', () => {
  const fields = fieldsOf('post', ctx)
  const by = (p: string) => fields.find((f) => f.path === p)
  assert.deepEqual(fields.slice(0, 3).map((f) => f.path), ['_id', '_lang', 'title'], '_lang for one-document-per-language types')
  assert.deepEqual(fields.slice(-2).map((f) => f.path), ['_createdAt', '_updatedAt'])
  assert.equal(by('_lang')?.list?.map((c) => c.value).join(), 'en,sk,pt-BR')
  assert.equal(by('slug.current')?.kind, 'string')
  assert.equal(by('seo.metaTitle')?.localized, true)
  assert.equal(by('seo.metaTitle')?.top, false)
  assert.equal(by('seo.metaTitle')?.label, 'Seo › Meta title')
  assert.equal(by('seo')?.top, true)
  assert.ok(by('box.inner.deep'), 'two levels deep')
  assert.equal(by('box.inner.deep.tooDeep'), undefined, 'not three')
  assert.equal(by('note'), undefined, 'message fields have no value')
  assert.deepEqual(by('tone')?.list, [{ value: 'info', title: 'info' }, { value: 'warning', title: 'Warning' }])
  assert.deepEqual(by('categories')?.refTypes, ['category'])
  assert.equal(by('categories')?.kind, 'references')
  assert.equal(by('tags')?.kind, 'strings')
  assert.equal(by('body')?.kind, 'other')
  assert.equal(by('mainImage')?.kind, 'image')
  const any = fieldsOf('', ctx)
  assert.deepEqual(any.map((f) => f.path), ['_id', '_type', '_createdAt', '_updatedAt'])
  assert.equal(any[1].list?.length, 3)
  assert.equal(titleField(fieldsOf('author', ctx))?.path, 'name')
  // TES-350: no "Language" in a single-language project
  assert.deepEqual(fieldsOf('post', { ...ctx, locales: [{ id: 'en' }] }).slice(0, 2).map((f) => f.path), ['_id', 'title'])
})

test('operators depend on the field kind', () => {
  const op = (p: string) => opsFor(fieldsOf('post', ctx).find((f) => f.path === p)!)
  assert.deepEqual(op('title'), ['==', '!=', 'match', 'defined', '!defined'])
  assert.deepEqual(op('tone'), ['==', '!=', 'defined', '!defined'], 'a list has no "contains"')
  assert.deepEqual(op('views'), ['==', '!=', '<', '<=', '>', '>=', 'defined', '!defined'])
  assert.deepEqual(op('featured'), ['true', 'false', 'defined', '!defined'])
  assert.deepEqual(op('author'), ['==', '!=', 'defined', '!defined'])
  assert.deepEqual(op('tags'), ['in', '!in', 'defined', '!defined'])
  assert.deepEqual(op('mainImage'), ['defined', '!defined'])
})

test('the default state lists recent documents with ID and title (or type); the sort field is not projected', () => {
  const s = defaultState('post', ctx)
  const g = generate(s, ctx)
  assert.equal(g.query, '*[_type == "post"] | order(_updatedAt desc) [0...10] {\n  _id,\n  title\n}')
  assert.deepEqual(g.params, {})
  assert.equal(g.paramsText, '')
  // "Any type" shows _type instead of a title
  assert.equal(generate(defaultState('', ctx), ctx).query, '* | order(_updatedAt desc) [0...10] {\n  _id,\n  _type\n}')
})

test('filters: literals, escaping, every operator', () => {
  const f = (field: string, op: any, value = '') => q({ filters: [{ field, op, value }] })
  assert.equal(f('title', '==', 'Say "hi"\\ \n\tnow'), '*[_type == "post" && title == "Say \\"hi\\"\\\\ \\n\\tnow"]')
  assert.equal(f('title', 'match', 'hello*'), '*[_type == "post" && title match "hello*"]')
  assert.equal(f('title', 'defined'), '*[_type == "post" && defined(title)]')
  assert.equal(f('title', '!defined'), '*[_type == "post" && !defined(title)]')
  assert.equal(f('slug.current', '==', 'hello'), '*[_type == "post" && slug.current == "hello"]')
  assert.equal(f('views', '>=', '10'), '*[_type == "post" && views >= 10]')
  assert.equal(f('views', '<', 'ten'), '*[_type == "post"]', 'not a number: the row is left out')
  assert.equal(f('publishedAt', '>', '2026-11-02T00:00:00Z'), '*[_type == "post" && publishedAt > "2026-11-02T00:00:00Z"]')
  assert.equal(f('day', '<=', '2026-11-02'), '*[_type == "post" && day <= "2026-11-02"]')
  assert.equal(f('day', '<=', 'tomorrow'), '*[_type == "post"]')
  assert.equal(f('featured', 'true'), '*[_type == "post" && featured == true]')
  assert.equal(f('featured', 'false'), '*[_type == "post" && featured == false]')
  assert.equal(f('author', '==', 'ada'), '*[_type == "post" && author._ref == "ada"]')
  assert.equal(f('author', '!=', 'ada'), '*[_type == "post" && author._ref != "ada"]')
  assert.equal(f('categories', 'in', 'news'), '*[_type == "post" && "news" in categories[]._ref]')
  assert.equal(f('tags', 'in', 'intro'), '*[_type == "post" && "intro" in tags]')
  assert.equal(f('mainImage', 'defined'), '*[_type == "post" && defined(mainImage)]')
  assert.equal(f('title', '==', ''), '*[_type == "post"]', 'an empty value: the row is left out')
  assert.equal(f('mainImage', '==', 'x'), '*[_type == "post"]', 'an operator the kind does not offer is left out')
  assert.equal(f('gone', 'defined'), '*[_type == "post"]', 'a field the schema no longer has is left out')
  assert.equal(q({ type: '', filters: [{ field: '_type', op: '==', value: 'post' }] }), '*[_type == "post"]')
  assert.equal(q({ type: '' }), '*')
})

test('filters: localized fields read one language; a language that is not an identifier goes through separe::locale', () => {
  assert.equal(q({ filters: [{ field: 'seo.metaTitle', op: 'match', value: 'demo' }], lang: 'sk' }), '*[_type == "post" && seo.metaTitle.sk match "demo"]')
  assert.equal(q({ filters: [{ field: 'seo.metaTitle', op: 'defined', value: '' }], lang: 'pt-BR' }), '*[_type == "post" && defined(separe::locale(seo.metaTitle, "pt-BR"))]')
  assert.equal(q({ order: [{ field: 'seo.metaTitle', dir: 'asc' }], lang: 'en' }), '*[_type == "post"] | order(seo.metaTitle.en asc)')
})

test('parameters: one $name per value, collisions numbered, reserved names avoided, $lang only when used', () => {
  const g = generate(base({ params: true, filters: [
    { field: 'title', op: 'match', value: 'hello' }, { field: 'title', op: '!=', value: 'x' }, { field: '_lang', op: '==', value: 'en' },
    { field: 'views', op: '>', value: '3' }, { field: 'slug.current', op: '==', value: 's' }, { field: 'seo.noIndex', op: 'false', value: '' },
  ] }), ctx)
  assert.equal(g.query, '*[\n  _type == "post"\n  && title match $title\n  && title != $title2\n  && _lang == $lang2\n  && views > $views\n  && slug.current == $slug\n  && seo.noIndex == false\n]')
  assert.deepEqual(g.params, { title: 'hello', title2: 'x', lang2: 'en', views: 3, slug: 's' })
  assert.equal(g.paramsText, JSON.stringify(g.params, null, 2))
  const loc = generate(base({ params: true, lang: 'sk', pick: [{ field: 'seo' }, { field: 'mainImage', image: 'url' }] }), ctx)
  assert.equal(loc.query, '*[_type == "post"] {\n  mainImage{"url": asset->url, "alt": separe::imageAlt(@, $lang)},\n  seo\n}')
  assert.deepEqual(loc.params, { lang: 'sk' })
  assert.equal(generate(base({ params: false, pick: [{ field: 'mainImage', image: 'url' }] }), ctx).query, '*[_type == "post"] {\n  mainImage{"url": asset->url, "alt": separe::imageAlt(@, "en")}\n}')
})

test('order, slice and projection', () => {
  assert.equal(q({ order: [{ field: 'publishedAt', dir: 'desc' }, { field: '_id', dir: 'asc' }, { field: 'author', dir: 'asc' }], limit: 5, offset: 10 }),
    '*[_type == "post"] | order(publishedAt desc, _id asc) [10...15]', 'references are not sortable')
  assert.equal(q({ limit: null, offset: 5 }), '*[_type == "post"]', 'an offset needs a limit')
  assert.equal(q({ limit: 0 }), '*[_type == "post"]')
  const s = base({ all: true, pick: [
    { field: 'tags' }, { field: 'slug.current' }, { field: '_id' }, { field: 'author', expand: ['name', 'slug.current', 'bio'] },
    { field: 'categories', expand: defaultExpand(['category'], ctx) }, { field: 'mainImage' }, { field: 'seo.metaTitle' },
  ] })
  assert.equal(generate(s, ctx).query, [
    '*[_type == "post"] {',
    '  ...,',
    '  _id,',
    '  "slug": slug.current,',
    '  author->{name, "slug": slug.current, "bio": separe::locale(bio, "en")},',
    '  categories[]->{_id, "title": separe::locale(title, "en")},',
    '  tags,',
    '  mainImage',
    '}',
  ].join('\n'), 'field order, not click order; nested fields are not projected on their own')
  assert.equal(q({ pick: [{ field: 'author', expand: [] }, { field: 'categories' }] }), '*[_type == "post"] {\n  author->,\n  categories\n}')
  assert.deepEqual(refFields(['author', 'category'], ctx).map((f) => f.path), ['_id', 'name', 'slug.current', 'bio', '_createdAt', '_updatedAt', 'title', '_type'])
})

test('every generated query parses', () => {
  const states: BuilderState[] = [
    defaultState('post', ctx), defaultState('', ctx),
    base({ params: true, all: true, limit: 3, offset: 1, order: [{ field: 'seo.metaTitle', dir: 'asc' }], lang: 'pt-BR',
      filters: fieldsOf('post', ctx).flatMap((f) => opsFor(f).map((op) => ({ field: f.path, op, value: f.kind === 'number' ? '1' : f.kind === 'date' ? '2026-01-01' : f.kind === 'datetime' ? '2026-01-01T00:00:00Z' : 'a"b' }))),
      pick: fieldsOf('post', ctx).filter((f) => f.top).map((f) => ({ field: f.path, ...(f.refTypes ? { expand: refFields(f.refTypes, ctx).map((x) => x.path) } : {}), ...(f.kind === 'image' ? { image: 'url' as const } : {}) })) }),
  ]
  for (const s of states) for (const params of [true, false]) assert.doesNotThrow(() => parse(generate({ ...s, params }, ctx).query))
  assert.equal(str('\u0001 '), '"\\u0001\\u2028"')
})

test('URL state round-trips and malformed input is dropped', () => {
  const s = base({ params: true, all: true, limit: 7, filters: [{ field: 'title', op: 'match', value: 'x' }], order: [{ field: 'title', dir: 'asc' }], pick: [{ field: 'author', expand: ['name'] }, { field: 'mainImage', image: 'url' }] })
  assert.deepEqual(decodeState(encodeState(s)), s)
  assert.equal(decodeState('{nope'), null)
  assert.equal(decodeState('[]'), null)
  assert.equal(decodeState(null), null)
  const d = decodeState(JSON.stringify({ type: 'post', filters: [{ field: 'a', op: 'drop table' }, { field: 'b', op: '==', value: 5 }, 'x'], order: [{ field: 'a', dir: 'up' }], limit: -3, offset: 'x', pick: [{ field: 'p', expand: ['a', 1], image: 'big' }], params: 0 }))
  assert.deepEqual(d, { type: 'post', filters: [{ field: 'b', op: '==', value: '5' }], order: [{ field: 'a', dir: 'desc' }], limit: 10, offset: 0, all: false, pick: [{ field: 'p', expand: ['a'] }], lang: '', params: true })
  assert.equal(decodeState(JSON.stringify({ type: '', limit: null }))?.limit, null)
})

// ---------------------------------------------------------------- against the seeded demo project

const dir = mkdtempSync(join(tmpdir(), 'separe-query-builder-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const sctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid)), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
const demo: BuilderContext = {
  schema: app.schemas.get(pid).expanded as SchemaLike, locales: app.project(pid).settings.i18n.languages, defaultLocale: app.project(pid).settings.i18n.defaultLanguage,
  types: (app.schemas.get(pid).expanded as SchemaLike).types.filter((t) => t.type === 'document').map((t) => t.name),
}
const run = (s: BuilderState): any => { const g = generate(s, demo); return (app.content.query(sctx, g.query, g.params, 'published') as { result: unknown }).result }

test('demo: filter, order, slice and projection return the expected posts (params and literals alike)', () => {
  for (const params of [true, false]) {
    const s: BuilderState = { ...defaultState('post', demo), params, filters: [{ field: 'publishedAt', op: '>=', value: '2026-11-02T00:00:00Z' }, { field: 'publishedAt', op: '<', value: '2026-11-06T00:00:00Z' }], order: [{ field: 'publishedAt', dir: 'desc' }], limit: 5,
      pick: [{ field: '_id' }, { field: 'title' }, { field: 'slug.current' }, { field: 'author', expand: defaultExpand(['author'], demo) }] }
    const r = run(s)
    assert.deepEqual(r.map((d: any) => d._id), ['connect-an-agent', 'type-for-long-articles'])
    assert.deepEqual(r[0].author, [{ role: 'author', person: { _id: 'ada-lovelace', name: 'Ada Lovelace' } }]) // TES-569: the byline keeps each credit's role
    assert.equal(r[0].title, 'Connect an AI agent')
    assert.ok('slug' in r[0])
  }
})

test('demo: references, arrays of references and strings, contains words, images with URL and alt', () => {
  const s = (filters: BuilderState['filters'], over: Partial<BuilderState> = {}): BuilderState => ({ ...defaultState('post', demo), order: [{ field: 'publishedAt', dir: 'asc' }], filters, pick: [{ field: '_id' }], ...over })
  const ids = (st: BuilderState) => run(st).map((d: any) => d._id)
  assert.deepEqual(ids(s([{ field: 'author', op: 'in', value: 'ada-lovelace' }])), ['hello-world', 'hello-world--de', 'type-for-long-articles', 'connect-an-agent', 'internal-roadmap', 'how-we-label-ai-writing']) // TES-560: the agent's reviewed post; TES-431: the seed's German translation; TES-455: the private post (a member reads it)
  // A category filter matches the category itself: the guides for developers and editors are in its subcategories.
  assert.deepEqual(ids(s([{ field: 'categories', op: 'in', value: 'development' }])), ['type-for-long-articles', 'connect-an-agent', 'video-on-a-fast-website'])
  assert.deepEqual(ids(s([{ field: 'categories', op: 'in', value: 'writing' }])), ['how-we-review-posts', 'plain-words-for-experts']) // TES-492: the team's guides
  assert.deepEqual(ids(s([{ field: 'categories', op: 'in', value: 'guides' }])), ['how-we-label-ai-writing'])
  assert.deepEqual(ids(s([{ field: 'tags', op: 'in', value: 'mcp' }])), ['connect-an-agent'])
  assert.deepEqual(ids(s([{ field: 'title', op: 'match', value: 'readable type' }])), ['type-for-long-articles'])
  assert.deepEqual(ids(s([{ field: 'seo', op: '!defined', value: '' }])), ['internal-roadmap']) // every public post has SEO texts
  assert.deepEqual(ids(s([{ field: '_lang', op: '==', value: 'en' }, { field: '_id', op: '!=', value: 'hello-world' }])), ['type-for-long-articles', 'connect-an-agent', 'internal-roadmap', 'video-on-a-fast-website', 'summit-venue-photo-story', 'separe-sessions-1', 'how-we-review-posts', 'plain-words-for-experts', 'how-we-label-ai-writing', 'summit-members-briefing']) // TES-558: the news stories are dated from the seed time; the first ten rows
  const img = run(s([{ field: '_id', op: '==', value: 'hello-world' }], { pick: [{ field: 'mainImage', image: 'url' }, { field: 'categories', expand: defaultExpand(['category'], demo) }] }))[0]
  assert.match(img.mainImage.url, /^http:\/\/cms\.test\/.+/)
  assert.equal(img.mainImage.alt, 'A blank notebook and a cup of coffee')
  assert.deepEqual(img.categories, [{ _id: 'news', title: 'News' }], 'a localized title is read in one language')
  // A localized field of another type, filtered and sorted in one language
  const pages = run({ ...defaultState('page', demo), filters: [{ field: 'title', op: 'match', value: 'home' }], order: [{ field: 'title', dir: 'asc' }] })
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, 'Home')
})

test('demo: a generated query runs through the HTTP query API with its parameters', async () => {
  const g = generate({ ...defaultState('post', demo), filters: [{ field: 'tags', op: 'in', value: 'intro' }] }, demo)
  assert.match(g.query, /\$tags in tags/)
  const res = await http.request(`http://cms.test/p/${pid}/v1/data/query/production`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: g.query, params: g.params }) })
  assert.equal(res.status, 200)
  const body = await res.json() as { result: { _id: string; title: string }[]; cacheTags: string[] }
  assert.deepEqual(body.result.map((d) => d._id), ['hello-world'])
  assert.ok(body.cacheTags.includes(`separe:${pid}:type:post`), 'the type stays a literal, so cache tags work')
})
