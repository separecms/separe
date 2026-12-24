// TES-983: the media traffic tables of analytics.db (migrations/003_media_traffic.sql). One row per UTC day, dataset,
// file and source (file_day), one per website that asked for the file (file_origin_day), and the last day each file was
// served (file_seen). A flush adds the rows with the others (./tables.ts); the reports read with the functions below
// (src/analytics/media.ts).
import { then, type Awaitable, type DayNames } from './engine.ts'
import { OTHER, dimSql, type FilterDim } from './filters.ts'
import { inList, type Filter, type Query, type Range } from './store.ts'
import { MEDIA_SUMS as SUMS } from './tables.ts'

export const DAY = 86400
export const dayOf = (ms: number): number => Math.floor(ms / 1000 / DAY) * DAY

/**
 * What a project keeps per day. While a day runs, new files are named until `openFiles`; once it is over, the busiest
 * `files` stay and the rest is summed as "(other)". The same for addresses that do not exist and for the pairs of a
 * file and a website. A scan of random addresses only fills `openMissing`.
 */
export const MEDIA_CAPS = { files: 1000, openFiles: 5000, missing: 100, openMissing: 500, origins: 100, pairs: 2000, openPairs: 5000 } as const

/** Counts of one row: requests, data, downloads, errors, 304 answers, video starts, large images without a size and their data. */
export interface FileCounts { n: number; bytes: number; downloads: number; errors: number; nm: number; plays: number; large: number; largeBytes: number }
export const noCounts = (): FileCounts => ({ n: 0, bytes: 0, downloads: 0, errors: 0, nm: 0, plays: 0, large: 0, largeBytes: 0 })
export function addCounts(into: FileCounts, x: FileCounts): FileCounts {
  into.n += x.n; into.bytes += x.bytes; into.downloads += x.downloads; into.errors += x.errors; into.nm += x.nm; into.plays += x.plays; into.large += x.large; into.largeBytes += x.largeBytes
  return into
}
/** One file of one day: `by` is the source (file_day) or the website (file_origin_day). */
export interface FileRow extends FileCounts { project: string; bucket: number; dataset: string; file: string; missing: boolean; by: string }
export interface SeenRow { project: string; dataset: string; file: string; last: number }
export interface MediaBatch { days: FileRow[]; origins: FileRow[]; seen: SeenRow[] }

type Table = 'file_day' | 'file_origin_day'

/** The names a project day has already (after a restart of the server). At once on SQLite. */
export const mediaNames = (q: Query, project: string, day: number): Awaitable<DayNames> =>
  then(q.prepare('SELECT DISTINCT dataset, file, missing FROM file_day WHERE project = ? AND bucket = ? AND file <> ?').all(project, day, OTHER) as Awaitable<{ dataset: string; file: string; missing: number }[]>, (files) =>
    then(q.prepare('SELECT dataset, file, origin FROM file_origin_day WHERE project = ? AND bucket = ? AND origin <> ?').all(project, day, OTHER) as Awaitable<{ dataset: string; file: string; origin: string }[]>, (pairs) => ({
      files: new Set(files.filter((r) => !r.missing).map((r) => `${r.dataset}/${r.file}`)), missing: new Set(files.filter((r) => r.missing).map((r) => `${r.dataset}/${r.file}`)),
      origins: new Set(pairs.map((r) => r.origin)), pairs: new Set(pairs.map((r) => `${r.dataset}/${r.file} ${r.origin}`)),
    })))

// ------------------------------------------------------------------------------------------------ reads
/** The filters media traffic is kept by; the others are reported as not applied. */
const FILTERED: readonly FilterDim[] = ['dataset', 'source', 'origin']
/** Which rows to read: the reader's filter, or one file (its content hashes) of a dataset. */
export interface MediaWhere { f: Filter; r: Range; file?: { dataset: string; hashes: string[] } }

/** With a filter for the website the numbers come from the pairs; those are of the source "website". */
const tableFor = (f: Filter): Table => (f.dims?.origin ? 'file_origin_day' : 'file_day')

function where(x: MediaWhere, t: Table, o: { studio?: boolean } = {}): { sql: string; args: (string | number)[]; skipped: FilterDim[] } {
  const w = ['project = ?'], a: (string | number)[] = [x.f.project ?? '']
  const from = dayOf(x.r.from), to = Math.ceil(x.r.to / 1000)
  if (x.file) {
    // One file: a key seek per day instead of every file of the period.
    const days: number[] = []
    for (let d = from; d < to; d += DAY) days.push(d)
    w.push(inList('bucket', days)); a.push(...days)
    w.push('dataset = ?', inList('file', x.file.hashes), 'missing = 0'); a.push(x.file.dataset, ...x.file.hashes)
  } else { w.push('bucket >= ?', 'bucket < ?'); a.push(from, to) }
  if (x.f.scope) { w.push(inList('dataset', x.f.scope)); a.push(...x.f.scope) }
  if (x.f.dataset) { w.push('dataset = ?'); a.push(x.f.dataset) }
  const dims = x.f.dims ?? {}
  const kept = { dataset: dims.dataset, ...(t === 'file_day' ? { source: dims.source } : { origin: dims.origin }) }
  const s = dimSql(Object.fromEntries(Object.entries(kept).filter(([, v]) => v)), { dataset: 'dataset', source: 'source', origin: 'origin' }, false)
  w.push(...s.w); a.push(...s.a)
  // Rows per website are of the source "website": a source filter without it leaves nothing.
  if (t === 'file_origin_day' && dims.source && ((dims.source.in.length && !dims.source.in.includes('website')) || dims.source.not.includes('website'))) w.push('1 = 0')
  // The Studio's previews are not traffic of the file, unless the reader asks for the source.
  if (t === 'file_day') {
    if (o.studio) w.push("source = 'studio'")
    else if (!dims.source?.in.length) w.push("source <> 'studio'")
  }
  return { sql: w.join(' AND '), args: a, skipped: (Object.keys(dims) as FilterDim[]).filter((d) => !FILTERED.includes(d)) }
}
const COLS = SUMS.map((c) => `coalesce(sum(${c}), 0) AS ${c === 'large_bytes' ? 'largeBytes' : c}`).join(', ')

/** The dimensions of the filter that media traffic does not keep. */
export const unfilteredDims = (f: Filter): FilterDim[] => [...where({ f, r: { from: 0, to: 0 } }, tableFor(f)).skipped, ...(f.group ? ['group' as const] : []), ...(f.actorKind ? ['actorKind' as const] : [])]

export async function mediaTotals(q: Query, x: MediaWhere): Promise<FileCounts> {
  const t = tableFor(x.f), w = where(x, t)
  return await q.prepare(`SELECT ${COLS} FROM ${t} WHERE ${w.sql}`).get(...w.args) as unknown as FileCounts
}
/** What the Studio itself asked for (its previews), left out of every other number. */
export async function studioTotals(q: Query, x: MediaWhere): Promise<FileCounts> {
  const w = where({ ...x, f: { ...x.f, dims: x.f.dims?.dataset ? { dataset: x.f.dims.dataset } : {} } }, 'file_day', { studio: true })
  return await q.prepare(`SELECT ${COLS} FROM file_day WHERE ${w.sql}`).get(...w.args) as unknown as FileCounts
}
export type MediaByFile = FileCounts & { dataset: string; file: string; missing: number; lastDay: number }
export async function mediaByFile(q: Query, x: MediaWhere): Promise<MediaByFile[]> {
  const t = tableFor(x.f), w = where(x, t)
  return await q.prepare(`SELECT dataset, file, missing, max(bucket) AS lastDay, ${COLS} FROM ${t} WHERE ${w.sql} GROUP BY dataset, file, missing ORDER BY dataset, file, missing`).all(...w.args) as never
}
export async function mediaByDay(q: Query, x: MediaWhere): Promise<(FileCounts & { bucket: number })[]> {
  const t = tableFor(x.f), w = where(x, t)
  return await q.prepare(`SELECT bucket, ${COLS} FROM ${t} WHERE ${w.sql} GROUP BY bucket ORDER BY bucket`).all(...w.args) as never
}
/** Per source (file_day) of one file. */
export async function mediaBySource(q: Query, x: MediaWhere): Promise<(FileCounts & { source: string })[]> {
  const w = where(x, 'file_day')
  return await q.prepare(`SELECT source, ${COLS} FROM file_day WHERE ${w.sql} GROUP BY source ORDER BY n DESC, source`).all(...w.args) as never
}
/** Per website, and per website and file. The filters of the source do not apply: every row is a website's. */
export type MediaByOrigin = FileCounts & { origin: string; dataset: string; file: string; missing: number }
export async function mediaByOrigin(q: Query, x: MediaWhere): Promise<MediaByOrigin[]> {
  const w = where(x, 'file_origin_day')
  return await q.prepare(`SELECT origin, dataset, file, missing, ${COLS} FROM file_origin_day WHERE ${w.sql} GROUP BY origin, dataset, file, missing ORDER BY sum(n) DESC, origin, dataset, file`).all(...w.args) as never
}
/** The first day with media traffic of a project (ms), or null: what a period can cover. */
export async function mediaSince(q: Query, project: string): Promise<number | null> {
  const b = (await q.prepare('SELECT min(bucket) AS b FROM file_day WHERE project = ?').get(project) as { b: number | null }).b
  return b === null ? null : b * 1000
}
/** The last day each file of a dataset was served (ms), by content hash. */
export async function mediaSeen(q: Query, project: string, dataset: string): Promise<Map<string, number>> {
  return new Map((await q.prepare('SELECT file, last FROM file_seen WHERE project = ? AND dataset = ?').all(project, dataset) as { file: string; last: number }[]).map((r) => [r.file, r.last * 1000]))
}
