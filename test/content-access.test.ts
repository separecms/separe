// TES-484: "How to get this content" (admin/src/lib/content-access.ts). The snippets are checked per case (public,
// private dataset, private type, private document, drafts, a release, languages, sites, views, taxonomies), every
// generated query parses as GROQ-lite, and against the seeded demo the access the panel names is the access the API
// enforces: anonymous readers get the public post and not the private one, the website's read token neither private
// document, the agent token (granted handbook and post) both. A view's `groq` returns the rows the view returns.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { parse } from '../src/query/parser.ts'
import { accessOf, contentAccess, perspectiveOf, shq, type AccessInput, type AccessProject, type AccessType, type ContentAccess } from '../admin/src/lib/content-access.ts'
import type { SchemaLike } from '../admin/src/screens/query/builder.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const schema: SchemaLike = { types: [
  { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'page', type: 'document', title: 'Page', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true }] },
  { name: 'article', type: 'document', title: 'Article', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'lead', type: 'document', title: 'Lead', fields: [{ name: 'email', type: 'string' }] },
  { name: 'topic', type: 'document', title: 'Topic', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug' }, { name: 'code', type: 'string' }, { name: 'parent', type: 'reference', to: [{ type: 'topic' }] }, { name: 'order', type: 'number' }] },
] }
const project = (over: Partial<AccessProject> = {}): AccessProject => ({
  pid: 'abc123', dataset: 'production', datasetPrivate: false, apiUrl: 'https://cms.example.com/p/abc123/v1', apiHost: 'https://cms.example.com', origin: 'https://cms.example.com',
  schema, locales: [{ id: 'en' }, { id: 'sk' }], defaultLocale: 'en', readableTypes: ['post', 'page', 'article', 'lead', 'topic'], ...over,
})
const typeOf = (name: string, over: Partial<AccessType> = {}): AccessType => ({ ...(schema.types.find((t) => t.name === name) as AccessType), ...over })
const all = (a: ContentAccess) => [...a.snippets.next, ...a.snippets.js, ...a.snippets.http, ...a.snippets.mcp]
const snippet = (a: ContentAccess, id: string) => { const s = all(a).find((x) => x.id === id); assert.ok(s, `snippet ${id}`); return s.code }
const parses = (a: ContentAccess) => { for (const q of a.queries) assert.doesNotThrow(() => parse(q.query), q.query) }

test('a published post of a public dataset: no token, GROQ, GET URL, client, Next.js and MCP', () => {
  const a = contentAccess({ project: project(), type: typeOf('post'), lang: 'en', target: { kind: 'document', id: 'hello-world', version: 'published', slug: 'hello-world',
    urls: [{ lang: 'en', url: 'https://example.com/blog/hello-world', path: '/blog/hello-world' }] } })
  parses(a)
  assert.equal(a.perspective, 'published')
  assert.equal(a.access.kind, 'public')
  assert.equal(a.access.tokenEnv, null)
  assert.deepEqual(a.access.reasons, [])
  assert.match(a.summary, /^Your website asks Separe for this post with the query below, without a token\./)
  const [detail, list] = a.queries
  assert.equal(detail.query, '*[_type == "post" && _id == $id][0]')
  assert.deepEqual(detail.params, { id: 'hello-world' })
  assert.equal(detail.url, `https://cms.example.com/p/abc123/v1/data/query/production?${new URLSearchParams({ query: detail.query, $id: '"hello-world"' })}`)
  assert.ok(!detail.url.includes('perspective'), 'published is the default')
  assert.match(detail.playground, /^\?query=/)
  assert.ok(!detail.playground.includes('perspective'))
  // The list comes from the Query tool's builder: newest first, ten, id, title and slug.
  assert.equal(list.query, '*[_type == "post"] | order(_updatedAt desc) [0...10] {\n  _id,\n  title,\n  "slug": slug.current\n}')
  assert.match(snippet(a, 'js-fetch'), /useCdn: true/)
  assert.doesNotMatch(snippet(a, 'js-fetch'), /token/)
  assert.doesNotMatch(snippet(a, 'http-curl'), /Authorization/)
  assert.match(snippet(a, 'http-doc'), /\/data\/doc\/production\/hello-world'/)
  assert.match(snippet(a, 'next-fetch'), /separeFetch\(\{\n  query: `\*\[_type == "post" && _id == \$id\]\[0\]`,\n  params: \{ id: "hello-world" \}, tags: \["post:hello-world"\],/)
  assert.match(snippet(a, 'next-setup'), /defineLive\(\{\n  client,\n  serverToken: process\.env\.SEPARE_READ_TOKEN/)
  const route = snippet(a, 'next-route')
  assert.match(route, /this post is at \/blog\/hello-world/)
  assert.match(route, /const queries = \{ post: `\*\[_id == \$id\]\[0\]` \}/)
  assert.match(route, /resolveRoute\(await params, \{ queries \}\)/)
  assert.deepEqual(JSON.parse(snippet(a, 'mcp-get-document')), { name: 'get_document', arguments: { id: 'hello-world', dataset: 'production' } })
  assert.deepEqual(JSON.parse(snippet(a, 'mcp-query')).arguments, { query: detail.query, params: { id: 'hello-world' }, perspective: 'published', dataset: 'production' }, 'the MCP query tool defaults to drafts: the perspective is explicit')
  assert.deepEqual(JSON.parse(snippet(a, 'mcp-urls')).name, 'get_document_urls')
  assert.ok(!all(a).some((s) => s.id === 'mcp-page-text'), 'the text form only for pages')
  assert.equal(a.urls.length, 1)
  assert.ok(a.notes.some((n) => /Never put a write token/.test(n)))
})

test('drafts and releases need a read token; the perspective follows the version', () => {
  const draft = contentAccess({ project: project(), type: typeOf('post'), lang: 'en', target: { kind: 'document', id: 'p1', version: 'draft' } })
  parses(draft)
  assert.equal(draft.perspective, 'drafts')
  assert.equal(draft.access.kind, 'token')
  assert.deepEqual(draft.access.reasons, ['Drafts are never public.'])
  assert.match(draft.queries[0].url, /perspective=drafts$/)
  assert.match(draft.queries[0].playground, /perspective=drafts/)
  assert.match(snippet(draft, 'js-fetch'), /token: process\.env\.SEPARE_READ_TOKEN, \/\/ server only: a read token \(content:read\)\n  perspective: "drafts",/)
  assert.doesNotMatch(snippet(draft, 'js-fetch'), /useCdn/)
  assert.match(snippet(draft, 'http-curl'), /-H "Authorization: Bearer \$SEPARE_READ_TOKEN"/)
  assert.match(snippet(draft, 'http-curl'), /--data-urlencode 'perspective=drafts'/)
  assert.match(snippet(draft, 'http-doc'), /\/data\/doc\/production\/drafts\.p1'/)
  assert.match(snippet(draft, 'js-get'), /getDocument\("drafts\.p1"\)/)
  assert.match(draft.snippets.next.find((s) => s.id === 'next-fetch')!.note!, /draft mode/)
  // Draft-mode reads use the serverToken: the website's client itself needs no token for a public dataset.
  assert.doesNotMatch(snippet(draft, 'next-setup'), /token: process/)

  const rel = contentAccess({ project: project(), type: typeOf('post'), lang: 'en', target: { kind: 'document', id: 'p1', version: { release: 'spring' } } })
  assert.equal(rel.perspective, 'release:spring')
  assert.equal(perspectiveOf({ kind: 'document', id: 'p1', version: { release: 'spring' } }), 'release:spring')
  assert.equal(rel.access.kind, 'token')
  assert.match(rel.access.reasons[0], /release/)
  assert.match(rel.queries[0].url, /perspective=release%3Aspring/)
  assert.match(snippet(rel, 'js-fetch'), /perspective: "release:spring"/)
  assert.ok(!all(rel).some((s) => s.id === 'http-doc'), 'no /data/doc URL for a release version')
  assert.deepEqual(JSON.parse(snippet(rel, 'mcp-query')).arguments.perspective, 'release:spring')
})

test('a private dataset needs a read token for everything; the client sends it', () => {
  const a = contentAccess({ project: project({ dataset: 'staging', datasetPrivate: true }), type: typeOf('post'), lang: 'en', target: { kind: 'list' } })
  parses(a)
  assert.equal(a.access.kind, 'token')
  assert.deepEqual(a.access.reasons, ['The dataset “staging” is private.'])
  assert.match(a.queries[0].url, /\/data\/query\/staging\?/)
  assert.match(snippet(a, 'next-setup'), /dataset: "staging"[\s\S]*token: process\.env\.SEPARE_READ_TOKEN/)
  assert.equal(JSON.parse(snippet(a, 'mcp-query')).arguments.dataset, 'staging')
})

test('private types and private documents need a grant, never a write token', () => {
  const lead = contentAccess({ project: project(), type: typeOf('lead', { visibility: 'private' }), lang: 'en', target: { kind: 'document', id: 'l1', version: 'published' } })
  assert.equal(lead.access.kind, 'grant')
  assert.equal(lead.access.grant, 'types: { read: ["*", "lead"] }')
  assert.deepEqual(lead.access.reasons, ['Lead is a private type.'])
  assert.match(lead.access.explain, /tokens granted the private type “lead”/)
  assert.match(lead.summary, /with a read token granted this private type/)
  assert.match(snippet(lead, 'js-fetch'), /a read token with types: \{ read: \["\*", "lead"\] \}/)
  assert.match(snippet(lead, 'next-setup'), /token: process\.env\.SEPARE_READ_TOKEN/, 'outside draft mode separeFetch reads with the client token')
  assert.match(snippet(lead, 'next-fetch'), /^\/\/ The client's token must have types: \{ read: \["\*", "lead"\] \}\./)
  for (const s of all(lead)) assert.doesNotMatch(s.code, /write/i)

  // A private post among public ones (per-document visibility): a grant on the type, no URL.
  const post = typeOf('post', { perDocumentVisibility: true })
  const doc = contentAccess({ project: project(), type: post, lang: 'en', target: { kind: 'document', id: 'internal-roadmap', version: 'published', private: true } })
  assert.equal(doc.access.kind, 'grant')
  assert.deepEqual(doc.access.reasons, ['This document is private.'])
  assert.ok(doc.notes.some((n) => /Private documents have no URL/.test(n)))
  assert.ok(!all(doc).some((s) => s.id === 'next-route'))
  // A public document of the same type: public; its list says private ones are left out without a grant.
  assert.equal(accessOf({ project: project(), type: post, target: { kind: 'document', id: 'x', version: 'published', private: false } }).kind, 'public')
  const list = contentAccess({ project: project(), type: post, lang: 'en', target: { kind: 'list' } })
  assert.equal(list.access.kind, 'public')
  assert.ok(list.notes.some((n) => /Private documents of this type are left out.*types: \{ read: \["\*", "post"\] \}/.test(n)))
  // A shared (public) document of a private type is public.
  assert.equal(accessOf({ project: project(), type: typeOf('lead', { visibility: 'private', perDocumentVisibility: true }), target: { kind: 'document', id: 'l2', version: 'published', private: false } }).kind, 'public')
})

test('languages: localized fields in one language, per-document translations filtered by $lang', () => {
  const page = contentAccess({ project: project(), type: typeOf('page'), lang: 'sk', target: { kind: 'document', id: 'home', version: 'published' } })
  parses(page)
  assert.equal(page.queries[0].query, '*[_type == "page" && _id == $id][0] {\n  ...,\n  "title": separe::locale(title, $lang),\n  "slug": separe::locale(slug, $lang)\n}')
  assert.deepEqual(page.queries[0].params, { id: 'home', lang: 'sk' })
  assert.match(page.queries[1].query, /"title": separe::locale\(title, \$lang\)/)
  assert.match(page.queries[1].query, /"slug": separe::locale\(slug, \$lang\)\.current\n}$/, 'a localized slug in the chosen language')
  assert.equal(page.queries[1].params.lang, 'sk')
  assert.match(page.queries[0].url, /%24lang=%22sk%22/)
  assert.match(snippet(page, 'http-curl'), /--data-urlencode '\$lang="sk"'/)
  assert.ok(page.notes.some((n) => /pick “sk”/.test(n)))

  const article = contentAccess({ project: project(), type: typeOf('article', { i18n: 'document' }), lang: 'sk', target: { kind: 'list' } })
  parses(article)
  assert.match(article.queries[0].query, /^\*\[_type == "article" && _lang == \$lang\] \| order\(_updatedAt desc\)/)
  assert.equal(article.queries[0].params.lang, 'sk')
  assert.ok(article.notes.some((n) => /Each language is its own document/.test(n)))
  // One language only: no language filter.
  const one = contentAccess({ project: project({ locales: [{ id: 'en' }] }), type: typeOf('article', { i18n: 'document' }), lang: 'en', target: { kind: 'list' } })
  assert.match(one.queries[0].query, /^\*\[_type == "article"\] \|/)
})

test('sites, structure filters, views, taxonomies, Notion-style pages', () => {
  const site = contentAccess({ project: project(), type: typeOf('post', { siteScoped: true }), lang: 'en', site: 'blog', target: { kind: 'list', title: 'Featured', filter: 'featured == true' } })
  parses(site)
  assert.match(site.queries[0].query, /^\*\[_type == "post" && \$site in _sites && \(featured == true\)\]/)
  assert.equal(site.queries[0].params.site, 'blog')
  assert.equal(site.queries[0].label, 'Featured')

  const groq = { query: '*[_type == $type] | order(_updatedAt desc, _id asc)[0...50]{_id, "title": title}', params: { type: 'post', lang: 'en' }, exact: false }
  const view = contentAccess({ project: project(), type: typeOf('post', { page: true }), lang: 'en', target: { kind: 'view', id: 'default.post.table', name: 'Table', groq } })
  parses(view)
  assert.equal(view.queries[0].id, 'view')
  assert.equal(view.queries[0].query, groq.query)
  assert.ok(view.notes.some((n) => /query_view/.test(n)), 'not exact: the note says so')
  assert.deepEqual(JSON.parse(snippet(view, 'mcp-query-view')), { name: 'query_view', arguments: { id: 'default.post.table', perspective: 'published', lang: 'en', dataset: 'production' } })
  assert.match(snippet(view, 'http-view'), /-X POST 'https:\/\/cms\.example\.com\/v1\/projects\/abc123\/datasets\/production\/views\/default\.post\.table\/rows'/)
  assert.ok(view.access.reasons.some((r) => /rows route/.test(r)))

  const terms = contentAccess({ project: project(), type: typeOf('topic', { taxonomy: true }), lang: 'en', target: { kind: 'taxonomy', hierarchical: true } })
  parses(terms)
  assert.equal(terms.queries[0].query, '*[_type == "topic" && !defined(mergedInto)] | order(order asc) {\n  _id,\n  "title": separe::locale(title, $lang),\n  "slug": slug.current,\n  code,\n  "parent": parent._ref\n}')
  assert.deepEqual(JSON.parse(snippet(terms, 'mcp-list-terms')), { name: 'list_terms', arguments: { taxonomy: 'topic', dataset: 'production' } })

  const page = contentAccess({ project: project(), type: typeOf('post', { page: true }), lang: 'en', target: { kind: 'document', id: 'p', version: 'published' } })
  assert.deepEqual(JSON.parse(snippet(page, 'mcp-page-text')), { name: 'get_document', arguments: { id: 'p', format: 'text', dataset: 'production' } })
})

test('project hosts: the client uses useProjectHostname; quotes are shell-safe', () => {
  const a = contentAccess({ project: project({ apiHost: 'https://api.example.com', useProjectHostname: true, apiUrl: 'https://abc123.api.example.com/v1' }), type: typeOf('post'), lang: 'en', target: { kind: 'document', id: "it's", version: 'published' } })
  assert.match(snippet(a, 'js-fetch'), /apiHost: "https:\/\/api\.example\.com",\n  useProjectHostname: true,/)
  assert.match(a.queries[0].url, /^https:\/\/abc123\.api\.example\.com\/v1\/data\/query\/production\?/)
  assert.equal(shq("it's"), `'it'\\''s'`)
  assert.match(snippet(a, 'http-curl'), /--data-urlencode '\$id="it'\\''s"'/)
})

// ---------------------------------------------------------------- against the seeded demo: the access named is the access enforced

const dir = mkdtempSync(join(tmpdir(), 'separe-content-access-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
const expanded = app.schemas.get(pid).expanded as unknown as { types: (AccessType & { type: string })[] }
const demo = (): AccessProject => ({
  pid, dataset: 'production', datasetPrivate: false, apiUrl: `http://cms.test/p/${pid}/v1`, apiHost: 'http://cms.test', origin: 'http://cms.test',
  schema: expanded as SchemaLike, locales: app.project(pid).settings.i18n.languages, defaultLocale: app.project(pid).settings.i18n.defaultLanguage,
  readableTypes: expanded.types.filter((t) => t.type === 'document').map((t) => t.name),
})
const demoType = (name: string) => expanded.types.find((t) => t.name === name)!
const get = async (url: string, token?: string) => {
  const res = await http.request(url, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  return { status: res.status, json: await res.json() as any }
}

test('demo: a public post reads anonymously at the URL shown; the private post needs the grant the panel names', async () => {
  const input = (id: string, priv: boolean): AccessInput => ({ project: demo(), type: demoType('post'), lang: 'en', target: { kind: 'document', id, version: 'published', private: priv } })
  const pub = contentAccess(input('hello-world', false))
  assert.equal(pub.access.kind, 'public')
  assert.equal((await get(pub.queries[0].url)).json.result?._id, 'hello-world')
  assert.ok((await get(pub.queries[1].url)).json.result.length > 0)

  const priv = contentAccess(input('internal-roadmap', true))
  assert.equal(priv.access.kind, 'grant')
  assert.equal((await get(priv.queries[0].url)).json.result, null, 'anonymous: it does not exist')
  assert.equal((await get(priv.queries[0].url, seeded.readToken)).json.result, null, 'the website read token has no grant')
  assert.equal((await get(priv.queries[0].url, seeded.agentToken)).json.result?._id, 'internal-roadmap', 'the agent token is granted post')

  // Drafts: a read token, never anonymous.
  const draft = contentAccess({ ...input('hello-world', false), target: { kind: 'document', id: 'hello-world', version: 'draft' } })
  assert.equal((await get(draft.queries[0].url)).status, 401)
  assert.equal((await get(draft.queries[0].url, seeded.readToken)).status, 200)
})

test('demo: the handbook (a private Notion-style type) and its view: the groq the rows route returns gives the same rows', async () => {
  const hb = demoType('handbook')
  const a = contentAccess({ project: demo(), type: { ...hb, page: true }, lang: 'en', target: { kind: 'document', id: 'handbook-start-here', version: 'published' } })
  assert.equal(a.access.kind, 'grant')
  assert.equal(a.access.grant, 'types: { read: ["*", "handbook"] }')
  assert.equal((await get(a.queries[0].url, seeded.readToken)).json.result, null)
  assert.equal((await get(a.queries[0].url, seeded.agentToken)).json.result?._id, 'handbook-start-here')

  const rows = await http.request(`http://cms.test/v1/projects/${pid}/datasets/production/views/default.handbook.table/rows`, {
    method: 'POST', headers: { authorization: `Bearer ${seeded.agentToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ perspective: 'published', limit: 10 }),
  })
  assert.equal(rows.status, 200)
  const r = await rows.json() as any
  assert.equal(r.groq.exact, true)
  const v = contentAccess({ project: demo(), type: { ...hb, page: true }, lang: 'en', target: { kind: 'view', id: r.view.id, name: r.view.name, groq: r.groq } })
  assert.equal(v.queries[0].query, r.groq.query)
  const viaGroq = (await get(v.queries[0].url, seeded.agentToken)).json.result as any[]
  assert.deepEqual(viaGroq.map((d) => d._id), r.rows.map((d: any) => d._id))
  assert.equal(viaGroq[0].title, r.rows[0].title)
  // The same query without the grant: nothing (the type is private).
  assert.deepEqual((await get(v.queries[0].url, seeded.readToken)).json.result, [])
})
