// TES-994: the size of the request log (table `requests`) and its limit. The table `request_log` has one row per project
// with the rows and bytes its part of the log takes: writes add to it and deletes take from it in the same transaction,
// so nothing scans the log to measure it. A file from before the table is counted once, in short steps.
//
// The bytes are an estimate from the lengths of a row's texts (ROW_BYTES): the row, its entries in the ten indexes and
// the room SQLite leaves in their pages. test/analytics-log-limit.test.ts compares it with dbstat.
//
// Over the limit the oldest rows of the largest projects go first: every project may use up to a level, and the level is
// the one at which all of them together fit, so a loud project never pushes out the log of a quiet one.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../../store/sqlite/db.ts'
import type { LogSize } from '../run-read.ts'
import type { Steps, Work } from './steps.ts'

const len = (c: string) => `coalesce(octet_length(${c}), 0)`
const TEXTS = ['project', 'dataset', 'method', 'route', 'grp', 'cache', 'principal', 'actor', 'actor_label', 'tool', 'fw_action', 'fw_rule', 'ip', 'ua', 'fp', 'params', 'error', 'rid', 'path', 'qs', 'referer',
  'err_message', 'err_hint', 'err_details', 'err_stack', 'error_id', 'timing', 'tag', 'client', 'origin', 'source', 'types']
/** The bytes one row takes in the file, with its index entries (SQL over the columns of `requests`). */
export const ROW_BYTES = `CAST(220 + 1.06 * (${TEXTS.map(len).join(' + ')}) + 1.25 * (6 * ${len('project')} + ${['rid', 'fp', 'source', 'tag', 'origin', 'client'].map(len).join(' + ')}) AS INTEGER)`

/** Meta: the rows of an older file are counted (`request_log` is complete). */
const COUNTED = 'request_log_counted'
/** Meta: a file that was over the default limit when it was first counted: its rows go from this time on (ms). */
const LIMIT_FROM = 'request_log_limit_from'
/** How long an upgraded server keeps a log above the default limit, so an admin can choose another one first. */
export const LIMIT_GRACE_MS = 24 * 3600_000
/** The limit removes a little more than it must, so it does not run for every new row. */
const TRIM_TO = 0.98

const meta = (db: DatabaseSync, k: string) => (stmt(db, 'SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v ?? null
const setMeta = (db: DatabaseSync, k: string, v: string) => { stmt(db, 'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT DO UPDATE SET v = excluded.v').run(k, v) }
const add = (db: DatabaseSync, project: string, rows: number, bytes: number) => {
  stmt(db, 'INSERT INTO request_log (project, rows, bytes) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET rows = rows + excluded.rows, bytes = bytes + excluded.bytes').run(project, rows, bytes)
}

/** What the log of each project takes. Rows an older file had before are missing until the first retention run counted them. */
export const logSizes = (db: DatabaseSync): LogSize[] => stmt(db, 'SELECT project, rows, bytes, cut FROM request_log').all() as unknown as LogSize[]
export const logBytes = (db: DatabaseSync): number => (stmt(db, 'SELECT coalesce(sum(bytes), 0) b FROM request_log').get() as { b: number }).b

/** Add the rows written after `lastId` (inside the transaction that wrote them). */
export function countWritten(db: DatabaseSync, lastId: number): void {
  for (const r of stmt(db, `SELECT project, count(*) n, sum(${ROW_BYTES}) b FROM requests WHERE id > ? GROUP BY project`).all(lastId) as { project: string; n: number; b: number }[]) add(db, r.project, r.n, r.b)
}

export class RequestLog {
  #steps: Steps
  #db: DatabaseSync
  /** Changes with every delete: a count of an older file that sees one starts again. */
  #deletes = 0

  constructor(steps: Steps) { this.#steps = steps; this.#db = steps.db }

  /**
   * Delete at most `n` rows of a project, the oldest first (`before`: only older ones, ms), inside a transaction.
   * `limit` marks them as removed by the size limit.
   */
  delete(project: string, n: number, o: { before?: number; limit?: boolean } = {}): { rows: number; bytes: number } {
    const gone = stmt(this.#db, `DELETE FROM requests WHERE id IN (SELECT id FROM requests WHERE project = ? ${o.before === undefined ? '' : 'AND ts < ? '}ORDER BY ts LIMIT ?) RETURNING ts, ${ROW_BYTES} b`)
      .all(...(o.before === undefined ? [project, n] : [project, o.before, n])) as { ts: number; b: number }[]
    if (!gone.length) return { rows: 0, bytes: 0 }
    this.#deletes++
    let bytes = 0, last = 0
    for (const r of gone) { bytes += r.b; if (r.ts > last) last = r.ts }
    if (meta(this.#db, COUNTED)) {
      stmt(this.#db, 'UPDATE request_log SET rows = max(0, rows - ?), bytes = CASE WHEN rows <= ? THEN 0 ELSE max(0, bytes - ?) END WHERE project = ?').run(gone.length, gone.length, bytes, project)
      if (o.limit) stmt(this.#db, 'UPDATE request_log SET cut = max(coalesce(cut, 0), ?) WHERE project = ?').run(last, project)
    }
    return { rows: gone.length, bytes }
  }

  /** Forget a project (its rows are gone). */
  forget(project: string): void { stmt(this.#db, 'DELETE FROM request_log WHERE project = ? AND NOT EXISTS (SELECT 1 FROM requests WHERE project = ?)').run(project, project) }

  /**
   * Count the rows of a file that had a log before `request_log`: the rows from an index, their size from a sample.
   * Rows written meanwhile are counted by their write. A restart in the middle starts over.
   */
  *count(projects: () => string[], o: { now: number; limit: number; limitSet: boolean }): Work {
    while (!meta(this.#db, COUNTED)) {
      const from = this.#deletes
      const top = this.#steps.tx(() => {
        stmt(this.#db, 'DELETE FROM request_log').run()
        return (stmt(this.#db, 'SELECT coalesce(max(id), 0) m FROM requests').get() as { m: number }).m
      })
      const got: { project: string; rows: number; bytes: number }[] = []
      for (const p of projects()) {
        let rows = 0, at = 0
        yield* this.#steps.all('count', (n) => {
          const r = stmt(this.#db, 'SELECT count(*) n, max(id) m FROM (SELECT id FROM requests WHERE project = ? AND id > ? AND id <= ? ORDER BY id LIMIT ?)').get(p, at, top, n) as { n: number; m: number | null }
          rows += r.n; at = r.m ?? at
          return r.n
        })
        // The newest and the oldest rows: a log can have changed its shape since it began.
        const half = (dir: string) => (stmt(this.#db, `SELECT avg(b) b FROM (SELECT ${ROW_BYTES} b FROM requests WHERE project = ? AND id <= ? ORDER BY id ${dir} LIMIT 100)`).get(p, top) as { b: number | null }).b ?? 0
        if (rows) got.push({ project: p, rows, bytes: Math.round(rows * (half('DESC') + half('ASC')) / 2) })
        yield* this.#steps.breathe()
      }
      this.#steps.tx(() => {
        if (this.#deletes !== from) return // rows went meanwhile (an erase): count again
        for (const x of got) add(this.#db, x.project, x.rows, x.bytes)
        setMeta(this.#db, COUNTED, String(o.now))
        if (!o.limitSet && got.reduce((n, x) => n + x.bytes, 0) > o.limit) setMeta(this.#db, LIMIT_FROM, String(o.now + LIMIT_GRACE_MS))
      })
      yield* this.#steps.breathe()
    }
  }

  /** What the log of each project takes. */
  sizes(): LogSize[] { return logSizes(this.#db) }
  /** The time from which the default limit removes rows of a log that was larger before the limit existed (ms), or null. */
  limitFrom(): number | null { const v = meta(this.#db, LIMIT_FROM); return v === null ? null : Number(v) }

  /** Bring the log under `limit` bytes: the oldest rows of the largest projects go. */
  *trim(o: { now: number; limit: number; limitSet: boolean }): Work {
    if (!meta(this.#db, COUNTED)) return
    const from = this.limitFrom()
    if (from !== null && !o.limitSet && o.now < from) return
    const sizes = logSizes(this.#db)
    if (sizes.reduce((n, x) => n + x.bytes, 0) <= o.limit) return
    const level = levelFor(sizes.map((x) => x.bytes), o.limit * TRIM_TO)
    for (const { project, bytes } of sizes) {
      let left = bytes - level
      if (left <= 0) continue
      // Never more than the project is over: the last step takes about as many rows as are still too many.
      const each = bytes / Math.max(1, sizes.find((x) => x.project === project)!.rows)
      yield* this.#steps.all('requests', (n) => {
        const want = Math.min(n, Math.ceil(left / each))
        if (want <= 0) return 0
        const gone = this.delete(project, want, { limit: true })
        left -= gone.bytes
        return gone.rows < want || left <= 0 ? 0 : n
      })
    }
  }
}

/** The level L at which the sum of min(size, L) is `total`: what is above it goes. */
export function levelFor(sizes: number[], total: number): number {
  const sorted = [...sizes].sort((a, b) => a - b)
  let left = total
  for (const [i, s] of sorted.entries()) {
    const share = left / (sorted.length - i)
    if (s >= share) return Math.floor(share)
    left -= s
  }
  return Infinity
}
