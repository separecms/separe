// TES-995: what the server does to the analytics on Postgres between the flushes: the retention and the size limit of the
// request log, the day and month rows, and the erase of a project. Whole days of the log go with their partition, which
// costs nothing however large they are; rows are deleted only where a day is shared by what stays and what goes.
//
// The work is a chain of short transactions. Each takes the lock of the upkeep for itself: with several servers one of
// them does it, and any of them can go on where another stopped.
import { MEDIA_CAPS, dayOf } from '../media-store.ts'
import { OTHER } from '../filters.ts'
import type { RetentionPolicy } from '../engine.ts'
import type { LogSize } from '../run-read.ts'
import { TRIM_TO, levelFor } from '../log-limit.ts'
import { MEDIA_SUMS, PROJECT_TABLES, TABLES, columnsOf, keysOf, upsertSql } from '../tables.ts'
import { BUCKET_INDEXED, DAY, FAMILIES, HOUR, everyProject, familyDef, monthCeil, type TierFamily } from '../tiers.ts'
import { quoteIdent } from '../../store/sql.ts'
import { LOCKS, isContention, lockKey, sqlState, type AnalyticsDb, type Tx } from './db.ts'
import { makePartitions, partitionOf, partitions } from './schema.ts'
import { ERASE, hashedKey } from './writer.ts'

/** Partitions made before their day comes. */
const AHEAD_DAYS = 3
/** Rows deleted in one transaction. */
const BATCH = 5000
/** How long a transaction waits for the lock of the log, which every request for it queues behind meanwhile. */
const DROP_LOCK_MS = 2000
/** The hours of the first roll-up in one transaction (flushes wait for it); then as many as take about ROLL_MS. */
const ROLL_HOURS = 48, ROLL_MAX_HOURS = 31 * 24, ROLL_MS = 1000
const STATEMENT_MS = 10 * 60_000

/** Another server does the upkeep, or this one stops: the run ends, the next one goes on. */
class Stopped extends Error {}

export const logSizes = async (c: Tx): Promise<LogSize[]> =>
  (await c.query('SELECT d.project, sum(d.rows) AS rows, sum(d.bytes) AS bytes, max(l.cut) AS cut FROM request_days d LEFT JOIN request_log l ON l.project = d.project GROUP BY d.project')).rows as LogSize[]

const metaOf = async (c: Tx, k: string): Promise<string | null> => (await c.query('SELECT v FROM meta WHERE k = $1', [k])).rows[0]?.v ?? null
const setMeta = (c: Tx, k: string, v: string) => c.query('INSERT INTO meta (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [k, v])

interface Cell { day: number; project: string; rows: number; bytes: number }

export class Upkeep {
  #db: AnalyticsDb
  /** The server stops, or maintenance holds the database. */
  #halted: () => boolean

  constructor(db: AnalyticsDb, halted: () => boolean) { this.#db = db; this.#halted = halted }

  /**
   * One transaction with the lock of the upkeep. `wait`: for the server that has it (an erase); otherwise the run stops.
   * What another transaction was in the way of is tried again.
   */
  async #step<T>(fn: (c: Tx) => Promise<T>, o: { wait?: boolean; lockMs?: number } = {}): Promise<T> {
    for (let tries = 1; ; tries++) {
      if (this.#halted()) throw new Stopped()
      try {
        return await this.#db.tx(async (c) => {
          if (o.wait) await c.query(`SELECT pg_advisory_xact_lock(${lockKey(LOCKS.upkeep)})`)
          else if (!(await c.query(`SELECT pg_try_advisory_xact_lock(${lockKey(LOCKS.upkeep)}) AS mine`)).rows[0].mine) throw new Stopped()
          return fn(c)
        }, { statementMs: STATEMENT_MS, lockMs: o.lockMs ?? 30_000 })
      } catch (e) {
        if (!isContention(e) || tries >= 5) throw e
        await new Promise((r) => setTimeout(r, 200 * tries))
      }
    }
  }
  /** Repeat a delete of at most BATCH rows until nothing is left. */
  async #all(work: (c: Tx) => Promise<number>, o: { wait?: boolean } = {}): Promise<void> { while (await this.#step(work, o) >= BATCH) { /* the next ones */ } }

  /** Partitions for today and the days to come. */
  async partitions(now: number): Promise<void> {
    const today = Math.floor(now / 1000 / DAY) * DAY
    await makePartitions(this.#db, Array.from({ length: AHEAD_DAYS + 1 }, (_, i) => today + i * DAY))
  }

  /** Bring the data to the policy. False: another server does it, or this one stopped first. */
  async retain(p: RetentionPolicy): Promise<boolean> {
    try {
      await this.partitions(p.now)
      const days = new Map<string, number | null>()
      const daysOf = (project: string) => { let d = days.get(project); if (d === undefined) days.set(project, (d = p.requestDays(project))); return d }
      await this.#trimLog(p, daysOf)
      for (const project of await this.#gone(daysOf)) await this.erase(project, { wait: false })
      await this.#trimCounters(p)
      await this.#trimMedia(p.now)
      await this.rollUp(p.now)
      return true
    } catch (e) { if (e instanceof Stopped) return false; throw e }
  }

  // ---------------------------------------------------------------------------------------------- the request log
  #cells = async (c: Tx): Promise<Cell[]> => (await c.query('SELECT day, project, rows, bytes FROM request_days ORDER BY day, project')).rows as Cell[]

  async #trimLog(p: RetentionPolicy, daysOf: (project: string) => number | null): Promise<void> {
    const cutOf = (project: string) => p.now - (daysOf(project) ?? 0) * DAY * 1000
    // Whole days first: a partition nobody keeps a row of.
    const cells = await this.#step(this.#cells)
    const kept = new Set(cells.filter((x) => cutOf(x.project) < (x.day + DAY) * 1000).map((x) => x.day))
    const today = Math.floor(p.now / 1000 / DAY) * DAY
    for (const day of await this.#step(partitions)) if (day < today && !kept.has(day)) await this.#dropDay(day, (x) => cutOf(x.project) >= (day + DAY) * 1000)
    for (const x of cells) if (kept.has(x.day)) { const cut = cutOf(x.project); if (cut > x.day * 1000) await this.#deleteLog(x.day, x.project, { before: cut }) }
    await this.#trimToSize(p.log.maxBytes, today)
  }

  /** Above the limit the oldest rows of the largest projects go: whole days while they fit, then rows. */
  async #trimToSize(limit: number, today: number): Promise<void> {
    const cells = await this.#step(this.#cells)
    const sizes = new Map<string, number>()
    for (const x of cells) sizes.set(x.project, (sizes.get(x.project) ?? 0) + x.bytes)
    if ([...sizes.values()].reduce((a, b) => a + b, 0) <= limit) return
    const level = levelFor([...sizes.values()], limit * TRIM_TO)
    const whole = new Set<Cell>(), part: { cell: Cell; rows: number }[] = []
    for (const [project, bytes] of sizes) {
      let over = bytes - level
      for (const x of cells) {
        if (over <= 0) break
        if (x.project !== project) continue
        if (x.bytes <= over) whole.add(x); else part.push({ cell: x, rows: Math.ceil(over / (x.bytes / Math.max(1, x.rows))) })
        over -= x.bytes
      }
    }
    for (const day of new Set([...whole].map((x) => x.day))) {
      const mine = [...whole].filter((x) => x.day === day)
      if (day < today && cells.every((x) => x.day !== day || whole.has(x))) await this.#dropDay(day, (x) => mine.some((y) => y.project === x.project), true)
      else for (const x of mine) await this.#deleteLog(day, x.project, { bySize: true })
    }
    for (const { cell, rows } of part) await this.#deleteLog(cell.day, cell.project, { rows, bySize: true })
  }

  /** Drop the partition of a day, unless a row came meanwhile that `goes` does not cover. */
  async #dropDay(day: number, goes: (x: Cell) => boolean, bySize = false): Promise<void> {
    const table = quoteIdent(partitionOf(day))
    try {
      await this.#step(async (c) => {
        // Nobody writes a late row of the day between the check and the drop.
        await c.query(`LOCK TABLE ${table} IN SHARE ROW EXCLUSIVE MODE`)
        const cells = (await this.#cells(c)).filter((x) => x.day === day)
        if (!cells.every(goes)) return
        if (bySize) await c.query(`INSERT INTO request_log (project, cut) SELECT project, max(ts) FROM ${table} GROUP BY project ON CONFLICT (project) DO UPDATE SET cut = greatest(request_log.cut, excluded.cut)`)
        await c.query(`DROP TABLE ${table}`)
        await c.query('DELETE FROM request_days WHERE day = $1', [day])
      }, { lockMs: DROP_LOCK_MS })
    } catch (e) {
      // A long report reads the log: the next run drops the day. 42P01: another server did.
      if (!isContention(e) && sqlState(e) !== '42P01') throw e
    }
  }

  /** Delete the oldest rows of a project on a day: those before a time, a number of them, or all. */
  async #deleteLog(day: number, project: string, o: { before?: number; rows?: number; bySize?: boolean; wait?: boolean } = {}): Promise<void> {
    const table = quoteIdent(partitionOf(day))
    try {
      for (let left = o.rows ?? Infinity; left > 0;) {
        const n = Math.min(BATCH, left)
        const done = await this.#step(async (c) => {
          const r = (await c.query(`WITH gone AS (DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE project = $1 ${o.before === undefined ? '' : 'AND ts < $3 '}ORDER BY ts LIMIT $2)) RETURNING ts)
            SELECT count(*) AS n, max(ts) AS last FROM gone`, [project, n, ...(o.before === undefined ? [] : [Math.ceil(o.before)])])).rows[0] as { n: number; last: number | null }
          if (r.n) {
            await c.query('UPDATE request_days SET rows = greatest(0, rows - $3::bigint), bytes = CASE WHEN rows <= $3::bigint THEN 0 ELSE bytes - bytes * $3::bigint / rows END WHERE day = $1 AND project = $2', [day, project, r.n])
            if (o.bySize) await c.query('INSERT INTO request_log (project, cut) VALUES ($1, $2) ON CONFLICT (project) DO UPDATE SET cut = greatest(request_log.cut, excluded.cut)', [project, r.last])
          }
          await c.query('DELETE FROM request_days WHERE day = $1 AND project = $2 AND rows <= 0', [day, project])
          return r.n
        }, { wait: o.wait })
        if (done < n) return
        left -= done
      }
    } catch (e) { if (sqlState(e) !== '42P01') throw e } // the day is gone
  }

  // ---------------------------------------------------------------------------------------------- the counters
  /** SQL: the rows of a table in a condition, found by its key project after project. */
  async #deleteRows(table: string, cond: string, args: unknown[], o: { wait?: boolean } = {}): Promise<void> {
    await this.#all(async (c) => (await c.query(`DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE ${cond} LIMIT ${BATCH}))`, args)).rowCount, o)
  }
  async #deleteBefore(tables: string[], cut: number): Promise<void> {
    for (const t of tables) await this.#deleteRows(t, `${BUCKET_INDEXED.has(t) ? '' : `${everyProject(t)} AND `}bucket < $1`, [cut])
  }

  async #trimCounters(p: RetentionPolicy): Promise<void> {
    const at = Math.floor(p.now / 1000), hourCut = at - p.hourDays * DAY
    await this.#deleteBefore(['rollup_minute'], at - p.minuteDays * DAY)
    await this.#deleteBefore(['route_minute', 'query_minute', 'dim_minute'], at - p.minuteStatsHours * HOUR)
    // Day and month rows of a period that loses hours are not read from here on; they go first.
    const first = Math.ceil(hourCut / HOUR) * HOUR
    const swept = await this.#step(async (c) => {
      if (first > Number(await metaOf(c, 'tiers_from') ?? 0)) await setMeta(c, 'tiers_from', String(first))
      return await metaOf(c, 'swept') === String(first)
    })
    await this.#deleteBefore(FAMILIES.map((f) => `${f}_day`), Math.ceil(first / DAY) * DAY)
    await this.#deleteBefore(FAMILIES.map((f) => `${f}_month`), monthCeil(first))
    await this.#deleteBefore([...FAMILIES.map((f) => `${f}_hour`), 'query_caller_hour', 'query_error_hour'], hourCut)
    const mediaCut = dayOf(hourCut * 1000), old = p.now - p.hourDays * DAY * 1000
    await this.#deleteBefore(['file_day', 'file_origin_day'], mediaCut)
    await this.#deleteRows('alert_events', `${everyProject('alert_events')} AND ts < $1`, [old])
    if (swept) return
    // Tables without an index on the age are read whole: once an hour.
    for (const [t, x] of Object.entries(TABLES)) if (x.age) await this.#deleteRows(t, `${x.age} < $1`, [x.ageSeconds ? mediaCut : old])
    await this.#step(async (c) => {
      await c.query('DELETE FROM flushes WHERE at < $1', [p.now - 7 * DAY * 1000]) // servers that ended long ago
      await setMeta(c, 'swept', String(first))
    })
  }

  /** The caps of the days that are over, once a day (../sqlite/media.ts says what stays). */
  async #trimMedia(now: number): Promise<void> {
    const today = dayOf(now)
    const days = await this.#step(async (c) => {
      const from = Number(await metaOf(c, 'media_trimmed') ?? 0)
      // One day back: a flush at midnight can still have written to the day before.
      return from >= today ? null : (await c.query(`SELECT DISTINCT project, bucket FROM file_day WHERE ${everyProject('file_day')} AND bucket >= $1 AND bucket < $2`, [from - DAY, today])).rows as { project: string; bucket: number }[]
    })
    if (!days) return
    for (const x of days) await this.trimMediaDay(x.project, x.bucket)
    await this.#step((c) => setMeta(c, 'media_trimmed', String(today)))
  }
  async trimMediaDay(project: string, day: number, caps: { files: number; missing: number; pairs: number } = MEDIA_CAPS): Promise<void> {
    /** Sum the rows that `rest` names into one with `(other)` in a column, and delete them. $1 project, $2 day, $3 "(other)", $4 the cap. */
    const fold = async (c: Tx, table: 'file_day' | 'file_origin_day', column: 'file' | 'origin', rest: string, on: string, args: unknown[]) => {
      const keys = keysOf(table)
      await c.query(`WITH rest AS (${rest}), g AS (DELETE FROM ${table} t USING rest WHERE t.project = $1 AND t.bucket = $2 AND t.dataset = rest.dataset AND t.file = rest.file AND ${on} RETURNING t.*)
        ${upsertSql(table, `SELECT ${keys.map((k) => (k === column ? '$3::text' : k)).join(', ')}, ${MEDIA_SUMS.map((x) => `sum(${x})`).join(', ')} FROM g GROUP BY ${keys.filter((k) => k !== column).join(', ')}`, () => '')}`, args)
    }
    await this.#step(async (c) => {
      for (const [missing, cap] of [[0, caps.files], [1, caps.missing]]) {
        // The Studio's own previews do not make a file busy. The websites first: the rows of file_day say which files go.
        const rest = `SELECT dataset, file FROM file_day WHERE project = $1 AND bucket = $2 AND file <> $3 AND missing = $5 GROUP BY dataset, file
          ORDER BY sum(CASE WHEN source = 'studio' THEN 0 ELSE n END) DESC, sum(bytes) DESC, dataset, file OFFSET $4`
        for (const t of ['file_origin_day', 'file_day'] as const) await fold(c, t, 'file', rest, 't.missing = $5', [project, day, OTHER, cap, missing])
      }
      const pairs = 'SELECT dataset, file, missing, origin FROM file_origin_day WHERE project = $1 AND bucket = $2 AND origin <> $3 ORDER BY n DESC, bytes DESC, dataset, file, origin OFFSET $4'
      await fold(c, 'file_origin_day', 'origin', pairs, 't.missing = rest.missing AND t.origin = rest.origin', [project, day, OTHER, caps.pairs])
    })
  }

  // ---------------------------------------------------------------------------------------------- deleted projects
  /** The projects with data that do not exist. */
  async #gone(daysOf: (project: string) => number | null): Promise<string[]> {
    const names = new Set<string>()
    for (const t of PROJECT_TABLES) {
      const from = t === 'requests' ? 'request_days' : t
      // One seek per project instead of a scan.
      const { rows } = await this.#step((c) => c.query(from === 'request_days' ? 'SELECT DISTINCT project AS v FROM request_days'
        : `WITH RECURSIVE p(v) AS (SELECT min(project) FROM ${from} UNION ALL SELECT (SELECT min(project) FROM ${from} WHERE project > p.v) FROM p WHERE p.v IS NOT NULL) SELECT v FROM p WHERE v IS NOT NULL`))
      for (const r of rows) names.add(r.v as string)
    }
    return [...names].filter((x) => daysOf(x) === null)
  }

  /** Remove every row of a project. False when the server stopped first. */
  async erase(project: string, o: { wait: boolean } = { wait: true }): Promise<boolean> {
    try {
      // The request log and who did what first: the rows with personal data.
      for (const x of (await this.#step(this.#cells, o)).filter((y) => y.project === project)) await this.#deleteLog(x.day, project, { wait: o.wait })
      for (const t of ['alert_events', ...Object.keys(TABLES)]) await this.#deleteRows(t, 'project = $1', [project], o)
      await this.#step(async (c) => { await c.query('DELETE FROM request_log WHERE project = $1', [project]); await c.query('DELETE FROM meta WHERE k = $1', [ERASE + project]) }, o)
      return true
    } catch (e) { if (e instanceof Stopped && o.wait) return false; throw e }
  }
  /** From here on no server stores rows of the project, until the erase is done: flushes on their way are waited for. */
  async markErase(project: string): Promise<void> {
    await this.#db.tx(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(${lockKey(LOCKS.tiers)})`)
      await setMeta(c, ERASE + project, String(Date.now()))
    }, { lockMs: 60_000, statementMs: 60_000 })
  }

  // ---------------------------------------------------------------------------------------------- day and month rows
  /** Add the hours that have ended to the day and month rows. */
  async rollUp(now: number): Promise<void> {
    const target = Math.floor(now / 1000 / HOUR) * HOUR
    let hours = ROLL_HOURS
    for (;;) {
      const at = Date.now()
      const done = await this.#step(async (c) => {
        const known = await metaOf(c, 'tiers_until')
        if (known !== null && Number(known) >= target) return true
        // Flushes read the watermark: they are stored before it moves, or after.
        await c.query(`SELECT pg_advisory_xact_lock(${lockKey(LOCKS.tiers)})`)
        const from = known !== null ? Number(known) : await this.#oldestHour(c) ?? target
        const to = Math.min(target, from + hours * HOUR)
        if (to > from) for (const f of FAMILIES) for (const tier of ['day', 'month'] as const) await this.#roll(c, f, tier, from, to)
        await setMeta(c, 'tiers_until', String(to))
        return to >= target
      })
      if (done) return
      const ms = Date.now() - at
      hours = Math.max(1, Math.min(ROLL_MAX_HOURS, Math.round(hours * Math.min(4, Math.max(0.25, ROLL_MS / Math.max(1, ms))))))
    }
  }
  async #oldestHour(c: Tx): Promise<number | null> {
    const { rows } = await c.query(FAMILIES.map((f) => `SELECT min(bucket) AS b FROM ${f}_hour`).join(' UNION ALL '))
    const found = rows.map((r) => r.b as number | null).filter((b) => b !== null)
    return found.length ? Math.floor(Math.min(...found) / HOUR) * HOUR : null
  }
  async #roll(c: Tx, f: TierFamily, tier: 'day' | 'month', from: number, to: number): Promise<void> {
    const x = familyDef(f), table = `${f}_hour`, hashed = hashedKey(table), target = `${f}_${tier}`
    const start = tier === 'day' ? `(bucket / ${DAY}) * ${DAY}` : `extract(epoch FROM date_trunc('month', to_timestamp(bucket) AT TIME ZONE 'UTC'))::bigint`
    // By the hash, the dimensions are the same in every row of a group.
    const of = (col: string) => (col === 'project' ? 'project' : col === 'bucket' ? `${start} AS start` : x.keys.includes(col) ? (hashed ? `max(${col})` : col) : x.extra.includes(col) ? `max(${col})` : col === 'ms_max' ? 'max(ms_max)' : `sum(${col})`)
    await c.query(upsertSql(target, `SELECT ${[...columnsOf(target).map(of), ...(hashed ? [hashed] : [])].join(', ')} FROM ${table} WHERE ${BUCKET_INDEXED.has(table) ? '' : `${everyProject(table)} AND `}bucket >= $1 AND bucket < $2
      GROUP BY project, start, ${hashed ?? x.keys.join(', ')}`, (a, b) => `${a} + ${b}`, hashed), [from, to])
  }
}
