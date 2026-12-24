// TES-983: counting the requests of the media library's files (/images, /files and /thumbs). On the request path only
// `note` runs: it reads a few headers of the answer and adds to a cell in memory. Everything else (does the file exist,
// which dataset holds it, the daily caps) happens when the collector flushes.
//
// What counts (docs/self-hosting/analytics.md § Media traffic):
//   - an answer is one request; so is a 304, without data, and an error
//   - a range that goes on with a file (it starts after its beginning) adds data, not a request; so does the two-byte
//     range some players send first
//   - a video start is a range from the beginning of a video
//   - a download is a request with ?dl= that got the file
//   - data is the Content-Length of the answer: a visitor who stops early still counts in full
import type { Context } from 'hono'
import type { App } from '../server/context.ts'
import type { Dataset } from '../store/types.ts'
import { OTHER } from './filters.ts'
import { DAY, MEDIA_CAPS, addCounts, dayOf, noCounts, type FileCounts, type FileRow, type MediaBatch } from './media-store.ts'
import type { DayNames, KnownRequest } from './engine.ts'
import { publicCopies } from '../media/private.ts'

/** An image answered without a size is worth a finding from this many bytes on. */
export const LARGE_IMAGE = 500_000
/** Different addresses kept between two flushes (about a second); more are counted without a name. */
const MAX_CELLS = 10_000
const MEDIA_ROUTE = /^\/(images|files|thumbs)\/:pid\/:dataset\/:file$/
const PATH = /^\/(images|files|thumbs)\/([^/]+)\/([^/]+)\/([^/]+)$/
const FILE = /^([a-f0-9]{40})(-\d{1,5}x\d{1,5})?\.[a-z0-9]{1,8}$/
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/
const DOWNLOAD = /[?&]dl(?:[=&]|$)/, SIGNED = /[?&]sig=/, SIZED = /[?&](?:w|h|width|height|preset)=/

interface Cell extends FileCounts { day: number; path: string; source: string; origin: string; signed: boolean }
/** What the collector knows about the request already. */
interface Answered { ts: number; route: string; method: string; status: number; bytes: number | null; source: string; origin: string | null }

export class MediaCells {
  #cells = new Map<string, Cell>()

  get size(): number { return this.#cells.size }

  note(c: Context<any>, path: string, r: Answered): void {
    if (!MEDIA_ROUTE.test(r.route)) return
    const url = c.req.url, at = url.indexOf('?')
    const query = at < 0 ? '' : url.slice(at)
    const failed = r.status >= 400
    // A partial answer that is not the beginning of the file belongs to a request counted before.
    let start = -1, more = false
    if (r.status === 206) {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(c.res.headers.get('content-range') ?? '')
      if (m) { start = Number(m[1]); more = start > 0 || (Number(m[2]) <= 1 && Number(m[3]) > 2) }
    }
    const day = dayOf(r.ts), origin = r.source === 'website' ? r.origin ?? '' : ''
    const signed = query !== '' && SIGNED.test(query)
    let key = `${day} ${path.length > 200 ? '' : path} ${r.source} ${origin}${signed ? ' s' : ''}`
    let x = this.#cells.get(key)
    if (!x) {
      let named = path
      if (path.length > 200 || this.#cells.size >= MAX_CELLS) {
        const [, kind, pid] = path.split('/', 3)
        named = `/${kind}/${pid.slice(0, 64)}//${failed ? 'x' : ''}`
        key = `${day} ${named} ${r.source}`
        x = this.#cells.get(key)
        if (!x && this.#cells.size >= MAX_CELLS + 1000) return
      }
      if (!x) this.#cells.set(key, (x = { day, path: named, source: r.source, origin: named === path ? origin : '', signed, ...noCounts() }))
    }
    if (failed) { x.n++; x.errors++; return }
    const bytes = r.method === 'HEAD' ? 0 : r.bytes ?? 0
    x.bytes += bytes
    if (more) return
    x.n++
    if (r.status === 304) { x.nm++; return }
    if (query !== '' && DOWNLOAD.test(query)) { x.downloads++; return }
    if (start === 0 && VIDEO.test(path)) x.plays++
    if (bytes >= LARGE_IMAGE && r.route.startsWith('/images/') && !(query !== '' && SIZED.test(query)) && !path.endsWith('.svg')) { x.large++; x.largeBytes += bytes }
  }

  take(): Cell[] {
    const out = [...this.#cells.values()]
    this.#cells = new Map()
    return out
  }
}

/**
 * Which dataset answers for a content hash, as the media routes decide it (mediaAccess): the one in the address, else a
 * public one with the same file. `closed`: only other datasets hold it, and not publicly. The routes answer that as
 * "not found", so the numbers count it as a missing file of the dataset in the address, never under a name.
 */
export function holderOf(app: App, pid: string, named: string, sha: string): { dataset: string } | 'closed' | null {
  const holds = (d: Dataset) => { const f = app.content.mediaFiles(d); return f.open.has(sha) || f.closed.has(sha) }
  const datasets = app.admin.datasets(pid)
  const own = datasets.find((d) => d.name === named)
  if (own && holds(own)) return { dataset: own.name }
  const open = publicCopies(app, pid, sha)[0]
  return open ? { dataset: open } : datasets.some(holds) ? 'closed' : null
}

/** The names a project day has, bounded: a name that does not fit any more is "(other)". */
const fits = (set: Set<string>, v: string, cap: number): boolean => { if (set.has(v)) return true; if (set.size >= cap) return false; set.add(v); return true }

/** Turns the cells of a flush into rows: files that exist by their content hash, the rest as missing addresses. */
export class MediaResolver {
  #app: App
  #names = new Map<string, DayNames>()
  constructor(app: App) { this.#app = app }

  #projectOf(x: Cell): string { return (PATH.exec(x.path) ?? x.path.split('/'))[2] ?? '' }
  /** The project days of a flush whose names this process does not have (the first one, or a restart in the middle). */
  unknown(cells: Cell[], records: (pid: string) => boolean): KnownRequest['days'] {
    const out = new Map<string, KnownRequest['days'][number]>()
    for (const x of cells) {
      const project = this.#projectOf(x), k = `${project} ${x.day}`
      if (project && !this.#names.has(k) && !out.has(k) && records(project)) out.set(k, { project, day: x.day })
    }
    return [...out.values()]
  }
  learn(days: KnownRequest['days'], names: DayNames[]) {
    if (this.#names.size >= 200) this.#names.clear()
    days.forEach(({ project, day }, i) => {
      for (const old of this.#names.keys()) if (Number(old.split(' ')[1]) < day - DAY) this.#names.delete(old)
      this.#names.set(`${project} ${day}`, names[i])
    })
  }
  #namesOf(pid: string, day: number): DayNames {
    const k = `${pid} ${day}`
    let n = this.#names.get(k)
    if (!n) this.#names.set(k, (n = { files: new Set(), missing: new Set(), origins: new Set(), pairs: new Set() }))
    return n
  }

  /** `records` says whether a project exists and records. */
  resolve(cells: Cell[], records: (pid: string) => boolean): MediaBatch {
    const days = new Map<string, FileRow>(), origins = new Map<string, FileRow>(), seen = new Map<string, MediaBatch['seen'][number]>()
    const add = (to: Map<string, FileRow>, row: Omit<FileRow, keyof FileCounts>, x: FileCounts) => {
      const k = `${row.project} ${row.bucket} ${row.dataset} ${row.file} ${row.missing ? 1 : 0} ${row.by}`
      const have = to.get(k)
      if (have) addCounts(have, x); else to.set(k, { ...row, ...addCounts(noCounts(), x) })
    }
    const holders = new Map<string, ReturnType<typeof holderOf>>()
    for (const x of cells) {
      const [, kind, pid, dataset, name] = PATH.exec(x.path) ?? x.path.split('/') as string[]
      if (!pid || !records(pid)) continue
      const caps = this.#namesOf(pid, x.day)
      const sha = name ? FILE.exec(name)?.[1] : undefined
      let row: { dataset: string; file: string; missing: boolean }
      let holder: ReturnType<typeof holderOf> = null
      if (sha) {
        const k = `${pid} ${dataset} ${sha}`
        if (!holders.has(k)) holders.set(k, holderOf(this.#app, pid, dataset, sha))
        holder = holders.get(k)!
      }
      if (holder && holder !== 'closed') {
        const held = holder.dataset
        row = { dataset: held, file: fits(caps.files, `${held}/${sha}`, MEDIA_CAPS.openFiles) ? sha! : OTHER, missing: false }
        if (x.n > x.errors && x.source !== 'studio') {
          const k = `${pid} ${held} ${sha}`
          const s = seen.get(k)
          if (!s || s.last < x.day) seen.set(k, { project: pid, dataset: held, file: sha!, last: x.day })
        }
      } else {
        // Bytes no dataset holds that were still answered: a picture of the schema, or a file deleted this second.
        const unnamed = !name && !dataset
        if (!x.errors && !(unnamed && x.n)) continue
        const known = this.#app.admin.dataset(pid, dataset) ? dataset : ''
        // Not an address of ours, signed (a private file) or closed to the address: counted without its name.
        const file = `${kind}/${name}`
        row = { dataset: known, file: sha && holder === null && !x.signed && fits(caps.missing, `${known}/${file}`, MEDIA_CAPS.openMissing) ? file : OTHER, missing: x.errors > 0 }
      }
      const base = { project: pid, bucket: x.day, ...row }
      add(days, { ...base, by: x.source }, x)
      if (x.origin) {
        const pair = `${row.dataset}/${row.file} ${x.origin}`
        const keep = caps.pairs.has(pair) || ((caps.origins.has(x.origin) || caps.origins.size < MEDIA_CAPS.origins) && caps.pairs.size < MEDIA_CAPS.openPairs)
        if (keep) { caps.origins.add(x.origin); caps.pairs.add(pair) }
        add(origins, { ...base, by: keep ? x.origin : OTHER }, x)
      }
    }
    return { days: [...days.values()], origins: [...origins.values()], seen: [...seen.values()] }
  }
}
