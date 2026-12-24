// TES-983: the media traffic tables of analytics.db (migrations/003_media_traffic.sql). One row per UTC day, dataset,
// file and source (file_day), one per website that asked for the file (file_origin_day), and the last day each file was
// served (file_seen). AnalyticsStore calls the writes inside its own transaction; the reports read with the functions
// below (src/analytics/media.ts).
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { OTHER, dimSql, type FilterDim } from './filters.ts'
import type { Steps, Work } from './sqlite/steps.ts'
import type { Filter, Range } from './store.ts'

export const DAY = 86400
export const dayOf = (ms: number): number => Math.floor(ms / 1000 / DAY) * DAY

/**
 * What a project keeps per day. While a day runs, new files are named until `openFiles`; once it is over, the busiest
 * `files` stay and the rest is summed as "(other)". The same for addresses that do not exist and for the pairs of a
 * file and a website. A scan of random addresses only fills `openMissing`.
 */
export const MEDIA_CAPS = { files: 1000, openFiles: 5000, missing: 100, openMissing: 500, origins: 100, pairs: 2000, openPairs: 5000 } as const

const SUMS = ['n', 'bytes', 'downloads', 'errors', 'nm', 'plays', 'large', 'large_bytes'] as const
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
const byColumn = (t: Table) => (t === 'file_day' ? 'source' : 'origin')

// ------------------------------------------------------------------------------------------------ writes
export function writeMedia(db: DatabaseSync, b: MediaBatch): void {
  for (const [t, rows] of [['file_day', b.days], ['file_origin_day', b.origins]] as const) {
    if (!rows.length) continue
    const up = stmt(db, `INSERT INTO ${t} (project, bucket, dataset, file, missing, ${byColumn(t)}, ${SUMS.join(', ')}) VALUES (${Array(6 + SUMS.length).fill('?').join(',')})
      ON CONFLICT DO UPDATE SET ${SUMS.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')}`)
    for (const x of rows) up.run(x.project, x.bucket, x.dataset, x.file, x.missing ? 1 : 0, x.by, x.n, x.bytes, x.downloads, x.errors, x.nm, x.plays, x.large, x.largeBytes)
  }
  if (b.seen.length) {
    const up = stmt(db, 'INSERT INTO file_seen (project, dataset, file, last) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET last = excluded.last WHERE excluded.last > last')
    for (const s of b.seen) up.run(s.project, s.dataset, s.file, s.last)
  }
}

/** The names a project day has already (after a restart of the server). */
export function mediaNames(db: DatabaseSync, project: string, day: number): { files: Set<string>; missing: Set<string>; origins: Set<string>; pairs: Set<string> } {
  const out = { files: new Set<string>(), missing: new Set<string>(), origins: new Set<string>(), pairs: new Set<string>() }
  for (const r of stmt(db, 'SELECT DISTINCT dataset, file, missing FROM file_day WHERE project = ? AND bucket = ? AND file <> ?').all(project, day, OTHER) as { dataset: string; file: string; missing: number }[]) {
    (r.missing ? out.missing : out.files).add(`${r.dataset}/${r.file}`)
  }
  for (const r of stmt(db, 'SELECT dataset, file, origin FROM file_origin_day WHERE project = ? AND bucket = ? AND origin <> ?').all(project, day, OTHER) as { dataset: string; file: string; origin: string }[]) {
    out.origins.add(r.origin); out.pairs.add(`${r.dataset}/${r.file} ${r.origin}`)
  }
  return out
}

/** Sum the rows `where` names into one with other key values, and delete them. */
function fold(db: DatabaseSync, t: Table, where: string, args: (string | number)[], to: { file?: string; by?: string }): void {
  const by = byColumn(t)
  stmt(db, `INSERT INTO ${t} (project, bucket, dataset, file, missing, ${by}, ${SUMS.join(', ')})
    SELECT project, bucket, dataset, ${to.file === undefined ? 'file' : '?'} AS f, missing, ${to.by === undefined ? by : '?'} AS b, ${SUMS.map((c) => `sum(${c})`).join(', ')} FROM ${t} WHERE ${where} GROUP BY project, bucket, dataset, f, missing, b
    ON CONFLICT DO UPDATE SET ${SUMS.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')}`).run(...(to.file === undefined ? [] : [to.file]), ...(to.by === undefined ? [] : [to.by]), ...args)
  stmt(db, `DELETE FROM ${t} WHERE ${where}`).run(...args)
}

/**
 * Keep the busiest files, missing addresses and file and website pairs of one project day; the rest becomes "(other)".
 * TES-994: in steps. What is folded was the least busy, so a run that stopped in the middle picks the same rest again.
 */
export function* trimMediaDay(steps: Steps, project: string, day: number, caps: { files: number; missing: number; pairs: number } = MEDIA_CAPS): Work {
  const db = steps.db
  const each = function* <T>(kind: string, rest: T[], f: (r: T) => void): Work {
    let i = 0
    if (rest.length) yield* steps.all(kind, (n) => { const part = rest.slice(i, i + n); i += part.length; part.forEach(f); return i < rest.length ? n : 0 })
  }
  for (const [missing, cap] of [[0, caps.files], [1, caps.missing]]) {
    // The Studio's own previews do not make a file busy.
    const rest = stmt(db, `SELECT dataset, file FROM file_day WHERE project = ? AND bucket = ? AND missing = ? AND file <> ? GROUP BY dataset, file
      ORDER BY sum(CASE WHEN source = 'studio' THEN 0 ELSE n END) DESC, sum(bytes) DESC, dataset, file LIMIT -1 OFFSET ?`).all(project, day, missing, OTHER, cap) as { dataset: string; file: string }[]
    const where = 'project = ? AND bucket = ? AND dataset = ? AND file = ? AND missing = ?'
    yield* each('media files', rest, (r) => { for (const t of ['file_day', 'file_origin_day'] as const) fold(db, t, where, [project, day, r.dataset, r.file, missing], { file: OTHER }) })
  }
  const pairs = stmt(db, `SELECT dataset, file, missing, origin FROM file_origin_day WHERE project = ? AND bucket = ? AND origin <> ? ORDER BY n DESC, bytes DESC, dataset, file, origin LIMIT -1 OFFSET ?`)
    .all(project, day, OTHER, caps.pairs) as { dataset: string; file: string; missing: number; origin: string }[]
  yield* each('media pairs', pairs, (r) => fold(db, 'file_origin_day', 'project = ? AND bucket = ? AND dataset = ? AND file = ? AND missing = ? AND origin = ?', [project, day, r.dataset, r.file, r.missing, r.origin], { by: OTHER }))
}

/** The caps of the days that are over, once a day (retention deletes the old rows with those of the other tables). */
export function* compactMedia(steps: Steps, o: { now: number; projects: () => string[]; meta: (k: string) => string | null; setMeta: (k: string, v: string) => void }): Work {
  const today = dayOf(o.now)
  const from = Number(o.meta('media_trimmed') ?? 0)
  if (from >= today) return
  for (const p of o.projects()) {
    // One day back: a flush at midnight can still have written to the day before.
    for (const d of stmt(steps.db, 'SELECT DISTINCT bucket FROM file_day WHERE project = ? AND bucket >= ? AND bucket < ?').all(p, from - DAY, today) as { bucket: number }[]) { yield* trimMediaDay(steps, p, d.bucket); yield* steps.breathe() }
  }
  steps.tx(() => o.setMeta('media_trimmed', String(today)))
}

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
    w.push(`bucket IN (SELECT value FROM json_each(?))`); a.push(JSON.stringify(days))
    w.push('dataset = ?', 'file IN (SELECT value FROM json_each(?))', 'missing = 0'); a.push(x.file.dataset, JSON.stringify(x.file.hashes))
  } else { w.push('bucket >= ?', 'bucket < ?'); a.push(from, to) }
  if (x.f.scope) { w.push(`dataset IN (SELECT value FROM json_each(?))`); a.push(JSON.stringify(x.f.scope)) }
  if (x.f.dataset) { w.push('dataset = ?'); a.push(x.f.dataset) }
  const dims = x.f.dims ?? {}
  const kept = { dataset: dims.dataset, ...(t === 'file_day' ? { source: dims.source } : { origin: dims.origin }) }
  const s = dimSql(Object.fromEntries(Object.entries(kept).filter(([, v]) => v)), { dataset: 'dataset', source: 'source', origin: 'origin' }, false)
  w.push(...s.w); a.push(...s.a)
  // Rows per website are of the source "website": a source filter without it leaves nothing.
  if (t === 'file_origin_day' && dims.source && ((dims.source.in.length && !dims.source.in.includes('website')) || dims.source.not.includes('website'))) w.push('0')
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

export function mediaTotals(db: DatabaseSync, x: MediaWhere): FileCounts {
  const t = tableFor(x.f), w = where(x, t)
  return stmt(db, `SELECT ${COLS} FROM ${t} WHERE ${w.sql}`).get(...w.args) as unknown as FileCounts
}
/** What the Studio itself asked for (its previews), left out of every other number. */
export function studioTotals(db: DatabaseSync, x: MediaWhere): FileCounts {
  const w = where({ ...x, f: { ...x.f, dims: x.f.dims?.dataset ? { dataset: x.f.dims.dataset } : {} } }, 'file_day', { studio: true })
  return stmt(db, `SELECT ${COLS} FROM file_day WHERE ${w.sql}`).get(...w.args) as unknown as FileCounts
}
export type MediaByFile = FileCounts & { dataset: string; file: string; missing: number; lastDay: number }
export function mediaByFile(db: DatabaseSync, x: MediaWhere): MediaByFile[] {
  const t = tableFor(x.f), w = where(x, t)
  return stmt(db, `SELECT dataset, file, missing, max(bucket) AS lastDay, ${COLS} FROM ${t} WHERE ${w.sql} GROUP BY dataset, file, missing`).all(...w.args) as never
}
export function mediaByDay(db: DatabaseSync, x: MediaWhere): (FileCounts & { bucket: number })[] {
  const t = tableFor(x.f), w = where(x, t)
  return stmt(db, `SELECT bucket, ${COLS} FROM ${t} WHERE ${w.sql} GROUP BY bucket ORDER BY bucket`).all(...w.args) as never
}
/** Per source (file_day) of one file. */
export function mediaBySource(db: DatabaseSync, x: MediaWhere): (FileCounts & { source: string })[] {
  const w = where(x, 'file_day')
  return stmt(db, `SELECT source, ${COLS} FROM file_day WHERE ${w.sql} GROUP BY source ORDER BY n DESC, source`).all(...w.args) as never
}
/** Per website, and per website and file. The filters of the source do not apply: every row is a website's. */
export type MediaByOrigin = FileCounts & { origin: string; dataset: string; file: string; missing: number }
export function mediaByOrigin(db: DatabaseSync, x: MediaWhere): MediaByOrigin[] {
  const w = where(x, 'file_origin_day')
  return stmt(db, `SELECT origin, dataset, file, missing, ${COLS} FROM file_origin_day WHERE ${w.sql} GROUP BY origin, dataset, file, missing ORDER BY sum(n) DESC, origin, dataset, file`).all(...w.args) as never
}
/** The first day with media traffic of a project (ms), or null: what a period can cover. */
export function mediaSince(db: DatabaseSync, project: string): number | null {
  const b = (stmt(db, 'SELECT min(bucket) AS b FROM file_day WHERE project = ?').get(project) as { b: number | null }).b
  return b === null ? null : b * 1000
}
/** The last day each file of a dataset was served (ms), by content hash. */
export function mediaSeen(db: DatabaseSync, project: string, dataset: string): Map<string, number> {
  return new Map((stmt(db, 'SELECT file, last FROM file_seen WHERE project = ? AND dataset = ?').all(project, dataset) as { file: string; last: number }[]).map((r) => [r.file, r.last * 1000]))
}
