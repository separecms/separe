// Load-test scenarios. Each one turns the generated dataset's sample ids into a request stream.
import type { BenchInfo } from './generate.ts'
import type { Req } from './lib/load.ts'

export type Group = 'delivery' | 'studio' | 'write' | 'mcp' | 'asset' | 'mixed'
export interface Scenario {
  name: string
  group: Group
  title: string
  /** Default concurrency (overridable with --concurrency for read scenarios). */
  concurrency?: number
  /** Part of the short CI smoke run. */
  smoke?: boolean
  next(info: BenchInfo, i: number, worker: number): Req
}

const enc = encodeURIComponent
const qs = (query: string, params: Record<string, unknown> = {}) =>
  `?query=${enc(query)}${Object.entries(params).map(([k, v]) => `&${enc('$' + k)}=${enc(JSON.stringify(v))}`).join('')}`
const dataPath = (info: BenchInfo, kind: string) => `/p/${info.projectId}/v1/data/${kind}/${info.dataset}`
const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
const at = <T>(xs: T[], i: number) => xs[i % xs.length]

export const Q = {
  simple: '*[_type == "post" && slug.current == $slug][0]{_id, title, slug, publishedAt, excerpt}',
  list: '*[_type == "post" && featured == true] | order(publishedAt desc)[$from...$to]{_id, title, "slug": slug.current, publishedAt, excerpt}',
  deref: '*[_type == "post"] | order(publishedAt desc)[0...20]{_id, title, "slug": slug.current, publishedAt, "author": author->{name, "avatar": avatar.asset->url}, "categories": categories[]->{title, "slug": slug.current}, "image": mainImage.asset->{url, metadata}}',
  page: '*[_type == "page" && slug.current == $slug][0]{_id, title, "sections": separe::visible(sections)[]{..., "image": image.asset->url, "posts": posts[]->{_id, title, "slug": slug.current}}}',
  aggregate: '{"posts": count(*[_type == "post"]), "inStock": count(*[_type == "product" && stock > 0]), "avgPrice": math::avg(*[_type == "product"].price), "featured": count(*[_type == "post" && featured == true])}',
  search: '*[_type == "post" && title.en match $q] | order(publishedAt desc)[0...20]{_id, title, "slug": slug.current}',
  untyped: '*[slug.current == $slug][0]{_id, _type}',
  studioList: '*[_type == $t]{_id, _type, _updatedAt, "title": title, "subtitle": author->name, "media": mainImage, "_o0": publishedAt, _lang, _sites, _translationOf}',
  // WS-X: the 0.6 Studio document list (one page and the total), see admin/src/lib/doclist.ts.
  studioPage: '{"total": count(*[_type == "post"]), "items": *[_type == "post"] | order(_updatedAt desc, _id asc)[$from...$to]{_id, _type, _updatedAt, "title": title.en, "subtitle": author->name}}',
  studioSearch: '*[_type in $types]{_id, _type, _updatedAt, "title": coalesce(separe::locale(title, $lang), separe::locale(name, $lang), _id)} | order(_updatedAt desc)[0...300]',
}

// TES-601: anonymous queries come from many visitors (the benchmarking range 198.18.0.0/24; the bench server trusts
// loopback proxies), as a website's do: one address would run out of the anonymous query budget on cold misses.
let visitors = 0
const visitor = () => `198.18.0.${visitors++ % 256}`
const get = (info: BenchInfo, query: string, params: Record<string, unknown> = {}): Req => ({ path: dataPath(info, 'query') + qs(query, params), headers: { 'x-forwarded-for': visitor() } })

export const SCENARIOS: Scenario[] = [
  // ---- delivery (anonymous GET, what a website or CDN origin sees)
  { name: 'q.simple', group: 'delivery', title: 'Post by slug', smoke: true, next: (info, i) => get(info, Q.simple, { slug: at(info.samples.postSlugs, i) }) },
  { name: 'q.list', group: 'delivery', title: 'Filter + order + slice (paged)', next: (info, i) => { const p = i % 10; return get(info, Q.list, { from: p * 10, to: p * 10 + 10 }) } },
  { name: 'q.deref', group: 'delivery', title: 'Latest 20 posts with 3 derefs each', smoke: true, next: (info) => get(info, Q.deref) },
  { name: 'q.page', group: 'delivery', title: 'Page-builder page with sections', smoke: true, next: (info, i) => get(info, Q.page, { slug: at(info.samples.pageSlugs, i) }) },
  { name: 'q.aggregate', group: 'delivery', title: 'count() + math::avg aggregates', next: (info) => get(info, Q.aggregate) },
  { name: 'q.search', group: 'delivery', title: 'Text match + order', next: (info, i) => get(info, Q.search, { q: at(info.samples.words, i * 7) + '*' }) },
  { name: 'q.untyped', group: 'delivery', title: 'Full scan (no _type filter)', next: (info, i) => get(info, Q.untyped, { slug: at(info.samples.postSlugs, i) }) },
  { name: 'doc.read', group: 'delivery', title: 'GET /data/doc/:id', smoke: true, next: (info, i) => ({ path: `${dataPath(info, 'doc')}/${at(info.samples.postIds, i)}` }) },
  // TES-432: the search endpoint (a read token: anonymous searches are rate limited per address).
  { name: 'search', group: 'delivery', title: 'Full-text search, one word, read token', smoke: true,
    next: (info, i) => ({ path: `/p/${info.projectId}/v1/search/${info.dataset}?q=${enc(at(info.samples.words, i * 3))}&pageSize=10`, headers: bearer(info.tokens.read) }) },
  { name: 'q.token', group: 'delivery', title: 'Post by slug, read token (private cache)', next: (info, i) => ({ ...get(info, Q.simple, { slug: at(info.samples.postSlugs, i) }), headers: bearer(info.tokens.read) }) },
  // ---- sitemap (anonymous, no If-None-Match: what a crawler or a website's sitemap route asks after a publish)
  { name: 'sitemap.index', group: 'delivery', title: 'sitemap.xml (the index of a large site)', concurrency: 8,
    next: (info) => ({ path: `/p/${info.projectId}/v1/routes/${info.dataset}/sitemap.xml?site=main`, headers: { 'x-forwarded-for': visitor() } }) },
  // ---- feeds (0.99, TES-557; anonymous, no If-None-Match: a feed reader or the website's feed route after a publish)
  { name: 'feed.site', group: 'delivery', title: 'feed.xml (the site-wide RSS feed, 20 items)', concurrency: 8,
    next: (info) => ({ path: `/p/${info.projectId}/v1/feeds/${info.dataset}/feed.xml?site=main`, headers: { 'x-forwarded-for': visitor() } }) },
  { name: 'feed.type', group: 'delivery', title: 'blog/feed.xml by website path (a type feed; RSS, Atom and JSON in turn)', concurrency: 8,
    next: (info, i) => ({ path: `/p/${info.projectId}/v1/feeds/${info.dataset}/feed?site=main&path=${enc(`/blog/feed.${['xml', 'atom', 'json'][i % 3]}`)}`, headers: { 'x-forwarded-for': visitor() } }) },
  // 0.100 (TES-656): a custom feed of every post (an export: up to 10,000 items, 9 fields with references and lists), XML, JSON and CSV in turn.
  { name: 'feed.custom', group: 'delivery', title: 'feeds/posts-export (a custom feed of every post; XML, JSON and CSV in turn)', concurrency: 8,
    next: (info, i) => ({ path: `/p/${info.projectId}/v1/feeds/${info.dataset}/custom/posts-export.${['xml', 'json', 'csv'][i % 3]}?site=main`, headers: { 'x-forwarded-for': visitor() } }) },
  { name: 'sitemap.page', group: 'delivery', title: 'sitemap.xml?page=n (one file of the index)', concurrency: 8,
    next: (info, i) => ({ path: `/p/${info.projectId}/v1/routes/${info.dataset}/sitemap.xml?site=main&page=${1 + (i % 2)}`, headers: { 'x-forwarded-for': visitor() } }) },
  // ---- Studio (authenticated, raw perspective, POST like the Studio's api.query)
  { name: 'studio.list', group: 'studio', title: 'Document list of all posts (raw)', concurrency: 4, smoke: true,
    next: (info) => ({ method: 'POST', path: dataPath(info, 'query'), headers: bearer(info.tokens.admin), body: JSON.stringify({ query: Q.studioList, params: { t: 'post' }, perspective: 'raw' }) }) },
  { name: 'studio.search', group: 'studio', title: 'Command palette: 300 most recent', concurrency: 4,
    next: (info) => ({ method: 'POST', path: dataPath(info, 'query'), headers: bearer(info.tokens.admin), body: JSON.stringify({ query: Q.studioSearch, params: { types: ['post', 'page', 'author', 'category', 'product'], lang: 'en' }, perspective: 'raw' }) }) },
  // WS-X: signed in with a session cookie (as the Studio is): session lookup, then the cached query.
  { name: 'studio.page', group: 'studio', title: 'Studio list page, session cookie', concurrency: 4, smoke: true,
    next: (info, i) => { const p = i % 5; return { method: 'POST', path: dataPath(info, 'query'), headers: { cookie: info.session?.cookie ?? '' }, body: JSON.stringify({ query: Q.studioPage, params: { from: p * 50, to: p * 50 + 50 }, perspective: 'drafts' }) } } },
  // WS-X (TES-009): visual editing asks for a content source map with the result.
  { name: 'q.sourcemap', group: 'studio', title: 'Post by slug with resultSourceMap (read token)',
    next: (info, i) => ({ path: get(info, Q.simple, { slug: at(info.samples.postSlugs, i) }).path + '&resultSourceMap=true&perspective=drafts', headers: bearer(info.tokens.read) }) },
  // TES-482 (N2): a database view of every author with two rollups and a formula as columns, filtered and sorted by them
  // (the expressions run per row through the reference index, never a query per row).
  { name: 'studio.rollups', group: 'studio', title: 'View rows: 3 rollups + a formula, sorted (all authors)', concurrency: 4, smoke: true,
    next: (info) => ({ method: 'POST', path: `/v1/projects/${info.projectId}/datasets/${info.dataset}/views/default.author.table/rows`, headers: bearer(info.tokens.admin),
      body: JSON.stringify({ limit: 50, view: { type: 'author', name: 'Bench', kind: 'table', columns: ['postCount', 'featuredPosts', 'lastPublished', 'busy'], filter: [{ field: 'postCount', op: '>', value: 0 }], sort: [{ field: 'postCount', dir: 'desc' }] } }) }) },
  { name: 'studio.issues', group: 'studio', title: 'GET /data/issues', concurrency: 4, next: (info) => ({ path: `/p/${info.projectId}/v1/data/issues/${info.dataset}`, headers: bearer(info.tokens.admin) }) },
  // ---- writes
  { name: 'write.create', group: 'write', title: 'Create a draft (1 writer)', concurrency: 1, smoke: true,
    next: (info, i, w) => ({ method: 'POST', path: dataPath(info, 'mutate'), headers: bearer(info.tokens.admin), body: JSON.stringify({ mutations: [{ create: { _id: `drafts.bench-${w}-${i}-${process.pid}`, _type: 'post', title: { en: `Bench ${i}` }, slug: { _type: 'slug', current: `bench-${w}-${i}-${process.pid}` }, excerpt: 'Load test' } }] }) }) },
  { name: 'write.publish', group: 'write', title: 'Edit + publish an existing post (1 writer)', concurrency: 1, smoke: true,
    next: (info, i) => { const id = at(info.samples.postIds, i); return { method: 'POST', path: dataPath(info, 'actions'), headers: bearer(info.tokens.admin), body: JSON.stringify({ actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: `Edited ${i}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }] }) } } },
  { name: 'write.concurrent', group: 'write', title: 'Create drafts, 16 concurrent writers', concurrency: 16,
    next: (info, i, w) => ({ method: 'POST', path: dataPath(info, 'mutate'), headers: bearer(info.tokens.admin), body: JSON.stringify({ mutations: [{ create: { _id: `drafts.cc-${w}-${i}-${process.pid}`, _type: 'post', title: { en: `Concurrent ${i}` }, slug: { _type: 'slug', current: `cc-${w}-${i}-${process.pid}` } } }] }) }) },
  // ---- mixed: 9 delivery reads for each publish (cache invalidation under writes)
  { name: 'mixed.90r10w', group: 'mixed', title: '90 % delivery reads, 10 % publishes', concurrency: 16,
    next: (info, i) => {
      if (i % 10 === 9) { const id = at(info.samples.postIds, i); return { method: 'POST', path: dataPath(info, 'actions'), headers: bearer(info.tokens.admin), body: JSON.stringify({ actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: `Mixed ${i}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }] }) } }
      const k = i % 3
      return k === 0 ? get(info, Q.simple, { slug: at(info.samples.postSlugs, i) }) : k === 1 ? get(info, Q.deref) : get(info, Q.page, { slug: at(info.samples.pageSlugs, i) })
    } },
  // ---- MCP
  { name: 'mcp.query', group: 'mcp', title: 'tools/call query (published)', concurrency: 8, smoke: true,
    next: (info, i) => ({ method: 'POST', path: '/mcp', headers: bearer(info.tokens.agent), body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'query', arguments: { query: Q.simple, params: { slug: at(info.samples.postSlugs, i) }, perspective: 'published' } } }) }) },
  { name: 'mcp.create', group: 'mcp', title: 'tools/call create_document', concurrency: 2,
    next: (info, i, w) => ({ method: 'POST', path: '/mcp', headers: bearer(info.tokens.agent), body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'create_document', arguments: { type: 'post', attributes: { title: { en: `Agent post ${w}-${i}` }, slug: { _type: 'slug', current: `agent-${w}-${i}-${process.pid}` }, excerpt: 'Written by the load test' }, strict: false } } }) }) },
  // ---- assets
  { name: 'asset.cold', group: 'asset', title: 'Image transform, cache miss (unique params)', concurrency: 8,
    next: (info, i) => ({ path: `/images/${info.projectId}/${info.dataset}/${at(info.samples.images, i)}?w=${200 + ((i * 7919) % 1400)}&q=${50 + (i % 40)}&fm=webp` }) },
  { name: 'asset.warm', group: 'asset', title: 'Image transform, cache hit', concurrency: 16, smoke: true,
    next: (info, i) => ({ path: `/images/${info.projectId}/${info.dataset}/${at(info.samples.images, i % 4)}?w=640&fm=webp` }) },
]
