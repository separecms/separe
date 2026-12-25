// WS-N (TES-251): analytics in a SQLite file of their own (<dataDir>/analytics.db, WAL), so recording traffic never contends
// with content writes: the connection, the writes and the maintenance. The reads are ReportStore's (../store.ts).
//
// The tables come from the steps in ../migrations/ (TES-555); ../tables.ts says how rows add up. A file of an older release
// is brought up to date when it is opened.
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { accAdd, accEncode, histAcc, type HistAcc } from '../hist.ts'
import { migrateSideDb, sideDir } from '../../store/side-migrations.ts'
import type { Batch, RawRow } from '../batch.ts'
import type { ContentDay } from '../engine.ts'
import type { AlertEventRow, AlertStateRow } from '../reads.ts'
import { ReportStore } from '../store.ts'
import { REQUEST_COLUMNS, columnsOf, requestValuesOf, rowsOf, tierRows, upsertSql, type RowSet } from '../tables.ts'
import { Retention, type CompactOptions } from './retention.ts' // TES-994
import { countWritten } from './request-log.ts'
import { drain } from './steps.ts'

const marks = (n: number) => Array(n).fill('?').join(',')

export class AnalyticsStore extends ReportStore {
  readonly db: DatabaseSync
  readonly #stmt: (sql: string) => StatementSync
  /** Retention, roll-up and erase as stepwise work. The engine runs it with pauses; the methods below run it at once. */
  readonly retention: Retention

  /** `readOnly`: a second connection for reports, on a file another store has opened (and brought up to date) before. */
  constructor(file: string, o: { readOnly?: boolean } = {}) {
    if (file !== ':memory:' && !o.readOnly) mkdirSync(dirname(file), { recursive: true })
    const db = new DatabaseSync(file, { readOnly: o.readOnly ?? false })
    db.exec(`PRAGMA busy_timeout = 2000; ${o.readOnly ? '' : 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; '}PRAGMA temp_store = MEMORY;`) // the timeout first: another process may hold the file while it sets it up
    if (!o.readOnly) migrateSideDb(db, sideDir('analytics'), 'analytics.db')
    // TES-508: the dense accumulator (hist.ts) gives the same strings as decode() and encode(), several times faster.
    db.function('hist_merge', { deterministic: true }, (a: unknown, b: unknown) => accEncode(accAdd(accAdd(histAcc(), a), b)))
    db.aggregate('hist_sum', { start: () => histAcc(), step: (acc: HistAcc, v: unknown) => accAdd(acc, v), result: (acc: HistAcc) => accEncode(acc) } as any)
    // Statements that are asked for again and again stay prepared.
    const stmts = new Map<string, StatementSync>()
    const prepare = (sql: string): StatementSync => {
      let s = stmts.get(sql)
      if (!s) { if (stmts.size >= 500) stmts.clear(); stmts.set(sql, (s = db.prepare(sql))) }
      return s
    }
    const retention = new Retention(db)
    super({ prepare, histSum: 'hist_sum(hist)', list: (c) => `group_concat(DISTINCT ${c})`, tiers: () => ({ from: retention.tiersFrom(), until: retention.tiersUntil() }) })
    this.db = db
    this.#stmt = prepare
    this.retention = retention
  }

  close() { try { this.db.close() } catch { /* already closed */ } }

  #tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const out = fn(); this.db.exec('COMMIT'); return out } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  // ---------------------------------------------------------------------------------------------- notes
  mark(k: string): string | null { return (this.#stmt('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v ?? null }
  setMark(k: string, v: string) { this.#stmt('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT DO UPDATE SET v = excluded.v').run(k, v) }
  dropMeta(k: string) { this.#stmt('DELETE FROM meta WHERE k = ?').run(k) }
  /** The meta keys that start with `prefix`. */
  metaKeys(prefix: string): string[] { return (this.#stmt('SELECT k FROM meta WHERE substr(k, 1, ?) = ?').all(prefix.length, prefix) as { k: string }[]).map((x) => x.k) }

  /** A per-instance secret (keyed IP hashes). */
  secret(): string {
    this.#stmt('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run('secret', randomBytes(24).toString('base64url'))
    return this.mark('secret')!
  }

  // ---------------------------------------------------------------------------------------------- writes
  /** Store one flush in one transaction. IMMEDIATE: the watermark is the one the commit is made against (TES-508). */
  write(b: Batch) { const rows = rowsOf(b); this.#tx(() => { this.#insertRequests(b.raw); this.#add(rows) }) }
  /** Add rows to the rollups in the transaction of the caller (../copy.ts). */
  addRows(rows: RowSet) { this.#add(rows) }

  #insertRequests(raw: RawRow[]) {
    if (!raw.length) return
    const last = (this.#stmt('SELECT coalesce(max(id), 0) m FROM requests').get() as { m: number }).m
    const columns = Object.keys(REQUEST_COLUMNS)
    const ins = this.#stmt(`INSERT INTO requests (${columns.join(', ')}) VALUES (${marks(columns.length)})`)
    for (const r of raw) r.id = Number(ins.run(...requestValuesOf(r)).lastInsertRowid)
    countWritten(this.db, last) // TES-994: the size of the log
  }
  #add(rows: RowSet) {
    // TES-508: rows of hours that are in the day and month rows already add themselves there too.
    for (const set of [rows, tierRows(rows, this.tiersUntil(), this.retention.cursor())]) {
      for (const [table, own] of set.tables) {
        const up = this.#stmt(upsertSql(table, `VALUES (${marks(columnsOf(table).length)})`, (a, b) => `hist_merge(${a}, ${b})`))
        for (const row of own.values()) up.run(...row)
      }
    }
  }

  /** The content snapshot of one day (one row per dataset). */
  setContentDay(project: string, day: string, rows: ContentDay[], now = Date.now()) {
    this.#tx(() => {
      this.#stmt('DELETE FROM content_daily WHERE project = ? AND day = ?').run(project, day)
      const ins = this.#stmt('INSERT INTO content_daily (project, day, dataset, documents, assets, asset_bytes, ts) VALUES (?,?,?,?,?,?,?)')
      for (const x of rows) ins.run(project, day, x.dataset, x.documents, x.assets, x.assetBytes, now)
    })
  }

  // ---------------------------------------------------------------------------------------------- alerts (WS-A)
  claimAlert(from: Pick<AlertStateRow, 'state' | 'since'> | null, r: AlertStateRow, e: Omit<AlertEventRow, 'id'> | null): number | null {
    return this.#tx(() => {
      const { changes } = from
        ? this.#stmt('UPDATE alert_state SET state = ?, since = ?, value = ?, checked = ?, notified = ? WHERE project = ? AND rule = ? AND state = ? AND since = ?').run(r.state, r.since, r.value, r.checked, r.notified, r.project, r.rule, from.state, from.since)
        : this.#stmt('INSERT INTO alert_state (project, rule, state, since, value, checked, notified) VALUES (?,?,?,?,?,?,?) ON CONFLICT (project, rule) DO NOTHING').run(r.project, r.rule, r.state, r.since, r.value, r.checked, r.notified)
      if (!Number(changes)) return null
      if (!e) return 0
      return Number(this.#stmt('INSERT INTO alert_events (ts, project, rule, label, metric, kind, value, threshold, window, notified) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(e.ts, e.project, e.rule, e.label, e.metric, e.kind, e.value, e.threshold, e.window, e.notified).lastInsertRowid)
    })
  }
  /** Drop the state of rules that no longer exist. */
  pruneAlertStates(project: string, keep: string[]) { this.#stmt(`DELETE FROM alert_state WHERE project = ? AND rule NOT IN (${marks(keep.length)})`).run(project, ...keep) }
  setAlertNotified(id: number, notified: string, was?: string): boolean {
    return Number((was === undefined ? this.#stmt('UPDATE alert_events SET notified = ? WHERE id = ?').run(notified, id) : this.#stmt('UPDATE alert_events SET notified = ? WHERE id = ? AND notified = ?').run(notified, id, was)).changes) > 0
  }

  // ---------------------------------------------------------------------------------------------- maintenance (TES-994)
  compact(opts: CompactOptions) { drain(this.retention.compact(opts)) }
  /** Hours before this (epoch seconds, a whole hour) are in the day and month rows; null until the first roll-up. */
  tiersUntil(): number | null { return this.retention.tiersUntil() }
  /** Roll up at most `maxHours`; true when the watermark has reached the current hour. */
  rollUp(now = Date.now(), maxHours = 48): boolean { return drain(this.retention.rollUp(now, maxHours)) }
  /** Every row of one project, e.g. when a project is deleted. */
  purge(project: string) { drain(this.retention.erase(project)) }
}
