// TES-563: the link check. The links between the project's own pages are resolved against the route index whenever
// somebody looks: no request goes out. Links to other websites are asked over HTTP by a background job, only where the
// project turned that on (the option `externalLinks`), and only links of published, public pages.
import { createHash } from 'node:crypto'
import { resolveSettings } from '../studio/lib/settings.js'
import { extract } from '../studio/lib/extract.js'
import { LINK_PROBLEMS, linksIn, readLink } from '../studio/lib/links.js'
import { byIds, coreRows, loadDocs, originOf, sitesOf } from './data.js'
import { SeoError } from './error.js'
import { loadSiteDefaults } from './site.js'
import { pageOf } from '../studio/lib/site.js'

const STEP = 500
const DAY = 86_400_000
/** A link that answered is asked again after this long; one that did not is asked again in the next daily run. */
const FRESH_MS = 6 * DAY
const KEEP_MS = 30 * DAY
/** One run asks at most this many links, this many websites at once, and one website this often. */
const MAX_LINKS = 2000
const MAX_PER_HOST = 200
const HOSTS_AT_ONCE = 6
const HOST_GAP_MS = 300
const RUN_MS = 12 * 60_000
const AGENT = 'Mozilla/5.0 (compatible; SepareLinkCheck/1.0)'
const pause = (ms = 0) => new Promise((r) => (ms ? setTimeout(r, ms) : setImmediate(r)))

// ------------------------------------------------------------------ what the pages link to

/** The links of a document and its name, kept with the caller's view until the document has another revision. */
function keptLinks(ctx, seoField) {
  const kept = ctx.content.memo(`links:${seoField}`, (prev) => {
    for (const id of prev?.changed ?? []) prev.value.delete(id)
    return prev?.value ?? new Map()
  }, { perspective: 'published' })
  return (doc, lang) => {
    let e = kept.get(doc._id)
    if (e?.rev !== doc._rev) {
      const named = ctx.schema?.titleField?.(doc._type)
      e = { rev: doc._rev, links: linksIn(doc, { seoField }), title: extract(doc, { seoField, locale: lang ?? undefined, text: false, titleField: named }).title.value || doc._id }
      kept.set(doc._id, e)
    }
    return e
  }
}

/** The websites' hosts: host → site id. A language on a domain of its own is found in its pages' addresses. */
function hostsOf(ctx, rows, site) {
  const hosts = new Map()
  for (const s of sitesOf(ctx)) { try { hosts.set(new URL(s.url).host.toLowerCase(), s.id) } catch { /* no address */ } }
  for (const r of rows) { const m = /^https?:\/\/([^/?#]+)/i.exec(r.url); if (m && !hosts.has(m[1].toLowerCase())) hosts.set(m[1].toLowerCase(), site) }
  return hosts
}

/** Answers what the route index says about an internal link, once per address. */
function resolver(ctx) {
  const seen = new Map()
  return (at, site) => {
    const key = `${at.host}\u0000${site}\u0000${at.path}`
    if (!seen.has(key)) {
      let r = null
      try { r = ctx.routes.resolve({ path: at.path, ...(at.host ? { host: at.host } : {}), ...(site ? { site } : {}) }, { perspective: 'published' }) } catch { /* not an address the index can read */ }
      seen.set(key, r)
    }
    return seen.get(key)
  }
}

const lastSegment = (path) => decodeURIComponent(path.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').at(-1) ?? '').toLowerCase().replace(/\.html?$/, '')
const pathOf = (url) => { try { const u = new URL(url); return `${u.pathname}${u.search}` } catch { return url } }
/** The one page whose address ends like the missing one: where it most likely went. */
function suggester(rows) {
  const by = new Map()
  for (const r of rows) {
    let seg = ''
    try { seg = lastSegment(pathOf(r.url)) } catch { continue }
    if (seg) by.set(seg, by.has(seg) && by.get(seg) !== r ? null : r)
  }
  return (path) => { try { return by.get(lastSegment(path)) ?? null } catch { return null } }
}

/** The finding about one link, or null: `status` is what the web answered earlier (external links and own files). */
function judge(link, { hosts, site, resolve, published, listed, statusOf, suggest, originFor }) {
  if (link.ref) return published(link.ref) ? null : { code: 'unpublished' }
  const at = readLink(link.href, hosts)
  if (!at) return null
  const web = at.kind === 'web' ? at.url : originFor(at.host) ? `${originFor(at.host)}${at.path}` : null
  const s = web ? statusOf(web) : null
  const answered = s?.s === 'broken' ? { code: 'broken', status: s.c ?? null, reason: s.e ?? null, checkedAt: s.at }
    : s?.s === 'down' && s.n >= 2 ? { code: 'unreachable', status: s.c ?? null, reason: s.e ?? null, checkedAt: s.at }
      : s?.s === 'moved' && at.kind === 'web' ? { code: 'moved', status: s.c ?? null, to: s.to, checkedAt: s.at } : null
  if (at.kind !== 'page') return web ? { ...answered, web } : null
  const r = resolve(at, at.host ? hosts.get(at.host) : site)
  if (!r || r.status === 200) return null
  if (r.status !== 404) return { code: 'redirected', status: r.status, to: r.redirect }
  if (listed(at.path, r)) return null
  // The website may serve a page Separe knows nothing about: when it was asked and answered, the link is fine.
  if (s?.s === 'ok' || s?.s === 'moved') return { web }
  const page = suggest(at.path)
  return { code: 'missing_page', ...(page ? { suggestion: { id: page.id, url: page.url, redirect: { from: at.path, to: pathOf(page.url), ...(site ? { site: at.host ? hosts.get(at.host) : site } : {}) } } } : {}), web }
}

/** Is a path the route index does not know one of the pages the site defaults list (`seoSite.pages[]`: the website renders them itself)? */
function listedPages(ctx, settings, site) {
  let pages = null
  const roots = new Map()
  return (path, miss) => {
    pages ??= loadSiteDefaults(ctx, settings, { site: miss.site || site || undefined, perspective: 'published' }).site
    const p = path.replace(/[?#].*$/, '').replace(/\/+$/, '') || '/'
    if (!roots.has(miss.lang)) { let root = '/'; try { root = ctx.routes.resolve({ path: '/', lang: miss.lang, ...(miss.site ? { site: miss.site } : {}) }, { perspective: 'published' })?.path ?? '/' } catch { /* the default language's */ } roots.set(miss.lang, root.replace(/\/+$/, '')) }
    const root = roots.get(miss.lang)
    return !!pageOf(pages, { path: root && p.startsWith(`${root}/`) ? p.slice(root.length) : p, paths: [p] })
  }
}

/** What judge() needs of the project for one site. */
function setup(ctx, { rows, site, refs }) {
  const settings = resolveSettings(ctx.options, site)
  const hosts = hostsOf(ctx, rows, site)
  const own = originOf(ctx, site)
  const origins = new Map(sitesOf(ctx).filter((s) => s.url).map((s) => [new URL(s.url).host.toLowerCase(), new URL(s.url).origin]))
  const readable = new Set(byIds(ctx, '{_id}', refs, 'published', { visibility: 'public' }).map((d) => d._id))
  // A page of a type this caller may not read has an address all the same.
  const routed = (id) => { try { return Object.keys(ctx.routes.docUrls(id)?.urls ?? {}).length > 0 } catch { return false } }
  const statuses = settings.externalLinks ? readStatuses(ctx) : new Map()
  return {
    hosts, site, resolve: resolver(ctx), listed: listedPages(ctx, settings, site), suggest: suggester(rows), statusOf: (u) => statuses.get(u) ?? null,
    originFor: (host) => (host ? origins.get(host) ?? `https://${host}` : own ? new URL(own).origin : ''),
    published: (id) => readable.has(id) || routed(id),
  }
}

/** Reads the published pages of a site in steps: `[{ row, title, links }]`, each document once. */
async function pagesOf(ctx, site) {
  const settings = resolveSettings(ctx.options, site)
  const rows = coreRows(ctx, { site, origin: originOf(ctx, site) })
  const linksOf = keptLinks(ctx, settings.seoField)
  const byId = new Map()
  for (const r of rows) if (r.id && !byId.has(r.id)) byId.set(r.id, r)
  const ids = [...byId.keys()]
  const pages = []
  for (let i = 0; i < ids.length; i += STEP) {
    for (const [id, d] of loadDocs(ctx, ids.slice(i, i + STEP), 'published')) { const row = byId.get(id); const e = linksOf(d, row.lang); if (e.links.length) pages.push({ row, title: e.title, links: e.links }) }
    await pause()
  }
  return { rows, pages }
}

const effectiveSite = (ctx, site) => site || sitesOf(ctx)[0]?.id || ''
const ORDER = Object.keys(LINK_PROBLEMS)

/** Every link with a problem on the published pages of a site, the worst first, with the pages it is on. */
export async function linkIssues(ctx, { site } = {}) {
  if (!ctx.routes) throw new SeoError(400, 'bad_request', 'This request has no dataset', 'Pass ?dataset=<name> or use the project default dataset')
  const at = effectiveSite(ctx, site)
  const { rows, pages } = await pagesOf(ctx, at)
  const use = setup(ctx, { rows, site: at, refs: pages.flatMap((p) => p.links.map((l) => l.ref).filter(Boolean)) })
  const issues = new Map()
  const web = new Set()
  let links = 0, t = performance.now()
  for (const p of pages) {
    for (const l of p.links) {
      links++
      const key = l.ref ? `ref:${l.ref}` : l.href
      let i = issues.get(key)
      if (i === undefined) {
        const f = judge(l, use)
        if (f?.web) web.add(f.web)
        const { web: _w, ...finding } = f ?? {}
        i = finding.code ? { ...finding, severity: LINK_PROBLEMS[finding.code].severity, href: l.ref ? null : l.href, ref: l.ref, count: 0, pages: [] } : null
        issues.set(key, i)
      }
      if (!i) continue
      i.count++
      if (i.pages.length < 20 && i.pages.at(-1)?.id !== p.row.id) i.pages.push({ id: p.row.id, type: p.row.type, lang: p.row.lang ?? null, url: p.row.url, title: p.title, path: l.path, text: l.text })
    }
    if (performance.now() - t > 20) { await pause(); t = performance.now() }
  }
  const list = [...issues.values()].filter(Boolean).sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code) || b.count - a.count || String(a.href ?? a.ref).localeCompare(String(b.href ?? b.ref)))
  return { site: at || null, pages: pages.length, links, issues: list, web: [...web] }
}

/** The findings about the links of one document (its draft when there is one), for the analysis. */
export function documentLinkIssues(ctx, doc, { site, settings }) {
  if (!doc || !ctx.routes) return []
  const links = linksIn(doc, { seoField: settings.seoField })
  if (!links.length) return []
  const at = effectiveSite(ctx, site)
  const use = setup(ctx, { rows: [], site: at, refs: links.map((l) => l.ref).filter(Boolean) })
  const out = new Map()
  for (const l of links) { const key = l.ref ? `ref:${l.ref}` : l.href; if (!out.has(key)) { const f = judge(l, use); if (f?.code) out.set(key, { code: f.code, href: l.ref ? null : l.href, ref: l.ref, ...(f.to ? { to: f.to } : {}) }) } }
  return [...out.values()]
}

// ------------------------------------------------------------------ the list: routes and tool

const STATE = 'links:state'

/** One page of the issues, the numbers per problem, the redirects that would fix missing pages, and the state of the outbound check. */
export async function linkReport(ctx, { site, code, page = 1, pageSize = 20 } = {}) {
  if (code && !LINK_PROBLEMS[code]) throw new SeoError(400, 'bad_request', `Unknown problem "${code}"`, `Problems: ${ORDER.join(', ')}`)
  const r = await linkIssues(ctx, { site })
  const list = code ? r.issues.filter((i) => i.code === code) : r.issues
  const size = Math.min(100, Math.max(1, Number(pageSize) || 20))
  const p = Math.max(1, Number(page) || 1)
  const items = list.slice((p - 1) * size, p * size)
  const on = resolveSettings(ctx.options, r.site).externalLinks
  if (on) keepChecking(ctx)
  const state = on ? ctx.store.get(STATE) ?? null : null
  return {
    site: r.site, pagesRead: r.pages, links: r.links, counts: Object.fromEntries(ORDER.map((k) => [k, r.issues.filter((i) => i.code === k).length])),
    external: { enabled: on, links: on ? r.web.length : null, checkedAt: state?.checkedAt ?? null, left: state?.left ?? null, running: on && isRunning(ctx) },
    items, page: p, pageSize: size, total: list.length, pages: Math.max(1, Math.ceil(list.length / size)),
    redirects: items.flatMap((i) => (i.suggestion ? [i.suggestion.redirect] : [])),
  }
}

// ------------------------------------------------------------------ the outbound check

export const LINK_JOB = 'links'
export const LINK_JOB_DEF = { retries: 1, backoffMs: [30 * 60_000], timeoutMs: 15 * 60_000, permission: 'content:read' }
const NOW = 'links-now'
const running = new Set()
const isRunning = (ctx) => running.has(ctx.project.id) || [LINK_JOB, NOW].some((k) => { try { return !!ctx.jobs?.get(k)?.running } catch { return false } })

/** The daily run, while the option is on. Cheap to call on every read; never throws. */
function keepChecking(ctx) {
  try { if (ctx.jobs && ctx.jobs.get(LINK_JOB)?.status !== 'pending') ctx.jobs.every(LINK_JOB, DAY, { firstDelayMs: 0 }) } catch { /* this caller cannot schedule (an organization or instance token) */ }
}

/** Ask the links again now, in the background. */
export function checkNow(ctx) {
  if (!resolveSettings(ctx.options).externalLinks) {
    throw new SeoError(409, 'seo_external_links_off', 'Links to other websites are not checked in this project', 'An admin turns on "Check links to other websites" in Settings › Modules & plugins › SEO › Analysis (update_plugin_settings { plugin: "seo", section: "analysis", values: { externalLinks: true } })')
  }
  if (!isRunning(ctx)) ctx.jobs.schedule(LINK_JOB, { all: true }, { key: NOW })
  return { started: true }
}

const bucketOf = (url) => `link:${createHash('sha1').update(url).digest('hex').slice(0, 2)}`
/** What each link answered: url → `{ s: ok | moved | broken | down, c: HTTP status, e: error, to, n: failures in a row, at }`. */
function readStatuses(ctx) {
  const out = new Map()
  for (const e of ctx.store.list('link:')) for (const [u, v] of Object.entries(e.value ?? {})) out.set(u, v)
  return out
}
function writeStatuses(ctx, statuses, current, nowMs) {
  const buckets = new Map()
  for (const [u, v] of statuses) {
    if (!current.has(u) && nowMs - Date.parse(v.at) > KEEP_MS) continue
    const b = bucketOf(u)
    buckets.set(b, { ...buckets.get(b), [u]: v })
  }
  for (const e of ctx.store.list('link:')) if (!buckets.has(e.key)) ctx.store.delete(e.key)
  for (const [b, v] of buckets) ctx.store.set(b, v)
}

/** Ask one link: HEAD, and GET where a server does not answer HEAD as it answers a visitor. */
export async function askLink(ctx, url, timeoutMs = 10_000) {
  const ask = async (method) => {
    const r = await ctx.fetch(url, { method, timeoutMs, maxBytes: 1024 * 1024, allowedHosts: [new URL(url).hostname], headers: { 'user-agent': AGENT, accept: '*/*', ...(method === 'GET' ? { range: 'bytes=0-0' } : {}) } })
    return { status: r.status, location: r.headers.get('location') }
  }
  try {
    let r = await ask('HEAD')
    if (r.status >= 400) r = await ask('GET')
    if ([301, 308].includes(r.status) && r.location) { try { return { s: 'moved', c: r.status, to: new URL(r.location, url).toString().slice(0, 2000) } } catch { return { s: 'ok', c: r.status } } }
    if (r.status === 404 || r.status === 410) return { s: 'broken', c: r.status }
    // 416: a server that has the file and nothing for the range. Refusals (401, 403, 429) are for the robot, not for a visitor.
    return r.status >= 500 ? { s: 'down', c: r.status } : { s: 'ok', c: r.status }
  } catch (e) {
    if (e?.code === 'too_large') return { s: 'ok' }
    if (e?.code === 'private_address') return { s: 'broken', e: 'a private address' }
    return { s: 'down', e: e?.code === 'plugin_fetch_timeout' ? 'no answer in time' : 'the website cannot be reached' }
  }
}

/** One run of the job: the links that are due, oldest first, website by website. */
export async function runLinkJob({ ctx, signal, payload }) {
  const pid = ctx.project.id
  const settings = resolveSettings(ctx.options)
  // Turned off: the series ends and what the web answered is forgotten.
  if (!settings.externalLinks) { for (const k of [LINK_JOB, NOW]) ctx.jobs.cancel(k); for (const e of ctx.store.list('link:')) ctx.store.delete(e.key); ctx.store.delete(STATE); return }
  if (running.has(pid)) return
  running.add(pid)
  try {
    const start = Date.now()
    const urls = new Set()
    for (const s of sitesOf(ctx).length ? sitesOf(ctx) : [{ id: '' }]) for (const u of (await linkIssues(ctx, { site: s.id })).web) urls.add(u)
    const statuses = readStatuses(ctx)
    const due = [...urls].filter((u) => { const v = statuses.get(u); return payload?.all || !v || v.n > 0 || start - Date.parse(v.at) > FRESH_MS })
      .sort((a, b) => (statuses.get(a)?.at ?? '').localeCompare(statuses.get(b)?.at ?? ''))
    const byHost = new Map()
    for (const u of due.slice(0, MAX_LINKS)) { const host = new URL(u).host; if (!byHost.has(host)) byHost.set(host, []); if (byHost.get(host).length < MAX_PER_HOST) byHost.get(host).push(u) }
    const hosts = [...byHost.values()]
    let asked = 0
    const over = () => signal?.aborted || Date.now() - start > RUN_MS
    const work = async () => {
      for (let list = hosts.shift(); list && !over(); list = hosts.shift()) {
        for (const u of list) {
          if (over()) return
          const r = await askLink(ctx, u)
          statuses.set(u, { ...r, n: r.s === 'down' ? (statuses.get(u)?.n ?? 0) + 1 : 0, at: new Date().toISOString() })
          if (++asked % 100 === 0) writeStatuses(ctx, statuses, urls, start)
          await pause(HOST_GAP_MS)
        }
      }
    }
    await Promise.all(Array.from({ length: HOSTS_AT_ONCE }, work))
    writeStatuses(ctx, statuses, urls, start)
    ctx.store.set(STATE, { checkedAt: new Date().toISOString(), links: urls.size, asked, left: due.length - asked })
  } finally { running.delete(pid) }
}
