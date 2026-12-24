// TES-983: the daily caps of the media traffic (../media-store.ts) on SQLite, as stepwise work.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../../store/sqlite/db.ts'
import { OTHER } from '../filters.ts'
import { DAY, MEDIA_CAPS, dayOf } from '../media-store.ts'
import { MEDIA_SUMS as SUMS } from '../tables.ts'
import type { Steps, Work } from './steps.ts'

type Table = 'file_day' | 'file_origin_day'
const byColumn = (t: Table) => (t === 'file_day' ? 'source' : 'origin')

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
