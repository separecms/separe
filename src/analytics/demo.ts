// WS-N (TES-257): realistic analytics history for the demo project (`separe demo`), so the Studio's charts are not
// empty on first run. Synthetic traffic is generated straight into the rollups, query stats and request log (it never
// replays requests): a website with a daily rhythm and quieter weekends, Studio editors, an MCP agent, form posts, bots
// that hit 404s and the firewall, a slow query after a "deploy" five days ago and a short burst of server errors.
// Deterministic for a given `now` (seeded PRNG).
// TES-358 (0.31): every demo query is valid GROQ-lite except one realistic failure (an agent's unfinished query, 400
// query_parse_error); the reporting export sometimes runs over the evaluation budget (422 query_too_expensive). Errors
// belong to those queries only, with the server's real codes, messages and hints, so no healthy query looks broken.
// The query set covers what the recommendations look for: whole documents, unbounded lists, dereferences and
// subqueries inside lists, literal values, a public search that rarely hits the cache and a latency regression.
// TES-361 (0.32): every request has a source, client, origin, tag and document types like real traffic: the Next.js
// example website (http://localhost:3000) rendering pages server-side with separe-js and `website.*` tags, its
// browsers loading images and searching, the Studio (separe-studio, `studio.*` tags), the CLI, scripts with a read
// token (node, curl), MCP clients (claude-code, claude-ai), an SEO plugin's job, and crawlers. Its own PRNG stream, so
// the request volume and the 0.31 numbers stay what they were.
import { fingerprint } from './fingerprint.ts'
import { add as addHist } from './hist.ts'
import { demoMediaTraffic, type DemoMediaFile } from './demo-media.ts' // TES-983
import type { AnalyticsEngine } from './engine.ts'
import { SEP, addTo, emptyRollup, newBatch, type Batch } from './batch.ts'
import { addCallerHour, addQueryError, groupOf } from './collector.ts'
import { analytics } from './index.ts'
import type { App } from '../server/context.ts'
import { joinTypes, queryTypes, sourceOf } from './dims.ts' // TES-361
import { parse } from '../query/parser.ts'
import { ANALYTICS_DEFAULTS } from './settings.ts'

interface Caller { kind: 'anonymous' | 'token' | 'agent' | 'user'; id: string | null; label: string | null; plugin?: boolean }
/** TES-361: where a synthetic request comes from. */
interface Dims { source: string; client: string | null; origin: string | null; tag: string | null; types: string[]; ua: string }
interface Profile {
  method: string; route: string; weight: number; ms: number; spread: number; bytes: number; dataset: boolean
  callers: [Caller, number][]; cacheable?: boolean; errors?: [number, number][]; queries?: [QueryDef, number][]; tools?: [string, number][]
}
interface Failure { share: number; status: number; code: string; message: string; hint: string }
interface QueryDef { text: string; ms: number; bytes: number; params: Record<string, unknown>; hitRate?: number; fail?: Failure }

const PARSE_HINT = 'GROQ-lite example: *[_type == "post" && slug.current == $slug][0]{title, author->{name}}'
/** The parser's own message for a query that does not parse. */
function parseMessage(text: string): string {
  try { parse(text); return 'Query does not parse' } catch (e) { return (e as Error).message }
}
const AGENT_DRAFT = '*[_type == "post" && publishedAt > $since] | order(publishedAt desc){title, "author": author->name, "topics": topics[]->title'

const Q = {
  settings: { text: '*[_type == "siteSettings" && $site in _sites][0]{"siteName": separe::locale(siteName, $lang), "tagline": separe::locale(tagline, $lang), "nav": navigation[]{"label": separe::locale(label, $lang), "href": coalesce(externalUrl, separe::url(page, $lang, $site))}}', ms: 0.9, bytes: 900, params: { site: 'main', lang: 'en' } },
  page: { text: '*[_id == $id][0]{_id, "title": separe::locale(title, $lang), "seo": seo{"title": separe::locale(metaTitle, $lang)}, "sections": separe::visible(sections)[]{_type, _key, variant, "heading": separe::locale(heading, $lang), "text": separe::locale(text, $lang), image, "items": items[]{_key, "title": separe::locale(title, $lang)}}}', ms: 2.4, bytes: 7400, params: { id: 'page-home', lang: 'en', site: 'main' } },
  post: { text: '*[_id == $id][0]{_id, _lang, title, publishedAt, mainImage, body, excerpt, "author": author->{name, role, avatar}, "topics": topics[]->{"title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site), color}, "related": *[_type == "post" && $site in _sites && _lang == ^._lang && _id != ^._id && count(categories[@._ref in ^.^.categories[]._ref]) > 0][0...3]{title, "href": separe::url(_id, $lang, $site)}}', ms: 4.8, bytes: 12800, params: { id: 'hello-world', lang: 'en', site: 'main' } },
  posts: { text: '*[_type == "post" && $site in _sites && !defined(_translationOf)] | order(publishedAt desc){"doc": separe::translation(_id, $lang)}.doc[defined(slug.current)]{_id, _lang, title, publishedAt, excerpt, mainImage, "href": separe::url(_id, $lang, $site), "author": author->name}', ms: 7.5, bytes: 18400, params: { lang: 'en', site: 'main' } },
  topic: { text: '*[_id == $id][0]{_id, "title": separe::locale(title, $lang), color, "posts": (*[_type == "post" && $site in _sites && count(topics[@._ref in separe::descendants(^.^._id)]) > 0] | order(publishedAt desc)){_id, title, "href": separe::url(_id, $lang, $site)}}', ms: 11, bytes: 5200, params: { id: 'topic-agents', lang: 'en', site: 'main' } },
  topics: { text: '*[_type == "topic" && !defined(mergedInto)] | order(order asc){_id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site), "parent": parent._ref, color}', ms: 1.8, bytes: 2100, params: { lang: 'en', site: 'main' } },
  slug: { text: '*[_type == "post" && slug.current == "hello-world"][0]{_id, title}', ms: 0.7, bytes: 180, params: {} },
  search: { text: '*[_type in ["post", "page"] && title match $q] | order(_updatedAt desc)[0...20]{_id, _type, title}', ms: 5.5, bytes: 2400, params: { q: 'agent*' }, hitRate: 0.15 },
  studioList: { text: '*[_type == $t]{_id, _type, _updatedAt, "title": title, "subtitle": author->name, "media": mainImage} | order(_updatedAt desc)[0...50]', ms: 3.2, bytes: 9600, params: { t: 'post' } },
  studioCount: { text: '{"drafts": count(*[_id in path("drafts.**")]), "published": count(*[!(_id in path("drafts.**"))])}', ms: 1.4, bytes: 60, params: {} },
  agentQuery: { text: '*[_type == "post"] | order(_updatedAt desc)[0...10]{_id, title, excerpt, _updatedAt}', ms: 2.1, bytes: 3100, params: {} },
  // TES-358: an agent's unfinished query (the closing brace is missing): every run fails to parse.
  agentDraft: { text: AGENT_DRAFT, ms: 0.3, bytes: 120, params: { since: '2026-01-01' },
    fail: { share: 1, status: 400, code: 'query_parse_error', message: parseMessage(AGENT_DRAFT), hint: PARSE_HINT } },
  agentDocs: { text: '*[_type == "post" && defined(author) && !(_id in path("drafts.**"))]{_id, title, "author": author->{name, role}, "topics": topics[]->{title, color}}', ms: 9, bytes: 41000, params: {} },
  // A reporting script exports every post with its related posts: unbounded, a subquery per post, large and slow.
  export: { text: '*[_type == "post"]{..., "author": author->, "related": *[_type == "post" && _id != ^._id && count(topics[@._ref in ^.^.topics[]._ref]) > 0]{_id, title, "slug": slug.current}}', ms: 240, bytes: 310_000, params: {}, hitRate: 0.3,
    fail: { share: 0.06, status: 422, code: 'query_too_expensive', message: 'Query is too expensive (more than 20,000,000 evaluation steps). Filter by _type/_id first, add a slice like [0...100], or avoid nested *[...] per result.', hint: 'SEPARE_QUERY_BUDGET sets the limit (evaluation steps per query), SEPARE_QUERY_MAX_RESULT_MB the result size' } },
  // The sitemap generator fetches whole page documents.
  sitemapPages: { text: '*[_type == "page" && defined(slug.current)]', ms: 6.5, bytes: 52_000, params: {} },
} satisfies Record<string, QueryDef>

const AGENT_QUERIES: [QueryDef, number][] = [[Q.agentQuery, 6], [Q.agentDocs, 3], [Q.post, 2], [Q.agentDraft, 1]]
const ANON: Caller = { kind: 'anonymous', id: null, label: null }

interface DemoOptions {
  projectId: string
  dataset?: string
  days?: number
  now?: number
  tokens: { read?: { id: string; label: string }; agent?: { id: string; label: string }; forms?: { id: string; label: string } }
  users?: { id: string; email: string }[]
  /**
   * 0.32: older history before `days`, per hour only (no request log, no per-minute rows), so usage shows several
   * months and long ranges are complete. Each hour is simulated with a sample of requests weighted to its volume.
   */
  historyDays?: number
  /** 0.32: the content today (per dataset); a daily snapshot history that grows towards it is written for usage. */
  content?: { dataset: string; documents: number; assets: number; assetBytes: number }[]
  /** TES-983: the library's files, for 100 days of media traffic (./demo-media.ts). */
  files?: DemoMediaFile[]
}

/** The mark in the analytics database of a project whose demo history was written (src/cli/seed/made.ts knows an older Demo site by it). */
export const demoHistoryMark = (projectId: string) => `demo:${projectId}`

/** The demo history of a project, in the analytics of this server. Nothing records in this process afterwards. */
export async function writeDemoAnalytics(app: App, o: DemoOptions): Promise<number> {
  const c = analytics(app)
  let n = 0, problem: string | undefined
  try { n = await generateDemoHistory(c.engine, o) } catch (e) { problem = (e as Error).message }
  problem ??= c.engine.health().problem?.message
  await c.close()
  // The content of the demo is whole without it.
  if (problem) { console.error(`[separe] The demo has no analytics history: ${problem}`); return 0 }
  return n
}

/** Write the demo history of a project, once. Returns the number of synthetic requests. */
export async function generateDemoHistory(store: Pick<AnalyticsEngine, 'mark' | 'setMark' | 'write' | 'setContentDay'>, o: DemoOptions): Promise<number> {
  // Once per project: seeding the same data dir again must not double the history.
  if (await store.mark(demoHistoryMark(o.projectId))) return 0
  const now = o.now ?? Date.now()
  const days = o.days ?? 14
  const ds = o.dataset ?? 'production'
  const rnd = prng(0x7e55e7a)
  const detailRnd = prng(0x51e7a11) // TES-357: its own stream, so the request volume stays what it was
  demoCounter = 0
  const read: Caller = o.tokens.read ? { kind: 'token', id: o.tokens.read.id, label: o.tokens.read.label } : ANON
  const agent: Caller = o.tokens.agent ? { kind: 'agent', id: o.tokens.agent.id, label: o.tokens.agent.label } : ANON
  const forms: Caller = o.tokens.forms ? { kind: 'token', id: o.tokens.forms.id, label: o.tokens.forms.label } : ANON
  const users: Caller[] = (o.users?.length ? o.users : [{ id: 'usr_demo', email: 'demo@example.com' }]).map((u) => ({ kind: 'user', id: u.id, label: u.email }))
  const desktop: Caller = { kind: 'agent', id: 'oauth-demo', label: 'Claude Desktop · demo@example.com' }
  const plugin: Caller = { kind: 'token', id: 'plugin-seo', label: 'SEO plugin (scheduled audit)', plugin: true }
  const dimRnd = prng(0x50ce5) // TES-361: its own stream
  const P: Profile[] = [
    { method: 'GET', route: '/p/:pid/:ver/data/query/:dataset', weight: 52, ms: 2.2, spread: 0.9, bytes: 6000, dataset: true, cacheable: true,
      callers: [[ANON, 0.82], [read, 0.12], [users[0], 0.06]],
      queries: [[Q.settings, 26], [Q.page, 18], [Q.post, 16], [Q.posts, 10], [Q.topics, 8], [Q.topic, 6], [Q.slug, 6], [Q.search, 3], [Q.studioList, 4], [Q.studioCount, 3]] },
    { method: 'POST', route: '/p/:pid/:ver/data/query/:dataset', weight: 5, ms: 3.5, spread: 0.8, bytes: 9000, dataset: true, cacheable: true, callers: [[users[0], 0.9], [read, 0.1]],
      queries: [[Q.studioList, 6], [Q.studioCount, 3], [Q.search, 1]] },
    // TES-358: the read token's scripts: a nightly-ish export and the sitemap generator.
    { method: 'POST', route: '/p/:pid/:ver/data/query/:dataset', weight: 0.5, ms: 6, spread: 0.6, bytes: 50000, dataset: true, callers: [[read, 1]],
      queries: [[Q.export, 1], [Q.sitemapPages, 3]] },
    { method: 'GET', route: '/images/:pid/:dataset/:file', weight: 17, ms: 4, spread: 1.1, bytes: 68000, dataset: true, callers: [[ANON, 1]], errors: [[404, 0.006]] },
    { method: 'GET', route: '/p/:pid/:ver/routes/:dataset/resolve', weight: 8, ms: 1.1, spread: 0.6, bytes: 420, dataset: true, callers: [[ANON, 0.9], [read, 0.1]], errors: [[404, 0.03]] },
    { method: 'GET', route: '/p/:pid/:ver/data/doc/:dataset/:ids', weight: 4, ms: 0.9, spread: 0.6, bytes: 3800, dataset: true, callers: [[ANON, 0.6], [read, 0.4]], errors: [[404, 0.01]] },
    { method: 'GET', route: '/p/:pid/:ver/routes/:dataset/sitemap.xml', weight: 0.6, ms: 6, spread: 0.5, bytes: 14000, dataset: true, callers: [[ANON, 1]] },
    { method: 'POST', route: '/p/:pid/:ver/data/actions/:dataset', weight: 1.6, ms: 9, spread: 0.7, bytes: 1500, dataset: true, callers: [[users[0], 0.7], [agent, 0.3]], errors: [[422, 0.04], [409, 0.01]] },
    { method: 'POST', route: '/mcp', weight: 2.6, ms: 7, spread: 1, bytes: 2600, dataset: false, callers: [[agent, 0.75], [desktop, 0.25]], errors: [[401, 0.004]],
      tools: [['query', 30], ['get_document', 18], ['get_project_context', 8], ['create_document', 7], ['edit_document', 12], ['publish', 3], ['upload_asset', 2], ['get_analytics_overview', 3], ['list_analytics_queries', 2], ['list_submissions', 4]] },
    { method: 'POST', route: '/p/:pid/:ver/forms/:dataset/:type', weight: 0.35, ms: 14, spread: 0.5, bytes: 300, dataset: true, callers: [[forms, 1]], errors: [[422, 0.08]] },
    { method: 'GET', route: '/v1/projects/:pid', weight: 2.2, ms: 1.2, spread: 0.5, bytes: 2400, dataset: false, callers: users.map((u) => [u, 1 / users.length] as [Caller, number]) },
    { method: 'GET', route: '/v1/projects/:pid/schema', weight: 1.2, ms: 1.6, spread: 0.5, bytes: 22000, dataset: false, callers: [[users[0], 1]] },
    { method: 'POST', route: '/p/:pid/:ver/assets/images/:dataset', weight: 0.25, ms: 120, spread: 0.6, bytes: 900, dataset: true, callers: [[users[0], 0.8], [agent, 0.2]] },
    { method: 'GET', route: '(unmatched)', weight: 1.1, ms: 0.4, spread: 0.4, bytes: 90, dataset: false, callers: [[ANON, 1]], errors: [[404, 1]] },
    // TES-361: a plugin's scheduled job (internal dispatch) that writes SEO fields to pages.
    { method: 'POST', route: '/p/:pid/:ver/data/mutate/:dataset', weight: 0.3, ms: 11, spread: 0.5, bytes: 700, dataset: true, callers: [[plugin, 1]], errors: [[409, 0.02]] },
  ]
  const totalWeight = P.reduce((a, p) => a + p.weight, 0)
  const b = newBatch()
  const minuteFrom = now - 3 * 86400_000
  const rawFrom = now - 2 * 86400_000
  const start = Math.floor((now - days * 86400_000) / 60000) * 60000
  const deploy = now - 5 * 86400_000 + 3 * 3600_000
  const outage = Math.floor((now - 2 * 86400_000) / 3600000) * 3600000 + 3 * 3600_000
  const day = 86400_000
  let total = 0
  let rawLeft = 0
  /** One synthetic request at a random moment of [t, t + span), counted `w` times (w > 1: an hour of the older history). */
  const emit = (R: () => number, t: number, span: number, w: number, n: number) => {
    let pw = R() * totalWeight
    let p = P[0]
    for (const x of P) { pw -= x.weight; if (pw <= 0) { p = x; break } }
    const ts = t + Math.floor(R() * span)
    const caller = pick(R, p.callers)
    let status = 200
    for (const [code, share] of p.errors ?? []) if (R() < share) { status = code; break }
    if (p.route === '/p/:pid/:ver/data/query/:dataset' && ts >= outage && ts < outage + 20 * 60000 && R() < 0.35) status = 500
    let ms = p.ms * Math.exp(gauss(R) * p.spread)
    let cache: string | null = null
    let q: QueryDef | null = null
    let qFail: Failure | null = null
    const tool = p.tools ? pick(R, p.tools.map(([n, w]) => [n, w] as [string, number])) : null
    // The MCP query tool runs the agents' queries (a failing query is a tool error; the /mcp request itself is 200).
    const queries = p.queries ?? (tool === 'query' ? AGENT_QUERIES : null)
    if (queries) {
      q = pick(R, queries)
      ms = q.ms * Math.exp(gauss(R) * 0.7)
      if (q === Q.topic && ts >= deploy && ts < deploy + 30 * 3600_000) ms *= 22 // the regression after the deploy, fixed a day later
      if (q === Q.posts && ts >= deploy) ms *= 1.6
      if (q.fail && status < 400 && R() < q.fail.share) {
        qFail = q.fail
        ms = q.fail.status === 400 ? 0.2 + R() * 0.3 : ms * 1.4
        if (p.queries) status = q.fail.status
      }
      const hit = !qFail && caller.kind !== 'user' && R() < (q.hitRate ?? 0.78)
      cache = hit ? 'hit' : 'miss'
      if (hit) ms = 0.15 + R() * 0.4
      if (status >= 400 || qFail) cache = null
      if (status >= 500) qFail = { share: 1, status: 500, code: 'internal_error', message: 'Internal server error', hint: 'The server log has the details for this errorId' }
    }
    if (caller.kind === 'anonymous' && p.cacheable && status === 200 && R() < 0.18) status = 304
    let fw: string | null = null, rule = ''
    if (p.route === '(unmatched)' && R() < 0.4) { fw = 'block'; status = 403; rule = 'ai-training/ai-training' }
    else if (caller.kind === 'anonymous' && p.queries && t > now - 4 * day && R() < 0.004) { fw = 'rate_limit'; status = 429; rule = 'anon-query-limit'; cache = null; q = null; qFail = null }
    const bytes = status === 304 ? 0 : status >= 400 || qFail ? 120 : Math.round((q?.bytes ?? p.bytes) * (0.6 + R() * 0.8))
    const dims = demoDims(dimRnd, p, caller, q, caller === desktop)
    record(b, { pid: o.projectId, ts, minute: w === 1 && ts >= minuteFrom, cubeMinute: w === 1 && ts >= now - 2 * 86400_000, ds: p.dataset || q ? ds : '', p, caller, status, ms, bytes, cache, fw, rule, q, qFail, tool, dims, w })
    if (tool) {
      const outcome = tool === 'publish' && caller === agent ? (R() < 0.5 ? 'denied' : 'approval_required') : status >= 400 || qFail ? 'error' : R() < 0.015 ? 'error' : 'ok'
      const k = o.projectId + SEP + Math.floor(ts / 3600000) * 3600 + SEP + tool + SEP + (caller === desktop ? 'personal' : 'token') + ':' + caller.id + SEP + outcome
      const m = b.mcp.get(k)
      if (!m) b.mcp.set(k, { credKind: caller === desktop ? 'personal' : 'token', label: caller.label, n: w, msSum: ms * w })
      else { m.n += w; m.msSum += ms * w }
    }
    const sampled = w === 1 && rawLeft > 0 && R() < 6 / Math.max(6, n)
    if (sampled) rawLeft--
    // TES-919: a slow request is always in the log: they are rare, so a sample of them would leave the Slow chip nearly
    // empty for some start times.
    if (sampled || (w === 1 && t >= rawFrom && ms >= ANALYTICS_DEFAULTS.slowQueryMs)) {
      b.raw.push({
        ts, project: o.projectId, dataset: p.dataset ? ds : null, method: p.method, route: p.route, grp: groupOf(p.route), status, ms, bytes, cache, principal: caller.kind,
        actor: caller.id, actorLabel: caller.label, tool, fwAction: fw, fwRule: fw ? rule : null, ip: caller.kind === 'anonymous' ? `203.0.113.0` : '198.51.100.0',
        ua: dims.ua,
        fp: q ? fingerprint(q.text).id : null, params: null,
        ...demoDetails(detailRnd, { pid: o.projectId, ds, p, q, caller, status, ms, cache, fw, rule, ts, tool, fail: qFail }),
        referer: dims.origin, tag: dims.tag, client: dims.client, origin: dims.origin, source: dims.source, types: joinTypes(dims.types) || null,
      })
    }
    total += w
  }
  /** Requests per minute at a moment: a daily curve (peak mid-afternoon UTC), weekends at 60%, growing over the history. */
  const histStart = Math.floor((start - (o.historyDays ?? 0) * day) / 3600_000) * 3600_000
  const rateAt = (t: number) => {
    const d = new Date(t)
    const hour = d.getUTCHours() + d.getUTCMinutes() / 60
    const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6
    const growth = histStart < start ? 0.45 + 0.55 * ((t - histStart) / (now - histStart)) : 0.75 + 0.25 * ((t - start) / (now - start)) // traffic grows over the period
    return (6 + 34 * Math.max(0, Math.sin(((hour - 6) / 24) * 2 * Math.PI)) ** 1.6) * (weekend ? 0.6 : 1) * growth
  }
  // 0.32: the older history, one hour at a time: a sample of up to 20 requests, each counted for its share of the hour.
  const histRnd = prng(0x0a11e57) // its own stream: the detailed days stay what they were
  for (let t = histStart; t < start; t += 3600_000) {
    const total = poisson(histRnd, rateAt(t + 1800_000) * 60)
    const samples = Math.min(total, 20)
    for (let i = 0; i < samples; i++) emit(histRnd, t, 3600_000, Math.floor(total / samples) + (i < total % samples ? 1 : 0), 0)
    for (const [action, rule, mean] of [['block', 'ai-training/ai-training', 9], ['rate_limit', 'protect-forms', 0.4]] as const) {
      const k = o.projectId + SEP + t / 1000 + SEP + 'website' + SEP + action + SEP + rule
      const v = poisson(histRnd, mean)
      if (v) b.firewall.set(k, (b.firewall.get(k) ?? 0) + v)
    }
    if (b.dimHour!.size > 40000 || b.hour.size > 20000) { await store.write(b); clear(b) }
  }
  // Walk minutes: a request rate with a daily curve (peak mid-afternoon UTC) and weekends at 60%.
  for (let t = start; t < now; t += 60000) {
    const d = new Date(t)
    const n = poisson(rnd, rateAt(t))
    rawLeft = t >= rawFrom ? Math.min(6, n) : 0 // ≤ 6 raw rows per minute for the last 2 days, and every slow request
    for (let i = 0; i < n; i++) emit(rnd, t, 60000, 1, n)
    // The website's firewall helper reports what it blocked at the edge (aggregated per hour).
    if (d.getUTCMinutes() === 0) {
      const k = o.projectId + SEP + t / 1000 + SEP + 'website' + SEP + 'block' + SEP + 'ai-training/ai-training'
      b.firewall.set(k, (b.firewall.get(k) ?? 0) + poisson(rnd, 9))
      const k2 = o.projectId + SEP + t / 1000 + SEP + 'website' + SEP + 'rate_limit' + SEP + 'protect-forms'
      if (rnd() < 0.15) b.firewall.set(k2, (b.firewall.get(k2) ?? 0) + 1 + Math.floor(rnd() * 4))
    }
    if (b.raw.length > 5000 || b.minute.size > 20000 || b.routeMinute.size > 20000 || b.dimMinute!.size > 40000 || b.dimHour!.size > 40000) { await store.write(b); clear(b) }
  }
  await store.write(b)
  if (o.files?.length) await store.write({ ...newBatch(), media: demoMediaTraffic({ projectId: o.projectId, files: o.files, now, days: 100, rnd: prng(0x3ed1a) }) })
  if (o.content?.length) await demoContent(store, o.projectId, o.content, histStart, now)
  await store.setMark(demoHistoryMark(o.projectId), new Date(now).toISOString())
  return total
}

/** 0.32: a daily content snapshot per dataset from `from` to today, growing to today's counts (usage by month). */
async function demoContent(store: Pick<AnalyticsEngine, 'setContentDay'>, pid: string, content: NonNullable<DemoOptions['content']>, from: number, now: number) {
  const days = Math.max(1, Math.round((now - from) / 86400_000))
  for (let i = days; i >= 0; i--) {
    const t = now - i * 86400_000
    const share = 0.55 + 0.45 * (1 - i / days) ** 1.3
    await store.setContentDay(pid, new Date(t).toISOString().slice(0, 10), content.map((x) => ({
      dataset: x.dataset, documents: Math.round(x.documents * share), assets: Math.round(x.assets * share), assetBytes: Math.round(x.assetBytes * share),
    })), t)
  }
}

function record(b: Batch, r: { pid: string; ts: number; minute: boolean; cubeMinute: boolean; ds: string; p: Profile; caller: Caller; status: number; ms: number; bytes: number; cache: string | null; fw: string | null; rule: string; q: QueryDef | null; qFail: Failure | null; tool: string | null; dims: Dims; w?: number }) {
  const w = r.w ?? 1 // how many requests this one stands for (the older history)
  const grp = groupOf(r.p.route)
  const hour = Math.floor(r.ts / 3600000) * 3600
  // TES-362: the filterable rollups (per minute for the last 48 hours, per hour for the whole history).
  const d = r.dims
  const dk = SEP + r.ds + SEP + grp + SEP + r.caller.kind + SEP + d.source + SEP + (d.origin ?? '') + SEP + (d.client ?? '') + SEP + (d.tag ?? '') + SEP + r.p.method + SEP + r.p.route + SEP + r.status
    + SEP + (r.cache ?? '') + SEP + (r.fw ?? '') + SEP + (r.tool ?? '') + SEP + (r.caller.id ?? '') + SEP + joinTypes(d.types)
  const cubeKeys: [Map<string, any>, number][] = [[b.dimHour!, hour]]
  if (r.cubeMinute) cubeKeys.push([b.dimMinute!, Math.floor(r.ts / 60000) * 60])
  for (const [map, bucket] of cubeKeys) {
    const k = r.pid + SEP + bucket + dk
    let x = map.get(k)
    if (!x) map.set(k, (x = { n: 0, msSum: 0, msMax: 0, bytes: 0, hist: new Map() }))
    x.n += w; x.msSum += r.ms * w; if (r.ms > x.msMax) x.msMax = r.ms; x.bytes += r.bytes * w
    addHist(x.hist, r.ms, w)
  }
  if (r.caller.id) b.labels!.set(r.pid + SEP + r.caller.id, { kind: r.caller.kind, label: r.caller.label, last: r.ts })
  const keys: [Map<string, ReturnType<typeof emptyRollup>>, number][] = [[b.hour, hour]]
  if (r.minute) keys.push([b.minute, Math.floor(r.ts / 60000) * 60])
  for (const [map, bucket] of keys) {
    const k = r.pid + SEP + bucket + SEP + r.ds + SEP + grp + SEP + r.caller.kind
    let x = map.get(k)
    if (!x) map.set(k, (x = emptyRollup()))
    addTo(x, r.status, r.ms, r.bytes, r.cache, r.fw, w)
  }
  // WS-A (TES-255): route and query statistics per minute too, for the recent days (compaction keeps 48 hours).
  const statKeys: [Map<string, any>, number][] = [[b.route, hour]]
  if (r.minute) statKeys.push([b.routeMinute, Math.floor(r.ts / 60000) * 60])
  for (const [map, bucket] of statKeys) {
    const rk = r.pid + SEP + bucket + SEP + r.ds + SEP + r.p.method + SEP + r.p.route + SEP + grp
    let ra = map.get(rk)
    if (!ra) map.set(rk, (ra = { n: 0, s4: 0, s5: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, hist: new Map() }))
    ra.n += w; if (r.status >= 500) ra.s5 += w; else if (r.status >= 400) ra.s4 += w
    ra.msSum += r.ms * w; if (r.ms > ra.msMax) ra.msMax = r.ms; ra.bytes += r.bytes * w
    if (r.cache === 'hit') ra.hit += w; else if (r.cache === 'miss') ra.miss += w
    addHist(ra.hist, r.ms, w)
  }
  if (r.fw) { const fk = r.pid + SEP + hour + SEP + 'cms' + SEP + r.fw + SEP + r.rule; b.firewall.set(fk, (b.firewall.get(fk) ?? 0) + w) }
  if (r.q && r.status !== 429) {
    const f = fingerprint(r.q.text)
    const qKeys: [Map<string, any>, number][] = [[b.query, hour]]
    if (r.minute) qKeys.push([b.queryMinute, Math.floor(r.ts / 60000) * 60])
    for (const [map, bucket] of qKeys) {
      const k = r.pid + SEP + bucket + SEP + r.ds + SEP + f.id
      let a = map.get(k)
      if (!a) map.set(k, (a = { n: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, bypass: 0, errors: 0, hist: new Map() }))
      a.n += w; a.msSum += r.ms * w; if (r.ms > a.msMax) a.msMax = r.ms; a.bytes += r.bytes * w
      if (r.qFail) a.errors += w; else if (r.cache === 'hit') a.hit += w; else a.miss += w
      addHist(a.hist, r.ms, w)
    }
    const mk = r.pid + SEP + f.id
    const m = b.queryMeta.get(mk)
    if (!m) b.queryMeta.set(mk, { text: f.text, sample: r.q.text, params: null, first: r.ts, last: r.ts })
    else { m.first = Math.min(m.first, r.ts); m.last = Math.max(m.last, r.ts) }
    const caller = r.caller.kind + ':' + (r.caller.id ?? 'anonymous')
    const ck = r.pid + SEP + f.id + SEP + caller
    const c = b.callers.get(ck)
    if (!c) b.callers.set(ck, { kind: r.caller.kind, label: r.caller.label, n: w, msSum: r.ms * w, last: r.ts })
    else { c.n += w; c.msSum += r.ms * w; c.last = Math.max(c.last, r.ts) }
    // TES-358: callers and errors per hour.
    const hk = r.pid + SEP + hour + SEP + r.ds + SEP + f.id
    addCallerHour(b, hk + SEP + caller, r.caller.kind, r.caller.label, w, r.ms * w, r.qFail ? w : 0)
    if (r.qFail) addQueryError(b, hk + SEP + r.qFail.code, r.qFail.status, r.qFail.message, r.qFail.hint, w, r.ts)
  }
}

function clear(b: Batch) {
  b.raw.length = 0
  for (const m of [b.minute, b.hour, b.route, b.routeMinute, b.query, b.queryMinute, b.queryMeta, b.callers, b.mcp, b.firewall, b.callerHour, b.queryErrors, b.dimHour, b.dimMinute, b.labels]) m?.clear()
}

function prng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
function gauss(rnd: () => number) { return Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd()) }
function poisson(rnd: () => number, l: number) {
  if (l > 30) return Math.max(0, Math.round(l + Math.sqrt(l) * gauss(rnd)))
  let k = 0, p = 1
  const L = Math.exp(-l)
  do { k++; p *= rnd() } while (p > L)
  return k - 1
}
function pick<T>(rnd: () => number, xs: [T, number][]): T {
  const total = xs.reduce((a, x) => a + x[1], 0)
  let w = rnd() * total
  for (const [v, x] of xs) { w -= x; if (w <= 0) return v }
  return xs[xs.length - 1][0]
}

// ------------------------------------------------------------------------------------------------ TES-361
const WEBSITE = 'http://localhost:3000'
const STUDIO = 'http://localhost:4400'
const UA = {
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  gptbot: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
}
const BROWSERS: [[string, string], number][] = [[['chrome/131', UA.chrome], 0.6], [['safari/18', UA.safari], 0.25], [['firefox/133', UA.firefox], 0.15]]
/** The page tag the example website sends with each of its queries. */
const PAGE_TAG = new Map<QueryDef, string>([[Q.settings, 'website.layout'], [Q.page, 'website.page'], [Q.post, 'website.blog.post'], [Q.posts, 'website.blog.index'], [Q.topics, 'website.topics'],
  [Q.topic, 'website.topic'], [Q.slug, 'website.blog.post'], [Q.search, 'website.search']])
const STUDIO_TAG = new Map<QueryDef, string>([[Q.studioList, 'studio.desk.list'], [Q.studioCount, 'studio.dashboard'], [Q.search, 'studio.search'], [Q.page, 'studio.presentation'], [Q.post, 'studio.document']])

function demoDims(rnd: () => number, p: Profile, caller: Caller, q: QueryDef | null, desktop: boolean): Dims {
  const route = p.route
  const types = q ? queryTypes(q.text, q.params) : route.includes('/data/doc/') || route.includes('/data/actions/') ? ['post'] : route.includes('/data/mutate/') ? ['page']
    : route.includes('/forms/') ? ['contactSubmission'] : route.includes('/assets/images/') ? ['separe.imageAsset'] : []
  let client: string | null = null, origin: string | null = null, tag: string | null = null, ua = 'node'
  const studio = (t: string | null) => { client = 'separe-studio/0.32'; origin = STUDIO; tag = t; ua = UA.chrome }
  if (caller.plugin) { tag = 'plugin.seo.audit'; ua = 'separe-plugin' }
  else if (route === '/mcp') { client = desktop ? 'claude-ai/0' : 'claude-code/2'; ua = desktop ? 'Claude-User' : 'claude-code/2.1.4' }
  else if (route === '(unmatched)') { const x = rnd(); [client, ua] = x < 0.45 ? ['gptbot/1', UA.gptbot] : x < 0.75 ? ['python-requests/2', 'python-requests/2.32.3'] : ['curl/8', 'curl/8.7.1'] }
  else if (route.endsWith('/sitemap.xml')) { client = 'googlebot/2'; ua = UA.googlebot }
  else if (route.startsWith('/images/')) { const [c, u] = pick(rnd, BROWSERS); client = c; ua = u; origin = WEBSITE }
  else if (caller.kind === 'user') {
    if (route.endsWith('/schema') && rnd() < 0.4) { client = 'separe-cli/0.32'; tag = 'cli.schema'; ua = 'separe-cli/0.32.0 node/22.11.0' }
    else studio(q ? STUDIO_TAG.get(q) ?? 'studio.query' : route.includes('/data/actions/') ? 'studio.document.publish' : route.includes('/assets/') ? 'studio.media.upload' : route.endsWith('/schema') ? 'studio.schema' : 'studio.project')
  } else if (caller.kind === 'agent') { client = 'claude-code/2'; ua = 'claude-code/2.1.4' }
  else if (route.includes('/forms/')) { client = 'separe-js/0.32'; tag = 'website.contact'; ua = 'separe-js/0.32.0 node/22.11.0' }
  else if (caller.kind === 'token') {
    // The read token: the website's build and the team's scripts.
    if (q === Q.export) { client = 'node/22'; tag = 'scripts.export'; ua = 'node' }
    else if (q === Q.sitemapPages) { client = 'node/22'; tag = 'scripts.sitemap'; ua = 'node' }
    else if (route.includes('/data/doc/')) { client = 'curl/8'; ua = 'curl/8.7.1' }
    else { client = 'separe-js/0.32'; tag = 'website.build'; ua = 'separe-js/0.32.0 node/22.11.0' }
  } else {
    // Anonymous: the example website. Pages render on its server (no Origin); search runs in the browser.
    const browser = q === Q.search ? rnd() < 0.9 : rnd() < 0.2
    client = 'separe-js/0.32'
    tag = q ? PAGE_TAG.get(q) ?? 'website.page' : route.endsWith('/resolve') ? 'website.routing' : route.includes('/data/doc/') ? 'website.preview' : null
    if (browser) { origin = WEBSITE; ua = pick(rnd, BROWSERS)[1] } else ua = 'separe-js/0.32.0 node/22.11.0'
  }
  // TES-764: the unmatched requests are anonymous probes of addresses Separe never serves, tagged as scanner traffic
  // like the collector tags them (hidden in Analytics by default, shown with "Show scanners").
  const stray = route === '(unmatched)'
  const source = caller.plugin ? 'plugin' : sourceOf({ path: route === '/mcp' ? '/mcp' : route, client, origin, selfOrigin: origin === STUDIO, internal: false, ua,
    anonymous: stray && caller.kind === 'anonymous', stray })
  return { source, client, origin, tag, types, ua }
}

// ------------------------------------------------------------------------------------------------ TES-357
const SCANNER_PATHS = ['/wp-login.php', '/.env', '/xmlrpc.php', '/wp-admin/setup-config.php', '/.git/config', '/admin/config.php', '/phpmyadmin/', '/api/v1/users']
const SLUGS = ['hello-world', 'agents-in-the-cms', 'release-notes-0-30', 'how-we-cache', 'groq-tips', 'welcome']
const VERSION = 'v2025-02-19'
let demoCounter = 0

/** Realistic always-on fields for a synthetic request log row: request id, actual path, query string, error details, timing. */
function demoDetails(rnd: () => number, r: { pid: string; ds: string; p: Profile; q: QueryDef | null; caller: Caller; status: number; ms: number; cache: string | null; fw: string | null; rule: string; ts: number; tool: string | null; fail: Failure | null }) {
  const slug = SLUGS[Math.floor(rnd() * SLUGS.length)]
  const path = r.p.route === '(unmatched)' ? SCANNER_PATHS[Math.floor(rnd() * SCANNER_PATHS.length)]
    : r.p.route.replace(':pid', r.pid).replace(':ver', VERSION).replace(':dataset', r.ds).replace(':ids', `post-${slug}`).replace(':type', 'contact')
      .replace(':file', `image-${(0x9e3779b9 * (1 + Math.floor(rnd() * 40)) >>> 0).toString(16)}-1600x900.jpg`)
  let qs: string | null = null
  if (r.q && r.p.method === 'GET') {
    const sp = new URLSearchParams({ query: r.q.text })
    for (const [k, v] of Object.entries(r.q.params)) sp.set(`$${k}`, JSON.stringify(v))
    qs = sp.toString()
  } else if (r.p.route.endsWith('/resolve')) qs = `path=${encodeURIComponent(`/blog/${slug}`)}&lang=en&site=main`
  else if (r.p.route.startsWith('/images/')) qs = `w=${[640, 960, 1280, 1600][Math.floor(rnd() * 4)]}&fm=webp&q=75`
  const website = r.caller.kind === 'anonymous' && r.p.route !== '(unmatched)'
  const id = (++demoCounter).toString(36).padStart(5, '0')
  const rid = r.caller.kind === 'anonymous' && website && rnd() < 0.5 ? `vercel-fra1::${id}${Math.floor(rnd() * 1e6).toString(36)}` : `demo${(r.ts % 1e8).toString(36)}-${id}`
  // Timing: auth, then the query phases on query routes; the handler takes the rest.
  const timing: { name: string; start: number; ms: number }[] = []
  const auth = r.caller.kind === 'anonymous' ? 0.02 + rnd() * 0.05 : 0.08 + rnd() * 0.3
  timing.push({ name: 'auth', start: round2(0.04 + rnd() * 0.05), ms: round2(auth) })
  if (r.q && r.status < 400) {
    const start = round2(0.1 + auth + rnd() * 0.1)
    const parse = 0.01 + rnd() * 0.03
    if (r.cache === 'hit') timing.push({ name: 'query.parse', start, ms: round2(parse) }, { name: 'query.cache', start: round2(start + parse), ms: round2(Math.max(0.01, r.ms * 0.25)) })
    else {
      const evalMs = Math.max(0.05, r.ms * (0.7 + rnd() * 0.15))
      const ser = Math.max(0.01, r.ms * 0.08)
      timing.push({ name: 'query.parse', start, ms: round2(parse) }, { name: 'query.evaluate', start: round2(start + parse), ms: round2(evalMs) }, { name: 'query.serialize', start: round2(start + parse + evalMs), ms: round2(ser) })
    }
  }
  // The phases are part of the total: scale them down when a fast request (a cache hit) took less than they add up to.
  const end = Math.max(...timing.map((t) => t.start + t.ms))
  if (end > r.ms * 0.95) { const k = (r.ms * 0.9) / end; for (const t of timing) { t.start = round2(t.start * k); t.ms = round2(t.ms * k) } }
  // TES-358's failing queries carry their own code, message and hint (4xx); server errors get an errorId and a stack.
  const e = r.fail && r.status >= 400 && r.status < 500 ? { error: r.fail.code, errMessage: r.fail.message, errHint: r.fail.hint } : demoError(rnd, r.status, r.p, r.fw, r.rule, path)
  return {
    rid, path, qs, referer: website && rnd() < 0.7 ? 'https://www.example.com' : r.caller.kind === 'user' ? 'http://localhost:4400' : null,
    reqBytes: r.p.method === 'POST' ? Math.round((r.q ? 260 : r.p.route.includes('/assets/') ? 480_000 : 1200) * (0.6 + rnd() * 0.8)) : null,
    timing: JSON.stringify(timing), ...e,
  }
}

function demoError(rnd: () => number, status: number, p: Profile, fw: string | null, rule: string, path: string) {
  if (status < 400) return { error: null }
  if (fw === 'block') return { error: 'firewall_blocked', errMessage: `Request blocked by firewall rule "${rule}"`, errDetails: JSON.stringify({ ruleId: rule }), errHint: 'If this is your own traffic, a project admin can explain the match with the firewall test console (Settings › Firewall, Test) and add an allow rule' }
  if (fw === 'rate_limit') return { error: 'firewall_rate_limited', errMessage: `Too many requests: limited to 120 per minute by firewall rule "${rule}"`, errDetails: JSON.stringify({ ruleId: rule, limit: 120, windowSeconds: 60, retryAfter: 12 }), errHint: 'Retry after 12s. Servers that call the API often should use an API token' }
  if (status >= 500) {
    const errorId = Math.floor(rnd() * 2 ** 40).toString(36).padStart(8, '0')
    if (status === 503) return { error: 'internal_error', errMessage: 'SQLITE_BUSY: database is locked', errHint: 'The server log has the details for this errorId', errDetails: JSON.stringify({ errorId }), errorId,
      errStack: 'Error: SQLITE_BUSY: database is locked\n    at StatementSync.all (node:sqlite)\n    at SqliteStore.load (src/store/sqlite/store.ts:212:31)\n    at ContentService.viewFor (src/content/service.ts:288:24)\n    at ContentService.#queryCached (src/content/service.ts:436:23)' }
    return { error: 'internal_error', errMessage: 'Cannot read properties of undefined (reading \'_ref\')', errHint: 'The server log has the details for this errorId', errDetails: JSON.stringify({ errorId }), errorId,
      errStack: 'TypeError: Cannot read properties of undefined (reading \'_ref\')\n    at deref (src/query/evaluate.ts:512:18)\n    at evaluate (src/query/evaluate.ts:140:12)\n    at ContentService.#queryCached (src/content/service.ts:452:16)' }
  }
  if (status === 404) return p.route === '(unmatched)' ? { error: 'not_found', errMessage: `No route for GET ${path}` }
    : p.route.startsWith('/images/') ? { error: 'not_found', errMessage: 'Asset not found', errHint: 'Check the asset id; deleted assets are gone from the CDN after the cache expires' }
    : p.route.endsWith('/resolve') ? { error: 'not_found', errMessage: 'No document at this path', errHint: 'Check the slug and the language prefix; GET …/routes/:dataset lists every route' }
    : { error: 'not_found', errMessage: 'Document post-missing not found' }
  if (status === 400) return { error: 'query_parse_error', errMessage: 'Expected "]" at position 41', errDetails: JSON.stringify({ pos: 41 }), errHint: 'GROQ-lite example: *[_type == "post" && slug.current == $slug][0]{title, author->{name}}' }
  if (status === 401) return { error: 'invalid_token', errMessage: 'Unknown or expired API token' }
  if (status === 409) return { error: 'revision_mismatch', errMessage: 'The document changed since you read it (ifRevisionID does not match)', errHint: 'Read the document again and retry the patch with its new _rev' }
  if (status === 422) return p.route.includes('/forms/')
    ? { error: 'validation_failed', errMessage: 'The submission is not valid', errDetails: JSON.stringify({ errors: [{ path: 'email', message: 'Must be a valid email address' }] }), errHint: 'Fix the fields listed in details.errors and submit again' }
    : { error: 'validation_failed', errMessage: 'Document post-draft is not valid: title is required', errDetails: JSON.stringify({ errors: [{ path: 'title', message: 'Required' }] }), errHint: 'Fill in the required fields, or save as a draft (drafts are not validated strictly)' }
  return { error: 'bad_request', errMessage: 'Bad request' }
}
const round2 = (v: number) => Math.round(v * 100) / 100
