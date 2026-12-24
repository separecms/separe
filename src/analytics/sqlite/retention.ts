// TES-994: the maintenance of analytics.db as stepwise work (./steps.ts): retention and the size limit of the request log,
// the roll-up of the hourly rows into day and month rows, and the erase of a project's data. The collector runs one piece
// at a time with pauses between the steps; every step commits a state that reads, writes and a restart can continue from.
//
// Deletes go along the primary key, project after project: a window of rows is found by its last key, then deleted as one
// range. A run with nothing to delete makes one index seek per project and table.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../../store/sqlite/db.ts'
import { compactMedia, dayOf } from '../media-store.ts'
import { RequestLog } from './request-log.ts'
import { Steps, type Work } from './steps.ts'
import { CUBE_DIMS, DAY, FAMILIES, HOUR, familyColumns, familyDef, monthCeil, type Key, type RollCursor, type TierFamily } from '../tiers.ts'

/** The tables keyed (project, bucket, …): the key columns after those two. */
const BUCKET_KEYS: Record<string, string[]> = {
  rollup_minute: familyDef('rollup').keys, route_minute: familyDef('route').keys, query_minute: familyDef('query').keys, dim_minute: [...CUBE_DIMS],
  query_caller_hour: ['dataset', 'fp', 'caller'], query_error_hour: ['dataset', 'fp', 'code'],
  file_day: ['dataset', 'file', 'missing', 'source'], file_origin_day: ['dataset', 'file', 'missing', 'origin'],
  ...Object.fromEntries(FAMILIES.flatMap((f) => (['hour', 'day', 'month'] as const).map((t) => [`${f}_${t}`, familyDef(f).keys]))),
}
/** The tables keyed (project, …) without a period: the key columns after the project, and the time column their age counts from. */
const OTHER_KEYS: Record<string, { keys: string[]; age: string | null }> = {
  queries: { keys: ['fp'], age: 'last_seen' }, query_callers: { keys: ['fp', 'caller'], age: 'last_seen' }, dim_labels: { keys: ['dim', 'value'], age: 'last' },
  content_daily: { keys: ['day', 'dataset'], age: 'ts' }, file_seen: { keys: ['dataset', 'file'], age: 'last' }, alert_state: { keys: ['rule'], age: null },
}
/** Every table that holds rows of a project (the storage view, the erase, retention of deleted projects). */
export const PROJECT_TABLES = ['requests', 'alert_events', ...Object.keys(OTHER_KEYS), ...Object.keys(BUCKET_KEYS)]

export interface CompactOptions {
  now: number
  /** Days the request log of a project is kept; null: the project does not exist, its data goes. */
  rawDays: (project: string) => number | null
  minuteDays: number
  hourDays: number
  minuteStatsHours?: number
  /** The size limit of the request log (bytes; none: no limit), and whether an admin chose it. */
  logBytes?: number
  logLimitSet?: boolean
}

const marks = (n: number) => Array(n).fill('?').join(',')

export class Retention {
  readonly steps: Steps
  readonly log: RequestLog
  #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
    this.steps = new Steps(db)
    this.log = new RequestLog(this.steps)
  }

  #meta(k: string): string | null { return (stmt(this.#db, 'SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v ?? null }
  #setMeta(k: string, v: string) { stmt(this.#db, 'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT DO UPDATE SET v = excluded.v').run(k, v) }
  #dropMeta(k: string) { stmt(this.#db, 'DELETE FROM meta WHERE k = ?').run(k) }

  /** The distinct projects of a table whose key or an index starts with `project`: one seek per project instead of a scan. */
  projectsOf(table: string): string[] {
    return (stmt(this.#db, `WITH RECURSIVE p(v) AS (SELECT min(project) FROM ${table} UNION ALL SELECT (SELECT min(project) FROM ${table} WHERE project > p.v) FROM p WHERE p.v IS NOT NULL)
      SELECT v FROM p WHERE v IS NOT NULL`).all() as { v: string }[]).map((r) => r.v)
  }

  // ---------------------------------------------------------------------------------------------- deletes
  /** Delete the rows of one project (before `cut`, in tables with a period) along the key. */
  *#deleteKeyed(table: string, project: string, cut?: number): Work {
    const keys = [...(BUCKET_KEYS[table] ? ['bucket', ...BUCKET_KEYS[table]] : OTHER_KEYS[table].keys)]
    const cond = cut === undefined ? 'project = ?' : 'project = ? AND bucket < ?', args = cut === undefined ? [project] : [project, cut]
    if (!stmt(this.#db, `SELECT 1 FROM ${table} WHERE ${cond} LIMIT 1`).get(...args)) return
    const list = keys.join(', ')
    yield* this.steps.all(table, (n) => {
      const end = stmt(this.#db, `SELECT ${list} FROM ${table} WHERE ${cond} ORDER BY ${list} LIMIT 1 OFFSET ?`).get(...args, n - 1) as Record<string, string | number> | undefined
      const r = end ? stmt(this.#db, `DELETE FROM ${table} WHERE project = ? AND (${list}) <= (${marks(keys.length)})`).run(project, ...keys.map((k) => end[k]))
        : stmt(this.#db, `DELETE FROM ${table} WHERE ${cond}`).run(...args)
      return Number(r.changes)
    })
  }
  *#deleteBefore(table: string, cut: number): Work {
    for (const p of this.projectsOf(table)) { yield* this.#deleteKeyed(table, p, cut); yield* this.steps.breathe() }
  }
  /** Rows of a table without an index on their age: the table is read once, a window of its key at a time. */
  *#sweep(table: string, cut: number): Work {
    const { keys, age } = OTHER_KEYS[table]
    const all = ['project', ...keys], list = all.join(', '), key = `(${list})`
    let at: Key | null = null
    yield* this.steps.all(`sweep ${table}`, (n) => {
      const from = at ? `${key} > (${marks(all.length)})` : '1'
      const end = stmt(this.#db, `SELECT ${list} FROM ${table} WHERE ${from} ORDER BY ${list} LIMIT 1 OFFSET ?`).get(...(at ?? []), n - 1) as Record<string, string | number> | undefined
      const to: Key | null = end ? all.map((k) => end[k]) : null
      stmt(this.#db, `DELETE FROM ${table} WHERE ${from}${to ? ` AND ${key} <= (${marks(all.length)})` : ''} AND ${age} < ?`).run(...(at ?? []), ...(to ?? []), cut)
      at = to
      return to ? n : 0
    })
  }
  *#deleteAlerts(project: string, before?: number): Work {
    const cond = `project = ?${before === undefined ? '' : ' AND ts < ?'}`, args = before === undefined ? [project] : [project, before]
    if (!stmt(this.#db, `SELECT 1 FROM alert_events WHERE ${cond} LIMIT 1`).get(...args)) return
    yield* this.steps.all('alert_events', (n) => Number(stmt(this.#db, `DELETE FROM alert_events WHERE id IN (SELECT id FROM alert_events WHERE ${cond} ORDER BY ts LIMIT ?)`).run(...args, n).changes))
  }
  *#deleteRequests(project: string, before?: number): Work {
    if (!stmt(this.#db, `SELECT 1 FROM requests WHERE project = ?${before === undefined ? '' : ' AND ts < ?'} LIMIT 1`).get(...(before === undefined ? [project] : [project, before]))) return
    yield* this.steps.all('requests', (n) => this.log.delete(project, n, { before }).rows)
  }

  /** Every row of one project. Nothing may write rows of the project meanwhile (the collector leaves them out). */
  *erase(project: string): Work {
    // The request log and who did what first: the rows with personal data.
    yield* this.#deleteRequests(project)
    yield* this.#deleteAlerts(project)
    for (const t of [...Object.keys(OTHER_KEYS), ...Object.keys(BUCKET_KEYS)]) { yield* this.#deleteKeyed(t, project); yield* this.steps.breathe() }
    this.log.forget(project)
  }

  // ---------------------------------------------------------------------------------------------- retention
  /** Retention of every table, the size limit of the request log, and the data of deleted projects. */
  *compact(o: CompactOptions): Work {
    const known = new Map<string, number | null>()
    const days = (p: string) => { let d = known.get(p); if (d === undefined) known.set(p, (d = o.rawDays(p))); return d }
    const limit = { now: o.now, limit: o.logBytes ?? Infinity, limitSet: o.logLimitSet ?? false }
    yield* this.log.count(() => this.projectsOf('requests'), limit)
    for (const p of this.projectsOf('requests')) { const d = days(p); if (d !== null) yield* this.#deleteRequests(p, o.now - d * 86400_000) }
    yield* this.log.trim(limit)

    // Deleted projects: also those whose log is gone already.
    const gone = new Set<string>()
    for (const t of PROJECT_TABLES) { for (const p of this.projectsOf(t)) if (days(p) === null) gone.add(p); yield* this.steps.breathe() }
    for (const p of gone) yield* this.erase(p)

    const at = Math.floor(o.now / 1000)
    const minuteCut = at - o.minuteDays * DAY, hourCut = at - o.hourDays * DAY, statsCut = at - (o.minuteStatsHours ?? 48) * HOUR
    yield* this.#deleteBefore('rollup_minute', minuteCut)
    for (const t of ['route_minute', 'query_minute', 'dim_minute']) yield* this.#deleteBefore(t, statsCut)
    // Day and month rows of a period that loses hours are not read from here on; they go first.
    const first = Math.ceil(hourCut / HOUR) * HOUR // the first hour kept
    if (first > Number(this.#meta('tiers_from') ?? 0)) this.steps.tx(() => this.#setMeta('tiers_from', String(first)))
    for (const f of FAMILIES) { yield* this.#deleteBefore(`${f}_day`, Math.ceil(first / DAY) * DAY); yield* this.#deleteBefore(`${f}_month`, monthCeil(first)) }
    for (const t of [...FAMILIES.map((f) => `${f}_hour`), 'query_caller_hour', 'query_error_hour']) yield* this.#deleteBefore(t, hourCut)
    const old = o.now - o.hourDays * 86400_000
    for (const p of this.projectsOf('alert_events')) yield* this.#deleteAlerts(p, old)
    const mediaCut = dayOf(hourCut * 1000)
    for (const t of ['file_day', 'file_origin_day']) yield* this.#deleteBefore(t, mediaCut)
    yield* compactMedia(this.steps, { now: o.now, projects: () => this.projectsOf('file_day'), meta: (k) => this.#meta(k), setMeta: (k, v) => this.#setMeta(k, v) })
    // Tables without an index on the age are read whole: once an hour.
    if (this.#meta('swept') === String(first)) return
    for (const [t, x] of Object.entries(OTHER_KEYS)) if (x.age) yield* this.#sweep(t, t === 'file_seen' ? mediaCut : old)
    this.steps.tx(() => this.#setMeta('swept', String(first)))
  }

  // ---------------------------------------------------------------------------------------------- TES-508: day and month rows
  /** Hours before this (epoch seconds, a whole hour) are in the day and month rows; null until the first roll-up. */
  tiersUntil(): number | null { const v = this.#meta('tiers_until'); return v === null ? null : Number(v) }
  /** The first hour the day and month rows are read for (the retention cut of the last run). */
  tiersFrom(): number { return Number(this.#meta('tiers_from') ?? 0) }
  /** Where a roll-up stopped inside a range of hours, or null. */
  cursor(): RollCursor | null { const v = this.#meta('tiers_cursor'); return v === null ? null : JSON.parse(v) as RollCursor }

  /**
   * Add the hours that have ended to the day and month rows and move the watermark past them: one range of at most
   * `maxHours`, or the one a run before did not finish. The first call on a file starts at its oldest hour. Returns true
   * when the watermark has reached the current hour.
   */
  *rollUp(now: number, maxHours: number): Work<boolean> {
    const target = Math.floor(now / 1000 / HOUR) * HOUR
    if (this.tiersUntil() === null) this.steps.tx(() => { if (this.tiersUntil() === null) this.#setMeta('tiers_until', String(this.#oldestHour() ?? target)) })
    const until = this.tiersUntil()!
    let cursor = this.cursor()
    if (!cursor) {
      const to = Math.min(target, until + maxHours * HOUR)
      if (to <= until) return true
      cursor = { to, at: null }
    }
    const { to } = cursor
    for (let i = Number(cursor.at?.[0] ?? 0); i < FAMILIES.length; i++) {
      const f = FAMILIES[i], here: Key | null = cursor.at?.[0] === i ? cursor.at : null
      for (const p of this.projectsOf(`${f}_hour`)) {
        const at: Key | null = here && here[1] === p ? here.slice(2) : null
        if (here && !at && this.#before(p, String(here[1]))) continue // done before the restart
        yield* this.#rollProject(f, i, p, until, to, at)
        yield* this.steps.breathe()
      }
    }
    this.steps.tx(() => { this.#setMeta('tiers_until', String(to)); this.#dropMeta('tiers_cursor') })
    return to >= target
  }
  /** SQLite's order of two project ids. */
  #before(a: string, b: string): boolean { return Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 }

  /** Sum the hours [until, to) of one project and family into its day and month rows, from the key `at` on. */
  *#rollProject(f: TierFamily, i: number, project: string, until: number, to: number, at: Key | null): Work {
    const x = familyDef(f), cols = familyColumns(f), keys = ['bucket', ...x.keys], list = keys.join(', '), key = `(${list})`
    if (at && Number(at[0]) >= to) return
    const start = (): { sql: string; args: Key } => (at ? { sql: `${key} > (${marks(at.length)})`, args: at } : { sql: 'bucket >= ?', args: [until] })
    { const s = start(); if (!stmt(this.#db, `SELECT 1 FROM ${f}_hour WHERE project = ? AND ${s.sql} AND bucket < ? LIMIT 1`).get(project, ...s.args, to)) return }
    const set = [...x.sums.map((c) => `${c} = ${c} + excluded.${c}`), ...(x.latest ?? []).map((c) => `${c} = coalesce(excluded.${c}, ${c})`),
      ...(x.stats ? ['ms_max = max(ms_max, excluded.ms_max)', 'hist = hist_merge(hist, excluded.hist)'] : [])]
    yield* this.steps.all(`roll ${f}`, (n) => {
      const s = start()
      const end = stmt(this.#db, `SELECT ${list} FROM ${f}_hour WHERE project = ? AND ${s.sql} AND bucket < ? ORDER BY ${list} LIMIT 1 OFFSET ?`).get(project, ...s.args, to, n - 1) as Record<string, string | number> | undefined
      const last: Key | null = end ? keys.map((k) => end[k]) : null
      for (const tier of ['day', 'month'] as const) {
        const unit = tier === 'day' ? `(bucket / ${DAY}) * ${DAY}` : `CAST(strftime('%s', bucket, 'unixepoch', 'start of month') AS INTEGER)`
        const sel = ['project', `${unit} AS u`, ...x.keys, ...x.extra.map((c) => `max(${c})`), ...x.sums.map((c) => `sum(${c})`), ...(x.stats ? ['max(ms_max)', 'hist_sum(hist)'] : [])]
        stmt(this.#db, `INSERT INTO ${f}_${tier} (${cols.join(', ')}) SELECT ${sel.join(', ')} FROM ${f}_hour WHERE project = ? AND ${s.sql} AND ${last ? `${key} <= (${marks(keys.length)})` : 'bucket < ?'}
          GROUP BY project, u, ${x.keys.join(', ')} ON CONFLICT DO UPDATE SET ${set.join(', ')}`).run(project, ...s.args, ...(last ?? [to]))
      }
      at = last ?? [to] // sorts after every row before `to`
      this.#setMeta('tiers_cursor', JSON.stringify({ to, at: [i, project, ...at] } satisfies RollCursor))
      return last ? n : 0
    })
  }

  /** The first hour of any hourly rollup, or null. */
  #oldestHour(): number | null {
    let min: number | null = null
    for (const f of FAMILIES) {
      for (const p of this.projectsOf(`${f}_hour`)) {
        const b = (stmt(this.#db, `SELECT min(bucket) b FROM ${f}_hour WHERE project = ?`).get(p) as { b: number | null }).b
        if (b !== null && (min === null || b < min)) min = b
      }
    }
    return min === null ? null : Math.floor(min / HOUR) * HOUR
  }
}
