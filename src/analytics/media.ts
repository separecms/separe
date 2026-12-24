// TES-983: the media traffic report (GET …/analytics/media, query_analytics { groupBy: ["file"] }) and what the media
// library shows of it (src/media/traffic.ts): the busiest files, large images sent without a size, addresses that do not
// exist and the websites that show the files. The numbers are the requests that reached Separe, per UTC day.
//
// Who may read what: the numbers take analytics:read, as every analytics view. The name and the address of a file take
// what the media library takes (mediaLibrary.assets): content:read on its dataset, and the grant for private files.
// Files the reader may not see are counted together with the deleted ones, without a name.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { Obj } from '../lib/json.ts'
import type { MediaTraffic, FileTraffic } from '../media/traffic.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { mediaLibrary } from '../media/library.ts'
import { headOf } from '../media/versions.ts'
import { kindOf, type AssetKind } from '../media/kinds.ts'
import { seesPrivate } from '../media/visibility.ts'
import { moduleEnabled, moduleOff } from '../modules.ts'
import { previewOrigins } from '../preview/preview.ts'
import { analytics } from './index.ts'
import type { Collector } from './collector.ts'
import { holderOf } from './media-record.ts'
import { DAY, MEDIA_CAPS, addCounts, dayOf, noCounts, unfilteredDims, type FileCounts, type MediaByFile, type MediaByOrigin } from './media-store.ts'
import { OTHER, sortPage, type Approx, type Paging, type ResolvedRange } from './filters.ts'
import type { Insight } from './report.ts'
import type { Filter, Range } from './reads.ts'
import { effectiveAnalytics } from './settings.ts'

/** The lists of the report. */
export const MEDIA_LISTS = ['files', 'large', 'missing', 'origins'] as const
export type MediaList = typeof MEDIA_LISTS[number]
export const MEDIA_SORTS = ['requests', 'bytes', 'downloads', 'errors', 'plays', 'large', 'name', 'last'] as const
/** The period behind "most requested" and "no request" in the media library. */
export const LIBRARY_DAYS = 90

/** The numbers of one line, as the API names them. */
export const countsOut = (x: FileCounts) => ({ requests: x.n, bytes: x.bytes, downloads: x.downloads, errors: x.errors, notModified: x.nm, plays: x.plays })
const change = (a: number, b: number): number | null => (b ? Math.round(((a - b) / b) * 1000) / 1000 : null)
const iso = (ms: number) => new Date(ms).toISOString()
/** Whole UTC days that cover a range. */
const wholeDays = (r: Range): Range => ({ from: dayOf(r.from) * 1000, to: (dayOf(r.to - 1) + DAY) * 1000 })

// ------------------------------------------------------------------------------------------------ which files the reader sees
interface Named { doc: Doc; dataset: string }
/** The files of the project the caller may see, by dataset and content hash: the file in use, for its earlier versions too. */
class Names {
  #app: App; #access: Access; #pid: string; #scope: string[] | null
  #maps = new Map<string, Map<string, Doc> | null>()
  constructor(app: App, access: Access, pid: string, scope: string[] | null) { this.#app = app; this.#access = access; this.#pid = pid; this.#scope = scope }

  #ctx(dataset: string): Ctx | null {
    const ds = this.#app.admin.dataset(this.#pid, dataset)
    if (!ds || (this.#scope && !this.#scope.includes(dataset)) || !can(this.#access, 'content:read', dataset)) return null
    return { project: this.#app.project(this.#pid), ds, access: this.#access }
  }
  /** The files of one dataset by content hash; null when the caller may not read it. */
  files(dataset: string): Map<string, Doc> | null {
    let m = this.#maps.get(dataset)
    if (m === undefined) {
      const ctx = this.#ctx(dataset)
      m = null
      if (ctx) {
        const docs = mediaLibrary(this.#app).assets(ctx)
        const byId = new Map(docs.map((d) => [d._id, d]))
        const get = (id: string) => byId.get(id)
        m = new Map(docs.map((d) => [String(d.assetId), headOf(get, d)]))
      }
      this.#maps.set(dataset, m)
    }
    return m
  }
  find(dataset: string, hash: string): Named | null {
    const doc = this.files(dataset)?.get(hash)
    return doc ? { doc, dataset } : null
  }
  /**
   * May the caller read the addresses that found nothing? One can be that of a private file, deleted since or held by
   * another dataset, so it takes a caller who may see every file of the project; everybody else gets the count.
   */
  #everything: boolean | undefined
  get everything(): boolean {
    return (this.#everything ??= this.#app.admin.datasets(this.#pid).every((d) => { const ctx = this.#ctx(d.name); return !!ctx && seesPrivate(ctx) }))
  }
}

const nameOf = (d: Doc) => String(d.title || d.originalFilename || d._id)
const frames = (d: Doc) => Number((d.metadata as Obj | undefined)?.frames ?? 1)
/** What the lists show of a file (the Studio draws its thumbnail from it). */
function fileOut(x: Named) {
  const d = x.doc, meta = (d.metadata ?? {}) as Obj
  return {
    _id: d._id, _type: d._type, name: nameOf(d), title: d.title ?? null, originalFilename: d.originalFilename ?? null, kind: kindOf(String(d.mimeType ?? '')) as AssetKind, mimeType: d.mimeType ?? null,
    extension: d.extension ?? null, size: Number(d.size) || 0, url: d.url ?? null, metadata: { dimensions: meta.dimensions ?? null, thumbnail: meta.thumbnail ?? null, ...(frames(d) > 1 ? { frames: frames(d) } : {}) },
  }
}

// ------------------------------------------------------------------------------------------------ the report
type Row = FileCounts & { lastDay: number }
interface FileLine extends Row { file: Named }
interface MissingLine extends Row { dataset: string; address: string }
interface Sorted { files: FileLine[]; missing: MissingLine[]; unnamed: Row; other: Row; missingOther: Row; missingAll: Row }

const noRow = (): Row => ({ ...noCounts(), lastDay: 0 })
const addRow = <T extends Row>(into: T, x: Row): T => { addCounts(into, x); into.lastDay = Math.max(into.lastDay, x.lastDay); return into }

/** Every row of the period, by what the reader may know about it. */
function sortRows(app: App, pid: string, names: Names, rows: MediaByFile[]): Sorted {
  const files = new Map<string, FileLine>(), out: Sorted = { files: [], missing: [], unnamed: noRow(), other: noRow(), missingOther: noRow(), missingAll: noRow() }
  const line = (x: Named) => { const k = `${x.dataset}/${x.doc._id}`; let l = files.get(k); if (!l) files.set(k, (l = { ...noRow(), file: x })); return l }
  for (const r of rows) {
    if (r.missing) addRow(out.missingAll, r)
    if (r.file === OTHER) { addRow(r.missing ? out.missingOther : out.other, r); continue }
    if (!r.missing) { const x = names.find(r.dataset, r.file); addRow(x ? line(x) : out.unnamed, r); continue }
    // An address that has a file again (it was uploaded since) belongs to the file, for those who may see it.
    const hash = r.file.slice(r.file.indexOf('/') + 1).slice(0, 40)
    const holder = names.everything ? holderOf(app, pid, r.dataset, hash) : 'closed'
    if (holder === 'closed') { addRow(out.missingOther, r); continue }
    const x = holder && names.find(holder.dataset, hash)
    if (x) addRow(line(x), r)
    else out.missing.push({ ...r, address: `/${r.file.replace('/', `/${pid}/${r.dataset || '-'}/`)}` })
  }
  out.files = [...files.values()]
  return out
}

/** The hosts of the project's own websites: its sites, the preview, the CORS origins and the CMS itself. */
function knownHosts(app: App, pid: string): Set<string> {
  const host = (u: string | null | undefined) => { try { return new URL(u!).hostname.replace(/^www\./, '') } catch { return null } }
  const own = [...previewOrigins(app.project(pid).settings), ...app.admin.cors(pid).map((c) => c.origin)].map(host).filter((h) => h !== null)
  return new Set(own)
}
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.(localhost|local|test))$/
/** null: the project names no website, so nothing can be said about one. */
function isKnown(origin: string, known: Set<string>): boolean | null {
  let host: string
  try { host = new URL(origin).hostname.replace(/^www\./, '') } catch { return null }
  if (LOCAL.test(host)) return true
  if (known.has(host)) return true
  return [...known].some((h) => !LOCAL.test(h)) ? false : null
}

interface OriginLine extends FileCounts { origin: string; known: boolean | null; files: number }
function originLines(app: App, pid: string, rows: MediaByOrigin[]): OriginLine[] {
  const known = knownHosts(app, pid)
  const out = new Map<string, OriginLine>()
  for (const r of rows) {
    let l = out.get(r.origin)
    if (!l) out.set(r.origin, (l = { ...noCounts(), origin: r.origin, known: r.origin === OTHER ? null : isKnown(r.origin, known), files: 0 }))
    addCounts(l, r)
    if (r.file !== OTHER && !r.missing) l.files++
  }
  return [...out.values()]
}

const MB = 1024 * 1024
const size = (b: number) => (b >= 1024 * MB ? `${Math.round(b / MB / 102.4) / 10} GB` : `${Math.max(1, Math.round(b / MB))} MB`)
const nf = new Intl.NumberFormat('en-US')
const plural = (n: number, one: string, many = `${one}s`) => `${nf.format(n)} ${n === 1 ? one : many}`

/** A size only helps an image that Separe can make smaller. */
const resizable = (d: Doc) => d._type === 'separe.imageAsset' && d.extension !== 'svg' && frames(d) <= 1
const largeLines = (s: Sorted) => s.files.filter((l) => l.large > 0 && resizable(l.file.doc))

/** Few and useful: each needs enough traffic to be worth a change, and says what to do. */
function findings(s: Sorted, origins: OriginLine[]): Insight[] {
  const out: Insight[] = []
  const large = largeLines(s).filter((l) => l.largeBytes >= 20 * MB)
  if (large.length) {
    const total = large.reduce((n, l) => n + l.largeBytes, 0)
    const top = large.reduce((a, b) => (b.largeBytes > a.largeBytes ? b : a))
    out.push({ level: 'warning', code: 'large_images', message: `${plural(large.length, 'large image was', 'large images were')} sent without a size: ${size(total)} in this period${large.length > 1 ? `, most of it for ${nameOf(top.file.doc)}` : ` (${nameOf(top.file.doc)})`}.`,
      hint: 'Ask for the width the page shows, for example ?w=1200&auto=format; the image loader of the Separe SDK does it for you', link: { tab: 'media', params: { list: 'large' } } })
  }
  const missing = s.missing.filter((l) => l.errors >= 5)
  if (missing.length) {
    out.push({ level: 'warning', code: 'missing_files', message: `${plural(missing.length, 'file that does not exist is', 'files that do not exist are')} still asked for: ${plural(missing.reduce((n, l) => n + l.errors, 0), 'request')} in this period.`,
      hint: 'Open the list for the addresses and the websites that ask. Restore the file from the Trash, or change the page that links to it', link: { tab: 'media', params: { list: 'missing' } } })
  }
  const foreign = origins.filter((o) => o.known === false && o.n - o.errors >= 100)
  if (foreign.length) {
    const top = foreign.reduce((a, b) => (b.n > a.n ? b : a))
    out.push({ level: 'info', code: 'unknown_websites', message: `${plural(foreign.length, 'website', 'websites')} not in the project's settings ${foreign.length === 1 ? 'shows' : 'show'} its files: ${plural(foreign.reduce((n, o) => n + o.n, 0), 'request')}${foreign.length > 1 ? `, most from ${top.origin}` : ` from ${top.origin}`}.`,
      hint: 'If it is yours, add it in Settings › Sites or as a CORS origin. If not, make a file private when only your people should have it', link: { tab: 'media', params: { list: 'origins' } } })
  }
  return out
}

interface View { c: Collector; f: Filter; r: ResolvedRange; approx: Approx; access: Access }

const NOT_KEPT = 'Media traffic is kept per day, dataset, file, source and website: this filter is not applied'
/** What the numbers of a period cannot say: filters that are not kept, whole days, days before the recording began. */
function noteLimits(v: View, since: number | null, days: Range, capped: boolean) {
  for (const d of unfilteredDims(v.f)) v.approx.add(d, d === 'q' ? 'The search narrows the list by file name, address or website; the totals cover every file' : NOT_KEPT, 'media')
  if (days.from !== v.r.from || v.r.to - v.r.from < DAY * 1000) v.approx.add('range', `Media traffic is kept per day (UTC): these are the whole days from ${iso(days.from).slice(0, 10)} to ${iso(days.to - 1).slice(0, 10)}`, 'media')
  if (since !== null && since > days.from) v.approx.add('range', `Media traffic is recorded since ${iso(since).slice(0, 10)}`, 'media')
  if (capped) v.approx.add('file', `Once a day is over, its ${nf.format(MEDIA_CAPS.files)} busiest files keep their own numbers; the rest is counted as other files`, 'media')
}

const lineSort: Record<typeof MEDIA_SORTS[number], (x: any) => number | string> = {
  requests: (x) => x.n, bytes: (x) => x.bytes, downloads: (x) => x.downloads, errors: (x) => x.errors, plays: (x) => x.plays, large: (x) => x.largeBytes,
  name: (x) => (x.file ? nameOf(x.file.doc) : x.address ?? x.origin).toLowerCase(), last: (x) => x.lastDay ?? 0,
}

/** The lines whose file name, address or website has the searched text. */
function searched(lines: any[], f: Filter): any[] {
  const words = (f.dims?.q?.in ?? []).map((w) => w.toLowerCase())
  if (!words.length) return lines
  const text = (l: any) => (l.file ? `${nameOf(l.file.doc)}\n${l.file.doc.originalFilename ?? ''}\n${l.file.doc._id}` : l.address ?? l.origin).toLowerCase()
  return lines.filter((l) => { const t = text(l); return words.some((w) => t.includes(w)) })
}

async function read(v: View) {
  const pid = v.f.project!
  const days = wholeDays(v.r)
  // The period before (or the one asked for) counts only when the recording covers it.
  const before = v.r.compare ? wholeDays(v.r.compare) : { from: days.from - (days.to - days.from), to: days.from }
  const x = await v.c.read('media', { f: v.f, r: days, before })
  const names = new Names(v.c.app, v.access, pid, v.f.scope)
  return { ...x, pid, period: days, before, names, sorted: sortRows(v.c.app, pid, names, x.files), lines: originLines(v.c.app, pid, x.origins) }
}

/** The findings alone, for the overview. */
export async function mediaFindings(v: View): Promise<Insight[]> {
  const x = await read(v)
  return findings(x.sorted, x.lines)
}

export async function mediaReport(v: View, o: { list: MediaList; paging: Paging; all?: boolean }) {
  const { app } = v.c
  const x = await read(v)
  const { period: days, sorted, lines: origins, since, totals, studio, before, previous: prev } = x
  noteLimits(v, since, days, sorted.other.n > 0)
  const byDay = new Map(x.days.map((d) => [d.bucket * 1000, d]))
  const series = []
  for (let t = days.from; t < days.to; t += DAY * 1000) series.push({ t, ...countsOut(byDay.get(t) ?? noCounts()) })

  // The websites of each line: the three that ask most.
  const websites = new Map<string, { origin: string; requests: number }[]>()
  for (const r of x.origins) {
    const f = !r.missing && r.file !== OTHER ? x.names.find(r.dataset, r.file) : null
    const k = f ? `${f.dataset}/${f.doc._id}` : `${r.dataset}/${r.file}`
    const l = websites.get(k) ?? []
    const have = l.find((y) => y.origin === r.origin)
    if (have) have.requests += r.n; else l.push({ origin: r.origin, requests: r.n })
    websites.set(k, l)
  }
  const top = (k: string) => (websites.get(k) ?? []).sort((a, b) => b.requests - a.requests).slice(0, 3)

  const lines = o.list === 'files' ? sorted.files : o.list === 'large' ? largeLines(sorted) : o.list === 'missing' ? sorted.missing : origins
  const page = sortPage<any>(searched(lines, v.f), o.paging, lineSort[o.paging.sort as keyof typeof lineSort], (l) => l.n)
  const out = (l: any) => {
    const n = { ...countsOut(l), share: totals.n ? Math.round((l.n / totals.n) * 1000) / 1000 : 0 }
    if (o.list === 'origins') return { origin: l.origin, known: l.known, files: l.files, ...n }
    const lastDay = iso(l.lastDay * 1000).slice(0, 10)
    if (o.list === 'missing') return { address: l.address, dataset: l.dataset || null, ...n, lastDay, origins: top(`${l.dataset}/${l.address.split('/')[1]}/${l.address.split('/').pop()}`) }
    return { asset: fileOut(l.file), dataset: l.file.dataset, ...n, ...(l.large ? { large: { requests: l.large, bytes: l.largeBytes } } : {}), lastDay, origins: top(`${l.file.dataset}/${l.file.doc._id}`) }
  }
  const { items, all, ...paging } = page
  const settings = effectiveAnalytics(app.project(x.pid).settings.analytics)
  return {
    days: { from: iso(days.from), to: iso(days.to), timezone: 'UTC' }, since: since === null ? null : iso(since), recording: v.c.opts.enabled && settings.enabled,
    // What the numbers are: the requests a CDN or a browser answered from its cache never came here.
    counts: 'requests_that_reached_separe', mediaHost: app.config.mediaUrl ?? null,
    totals: { ...countsOut(totals), files: sorted.files.length },
    previous: prev && { from: iso(before.from), to: iso(before.to), ...countsOut(prev), change: { requests: change(totals.n, prev.n), bytes: change(totals.bytes, prev.bytes), downloads: change(totals.downloads, prev.downloads), errors: change(totals.errors, prev.errors) } },
    studio: countsOut(studio), series, findings: findings(sorted, origins),
    // Counted without a name: files deleted since or not open to the reader, and what is above the daily cap.
    unnamed: countsOut(sorted.unnamed), other: countsOut(sorted.other), missing: { addresses: sorted.missing.length, requests: sorted.missingAll.n, unnamed: sorted.missingOther.n },
    lists: { files: sorted.files.length, large: largeLines(sorted).length, missing: sorted.missing.length, origins: origins.length },
    list: o.list, items: (o.all ? all : items).map(out), ...paging,
  }
}

/** Explore grouped by file: the same shape as the other groups, from the daily rows. */
const FILE_METRICS = ['requests', 'errors', 'errorRate', 'bytes', 'notModified', 'downloads', 'plays'] as const
export async function exploreFiles(v: View, o: { metrics: string[]; paging: Paging }) {
  const asked = o.metrics.filter((m) => (FILE_METRICS as readonly string[]).includes(m))
  const left = o.metrics.filter((m) => !asked.includes(m))
  const metrics = [...new Set([...asked, 'downloads', 'plays'])]
  const sort = o.paging.sort === 'key' ? 'name' : o.paging.sort
  if (!(MEDIA_SORTS as readonly string[]).includes(sort)) throw badRequest(`Files cannot be sorted by ${o.paging.sort}`, { sort: o.paging.sort }, 'With groupBy=file sort by requests, errors, bytes or key')
  const r = await mediaReport(v, { list: 'files', paging: { ...o.paging, sort } })
  if (left.length) v.approx.add('metrics', `Media traffic has no ${left.join(', ')}`, 'media')
  const pick = (x: Record<string, any>) => Object.fromEntries(metrics.map((m) => [m, m === 'errorRate' ? (x.requests ? Math.round((x.errors / x.requests) * 10000) / 10000 : null) : x[m]]))
  return {
    resolution: 'day', metrics, groupBy: ['file'], totals: pick(r.totals), series: [{ key: 'all', group: {}, points: r.series.map((p) => ({ t: p.t, ...pick(p) })) }],
    table: { items: r.items.map((x: any) => ({ key: x.asset._id, group: { file: x.asset._id, dataset: x.dataset }, labels: { file: x.asset.name }, ...pick(x), origins: x.origins })),
      page: r.page, pageSize: r.pageSize, total: r.total, pages: r.pages, sort: r.sort, order: r.order },
    compare: null, counts: r.counts, mediaHost: r.mediaHost, since: r.since, unnamed: pick(r.unnamed), other: pick(r.other), missing: r.missing, findings: r.findings,
  }
}

// ------------------------------------------------------------------------------------------------ the media library
/** The numbers of a dataset's files for the library's sort and filter: kept a moment when there are many, since the list is read page by page. */
const cached = new WeakMap<Collector, Map<string, { at: number; n: Map<string, number>; seen: Map<string, number>; since: number | null }>>()
async function libraryNumbers(c: Collector, pid: string, dataset: string) {
  let m = cached.get(c)
  if (!m) cached.set(c, (m = new Map()))
  const k = `${pid}/${dataset}`, now = Date.now()
  const hit = m.get(k)
  if (hit && now - hit.at < 15_000) return hit
  const r = { from: (dayOf(now) - (LIBRARY_DAYS - 1) * DAY) * 1000, to: (dayOf(now) + DAY) * 1000 }
  const x = await c.read('mediaFiles', { project: pid, dataset, r })
  const next = { at: now, n: x.requests, seen: x.seen, since: x.since }
  // Small projects are read each time: nothing to save, and the numbers are of this second.
  if (next.seen.size > 1000) { if (m.size >= 100) m.clear(); m.set(k, next) }
  return next
}

/** What the media library shows of the traffic (registered by the analytics module). */
export const LIBRARY_TRAFFIC: MediaTraffic = {
  refusal(app, ctx): SepareError | null {
    if (!moduleEnabled(app, 'analytics', ctx.project.id)) return moduleOff(app, 'analytics', ctx.project.id)
    return can(ctx.access, 'analytics:read', ctx.ds.name) ? null : forbidden('analytics:read')
  },
  async library(app, ctx) {
    const x = await libraryNumbers(analytics(app), ctx.project.id, ctx.ds.name)
    const covered = x.since === null ? 0 : Math.min(LIBRARY_DAYS, Math.floor((dayOf(Date.now()) * 1000 - x.since) / (DAY * 1000)) + 1)
    const cut = Date.now() - LIBRARY_DAYS * DAY * 1000
    const hashes = (docs: Doc[]) => docs.map((d) => String(d.assetId))
    return {
      days: LIBRARY_DAYS, since: x.since === null ? null : iso(x.since), coveredDays: covered, complete: covered >= LIBRARY_DAYS,
      requests: (docs) => hashes(docs).reduce((n, h) => n + (x.n.get(h) ?? 0), 0),
      quiet: (docs) => hashes(docs).every((h) => (x.seen.get(h) ?? 0) < cut),
    }
  },
  async file(app, ctx, docs): Promise<FileTraffic> {
    const now = Date.now()
    const r = { from: (dayOf(now) - (LIBRARY_DAYS - 1) * DAY) * 1000, to: (dayOf(now) + DAY) * 1000 }
    const { days, origins, sources, last, since, totals } = await analytics(app).read('mediaFile', { project: ctx.project.id, dataset: ctx.ds.name, hashes: docs.map((d) => String(d.assetId)), r })
    const byDay = new Map(days.map((d) => [d.bucket * 1000, d]))
    const series = []
    for (let t = r.from; t < r.to; t += DAY * 1000) series.push({ t, ...countsOut(byDay.get(t) ?? noCounts()) })
    return {
      days: LIBRARY_DAYS, since: since === null ? null : iso(since), counts: 'requests_that_reached_separe', mediaHost: app.config.mediaUrl ?? null,
      totals: countsOut(totals), lastDay: last ? iso(last).slice(0, 10) : null, large: totals.large ? { requests: totals.large, bytes: totals.largeBytes } : null, series,
      sources: sources.map((s) => ({ source: s.source, requests: s.n })),
      origins: origins.map(({ origin, n }) => ({ origin, requests: n })).sort((a, b) => b.requests - a.requests).slice(0, 10),
      versions: docs.length,
    }
  },
}
