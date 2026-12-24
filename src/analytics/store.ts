// WS-N (TES-251): analytics storage in its own SQLite file (<dataDir>/analytics.db, WAL), so recording traffic never
// contends with content writes. Tables:
//   requests        raw request log (sampled, per-project retention, default 7 days)
//   rollup_minute   per minute × dataset × route group × principal kind: counts, status classes, latency histogram, bytes, cache, firewall (30 days)
//   rollup_hour     the same per hour (13 months)
//   route_hour      per hour × method × route template
//   query_hour      per hour × dataset × query fingerprint; `queries` holds the text, a sample and first/last seen; `query_callers` who runs it
//   mcp_hour        MCP tool calls per hour × tool × credential × outcome
//   firewall_hour   firewall decisions per hour × source (cms | website) × action × rule
//   <family>_day, <family>_month   TES-508: the hourly rollups summed per UTC day and month (rollup, route, query, dim,
//                   mcp, firewall; see TIER_FAMILIES)
//   route_minute, query_minute   WS-A (TES-255): route and query statistics per minute for short ranges (48 hours)
//   alert_state, alert_events    WS-A (TES-253): alert rule state per project and the fired / resolved history
//   file_day, file_origin_day, file_seen   TES-983: requests of the media library's files per day (./media-store.ts)
// Buckets are epoch seconds.
//
// Upgrade steps (older files are brought up to date when opened; each step is idempotent, so the order of steps added
// by parallel work does not matter):
//   TES-357 (0.31, K1): requests gains rid (request id), path (actual path, redacted), qs (query string, redacted),
//     referer (origin only), req_bytes, err_message, err_hint, err_details, err_stack (5xx), error_id (5xx), timing
//     (phases as JSON); index requests_rid. TES-517 (0.70): debug capture is gone, its table is dropped on open. Writes come in batches from the collector (about once per second) or the demo generator.
//   TES-361/362/363 (0.32, M1): requests gains tag, client, origin, source and types (comma-joined document types),
//     with indexes per project for the new filters; tables dim_hour (13 months) and dim_minute (48 hours): the
//     filterable rollup per hour or minute × dataset × route group × caller kind × source × origin × client × tag ×
//     method × route × status × cache × firewall action × MCP tool × caller × types (origin, client, tag, caller and
//     types are capped at 200 values per project and hour; the rest is "(other)"); dim_labels (caller labels);
//     content_daily (a daily snapshot of documents, assets and asset bytes per dataset, for usage).
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { accAdd, accEncode, decode, encode, histAcc, quantiles, type Hist, type HistAcc } from './hist.ts'
import { dimSql, type ColumnMap } from './filters.ts' // TES-362
import { migrateSideDb, sideDir } from '../store/side-migrations.ts'
import { writeMedia } from './media-store.ts' // TES-983
import { PROJECT_TABLES, Retention, type CompactOptions } from './sqlite/retention.ts' // TES-994
import { countWritten } from './sqlite/request-log.ts'
import { addTo, emptyRollup, newBatch, type Batch, type CallerHourAgg, type CubeAgg, type McpAgg, type QueryAgg, type QueryErrorAgg, type RawRow, type Rollup, type RouteAgg } from './batch.ts'
import type { AlertEventRow, AlertStateRow, Filter, Metrics, Range, RequestQuery, Totals } from './reads.ts'
import { drain } from './sqlite/steps.ts'
import { BUCKET_INDEXED, CUBE_DIMS, DAY, FAMILY_OF, SEP, everyProject, familyColumns, rolledUp, sqlCompare, tierSpans, unitMap, type CubeDim, type Span, type Tier, type TierFamily } from './tiers.ts' // TES-508

export { CUBE_DIMS, SEP, type CubeDim }
export { addTo, emptyRollup, newBatch, type Batch, type CallerHourAgg, type CubeAgg, type QueryErrorAgg, type RawRow, type Rollup }

// ------------------------------------------------------------------------------------------------ read-side shapes
export type { AlertEventRow, AlertStateRow, Filter, Metrics, Range, RequestQuery, Totals }
/** WS-A: route and query statistics tables (hourly, or per minute for short ranges). */
type StatsTable = 'hour' | 'minute'
export class AnalyticsStore {
  db: DatabaseSync
  #stmts = new Map<string, StatementSync>()

  /** `readOnly`: a second connection for reports, on a file another store has opened (and brought up to date) before. */
  constructor(file: string, o: { readOnly?: boolean } = {}) {
    if (file !== ':memory:' && !o.readOnly) mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file, { readOnly: o.readOnly ?? false })
    this.db.exec(`PRAGMA busy_timeout = 2000; ${o.readOnly ? '' : 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; '}PRAGMA temp_store = MEMORY;`) // the timeout first: another process may hold the file while it sets it up
    // TES-555: the tables come from the versioned steps in src/analytics/migrations/.
    if (!o.readOnly) migrateSideDb(this.db, sideDir('analytics'), 'analytics.db')
    // TES-508: the dense accumulator (hist.ts) gives the same strings as decode() and encode(), several times faster.
    this.db.function('hist_merge', { deterministic: true }, (a: unknown, b: unknown) => accEncode(accAdd(accAdd(histAcc(), a), b)))
    this.db.aggregate('hist_sum', { start: () => histAcc(), step: (acc: HistAcc, v: unknown) => accAdd(acc, v), result: (acc: HistAcc) => accEncode(acc) } as any)
    this.retention = new Retention(this.db)
  }

  close() { try { this.db.close() } catch { /* already closed */ } }

  #s(sql: string): StatementSync {
    let s = this.#stmts.get(sql)
    if (!s) this.#stmts.set(sql, (s = this.db.prepare(sql)))
    return s
  }

  getMeta(k: string): string | null { return (this.#s('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v ?? null }
  setMeta(k: string, v: string) { this.#s('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT DO UPDATE SET v = excluded.v').run(k, v) }

  dropMeta(k: string) { this.#s('DELETE FROM meta WHERE k = ?').run(k) }
  /** The meta keys that start with `prefix`. */
  metaKeys(prefix: string): string[] { return (this.#s('SELECT k FROM meta WHERE substr(k, 1, ?) = ?').all(prefix.length, prefix) as { k: string }[]).map((x) => x.k) }

  /** A per-instance secret (keyed IP hashes). */
  secret(): string {
    const row = this.#s('SELECT v FROM meta WHERE k = ?').get('secret') as { v: string } | undefined
    if (row) return row.v
    const v = randomBytes(24).toString('base64url')
    this.#s('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run('secret', v)
    return (this.#s('SELECT v FROM meta WHERE k = ?').get('secret') as { v: string }).v
  }

  // ---------------------------------------------------------------------------------------------- writes
  write(b: Batch) {
    // IMMEDIATE: the watermark read below is the one the commit is made against (TES-508).
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // TES-508: rows of hours that are in the day and month rows already add themselves there too.
      const until = this.retention.tiersUntil(), cursor = this.retention.cursor()
      const tiers = <T extends object>(map: Map<string, T> | undefined, family: TierFamily): [string, Map<string, T>][] => {
        if (until === null || !map?.size) return []
        const take = (key: string[]) => rolledUp(family, key, until, cursor)
        return [[`${family}_day`, unitMap(map, take, 'day')], [`${family}_month`, unitMap(map, take, 'month')]]
      }
      if (b.raw.length) {
        const last = (this.#s('SELECT coalesce(max(id), 0) m FROM requests').get() as { m: number }).m
        const ins = this.#s(`INSERT INTO requests (ts, project, dataset, method, route, grp, status, ms, bytes, cache, principal, actor, actor_label, tool, fw_action, fw_rule, ip, ua, fp, params, error,
          rid, path, qs, referer, req_bytes, err_message, err_hint, err_details, err_stack, error_id, timing, tag, client, origin, source, types)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        for (const r of b.raw) {
          const res = ins.run(r.ts, r.project, r.dataset, r.method, r.route, r.grp, r.status, Math.round(r.ms * 100) / 100, r.bytes, r.cache, r.principal, r.actor, r.actorLabel, r.tool, r.fwAction, r.fwRule, r.ip, r.ua, r.fp, r.params, r.error,
            r.rid ?? null, r.path ?? null, r.qs ?? null, r.referer ?? null, r.reqBytes ?? null, r.errMessage ?? null, r.errHint ?? null, r.errDetails ?? null, r.errStack ?? null, r.errorId ?? null, r.timing ?? null,
            r.tag ?? null, r.client ?? null, r.origin ?? null, r.source ?? null, r.types || null)
          r.id = Number(res.lastInsertRowid)
        }
        countWritten(this.db, last) // TES-994: the size of the log
      }
      for (const [table, map] of [['rollup_minute', b.minute], ['rollup_hour', b.hour], ...tiers(b.hour, 'rollup')] as [string, Map<string, Rollup>][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, dataset, grp, principal, n, s2, s3, s4, s5, ms_sum, ms_max, bytes, hit, miss, nm, fw_block, fw_limit, fw_log, hist)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET n = n + excluded.n, s2 = s2 + excluded.s2, s3 = s3 + excluded.s3, s4 = s4 + excluded.s4, s5 = s5 + excluded.s5,
          ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes, hit = hit + excluded.hit, miss = miss + excluded.miss, nm = nm + excluded.nm,
          fw_block = fw_block + excluded.fw_block, fw_limit = fw_limit + excluded.fw_limit, fw_log = fw_log + excluded.fw_log, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, r] of map) {
          const [project, bucket, dataset, grp, principal] = k.split(SEP)
          up.run(project, Number(bucket), dataset, grp, principal, r.n, r.s2, r.s3, r.s4, r.s5, r.msSum, r.msMax, r.bytes, r.hit, r.miss, r.nm, r.fwBlock, r.fwLimit, r.fwLog, encode(r.hist))
        }
      }
      for (const [table, map] of [['route_hour', b.route], ['route_minute', b.routeMinute], ...tiers(b.route, 'route')] as [string, Map<string, RouteAgg>][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, dataset, method, route, grp, n, s4, s5, ms_sum, ms_max, bytes, hit, miss, hist) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, s4 = s4 + excluded.s4, s5 = s5 + excluded.s5, ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max),
          bytes = bytes + excluded.bytes, hit = hit + excluded.hit, miss = miss + excluded.miss, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, r] of map) {
          const [project, bucket, dataset, method, route, grp] = k.split(SEP)
          up.run(project, Number(bucket), dataset, method, route, grp, r.n, r.s4, r.s5, r.msSum, r.msMax, r.bytes, r.hit, r.miss, encode(r.hist))
        }
      }
      if (b.queryMeta.size) {
        const up = this.#s(`INSERT INTO queries (project, fp, text, sample, params, first_seen, last_seen) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET last_seen = max(last_seen, excluded.last_seen), first_seen = min(first_seen, excluded.first_seen), sample = excluded.sample, params = coalesce(excluded.params, params)`)
        for (const [k, m] of b.queryMeta) { const [project, fp] = k.split(SEP); up.run(project, fp, m.text, m.sample, m.params, m.first, m.last) }
      }
      for (const [table, map] of [['query_hour', b.query], ['query_minute', b.queryMinute], ...tiers(b.query, 'query')] as [string, Map<string, QueryAgg>][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, dataset, fp, n, ms_sum, ms_max, bytes, hit, miss, bypass, errors, hist) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes, hit = hit + excluded.hit,
          miss = miss + excluded.miss, bypass = bypass + excluded.bypass, errors = errors + excluded.errors, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, q] of map) {
          const [project, bucket, dataset, fp] = k.split(SEP)
          up.run(project, Number(bucket), dataset, fp, q.n, q.msSum, q.msMax, q.bytes, q.hit, q.miss, q.bypass, q.errors, encode(q.hist))
        }
      }
      if (b.callers.size) {
        const up = this.#s(`INSERT INTO query_callers (project, fp, caller, kind, label, n, ms_sum, last_seen) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, last_seen = max(last_seen, excluded.last_seen), label = coalesce(excluded.label, label)`)
        for (const [k, c] of b.callers) { const [project, fp, caller] = k.split(SEP); up.run(project, fp, caller, c.kind, c.label, c.n, c.msSum, c.last) }
      }
      if (b.callerHour?.size) {
        const up = this.#s(`INSERT INTO query_caller_hour (project, bucket, dataset, fp, caller, kind, label, n, ms_sum, errors) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, errors = errors + excluded.errors, label = coalesce(excluded.label, label)`)
        for (const [k, c] of b.callerHour) { const [project, bucket, dataset, fp, caller] = k.split(SEP); up.run(project, Number(bucket), dataset, fp, caller, c.kind, c.label, c.n, c.msSum, c.errors) }
      }
      if (b.queryErrors?.size) {
        const up = this.#s(`INSERT INTO query_error_hour (project, bucket, dataset, fp, code, status, message, hint, n, last) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, last = max(last, excluded.last), status = coalesce(excluded.status, status), message = coalesce(excluded.message, message), hint = coalesce(excluded.hint, hint)`)
        for (const [k, e] of b.queryErrors) { const [project, bucket, dataset, fp, code] = k.split(SEP); up.run(project, Number(bucket), dataset, fp, code, e.status, e.message, e.hint, e.n, e.last) }
      }
      for (const [table, map] of [['mcp_hour', b.mcp], ...tiers(b.mcp, 'mcp')] as [string, Map<string, McpAgg>][]) {
        if (!map.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, tool, credential, cred_kind, label, outcome, n, ms_sum) VALUES (?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, label = coalesce(excluded.label, label)`)
        for (const [k, m] of map) { const [project, bucket, tool, credential, outcome] = k.split(SEP); up.run(project, Number(bucket), tool, credential, m.credKind, m.label, outcome, m.n, m.msSum) }
      }
      // TES-362: the filterable rollups.
      for (const [table, map] of [['dim_hour', b.dimHour], ['dim_minute', b.dimMinute], ...tiers(b.dimHour, 'dim')] as [string, Map<string, CubeAgg> | undefined][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, ${CUBE_DIMS.join(', ')}, n, ms_sum, ms_max, bytes, hist) VALUES (${Array(2 + CUBE_DIMS.length + 5).fill('?').join(',')})
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, x] of map) {
          const p = k.split(SEP)
          up.run(p[0], Number(p[1]), ...p.slice(2).map((v, i) => (CUBE_DIMS[i] === 'status' ? Number(v) : v)), x.n, x.msSum, x.msMax, x.bytes, encode(x.hist))
        }
      }
      if (b.labels?.size) {
        const up = this.#s(`INSERT INTO dim_labels (project, dim, value, kind, label, last) VALUES (?, 'caller', ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET label = coalesce(excluded.label, label), kind = coalesce(excluded.kind, kind), last = max(last, excluded.last)`)
        for (const [k, l] of b.labels) { const [project, caller] = k.split(SEP); up.run(project, caller, l.kind, l.label, l.last) }
      }
      const firewall = new Map([...b.firewall].map(([k, n]) => [k, { n }]))
      for (const [table, map] of [['firewall_hour', firewall], ...tiers(firewall, 'firewall')] as [string, Map<string, { n: number }>][]) {
        if (!map.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, source, action, rule, n) VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET n = n + excluded.n`)
        for (const [k, x] of map) { const [project, bucket, source, action, rule] = k.split(SEP); up.run(project, Number(bucket), source, action, rule, x.n) }
      }
      if (b.media) writeMedia(this.db, b.media)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // ---------------------------------------------------------------------------------------------- maintenance (TES-994)
  /** Retention, roll-up and erase as stepwise work. The collector runs it with pauses; the three below run it at once. */
  readonly retention: Retention

  compact(opts: CompactOptions) { drain(this.retention.compact(opts)) }
  /** Hours before this (epoch seconds, a whole hour) are in the day and month rows; null until the first roll-up. */
  tiersUntil(): number | null { return this.retention.tiersUntil() }
  /** Roll up at most `maxHours`; true when the watermark has reached the current hour. */
  rollUp(now = Date.now(), maxHours = 48): boolean { return drain(this.retention.rollUp(now, maxHours)) }
  /** Every row of one project, e.g. when a project is deleted. */
  purge(project: string) { drain(this.retention.erase(project)) }

  /**
   * The FROM clause of a read of `table` in a range with `filters` (no bucket condition): the rows of the hourly
   * rollups come from the day and month rows where whole ones fit (TES-508; `tiers`: the coarsest rows to use, false
   * for hourly rows only; `columns`: the ones the query reads, when that is not all); instance views of tables without
   * a bucket index read one key range per project.
   */
  #from(table: string, f: Filter, r: Range, filters: { w: string[]; a: (string | number)[] }, tiers: 'month' | 'day' | false = 'month', columns?: string[]): { sql: string; args: (string | number)[] } {
    const from = Math.floor(r.from / 1000), to = Math.ceil(r.to / 1000)
    const family = tiers ? FAMILY_OF[table] : undefined
    const spans = family && tiers ? tierSpans(from, to, { from: this.retention.tiersFrom(), until: this.tiersUntil() }, tiers) : [{ tier: 'hour' as Tier, from, to }]
    const arm = (t: string, s: Span) => ({
      w: [...(f.project === null && !BUCKET_INDEXED.has(t) ? [everyProject(t)] : []), 'bucket >= ?', 'bucket < ?', ...filters.w].join(' AND '),
      a: [s.from, s.to, ...filters.a],
    })
    if (spans.length === 1 && spans[0].tier === 'hour') { const x = arm(table, spans[0]); return { sql: `${table} WHERE ${x.w}`, args: x.a } }
    const cols = (columns ?? familyColumns(family!)).join(', ')
    const parts = spans.map((s) => { const t = s.tier === 'hour' ? table : `${family!}_${s.tier}`; const x = arm(t, s); return { sql: `SELECT ${cols} FROM ${t} WHERE ${x.w}`, a: x.a } })
    return { sql: `(${parts.map((p) => p.sql).join(' UNION ALL ')})`, args: parts.flatMap((p) => p.a) }
  }

  // ---------------------------------------------------------------------------------------------- alerts (WS-A)
  alertStates(project: string | null): AlertStateRow[] {
    return (project === null ? this.#s('SELECT * FROM alert_state').all() : this.#s('SELECT * FROM alert_state WHERE project = ?').all(project)) as unknown as AlertStateRow[]
  }
  setAlertState(r: AlertStateRow) {
    this.#s(`INSERT INTO alert_state (project, rule, state, since, value, checked, notified) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET state = excluded.state, since = excluded.since, value = excluded.value, checked = excluded.checked, notified = excluded.notified`)
      .run(r.project, r.rule, r.state, r.since, r.value, r.checked, r.notified)
  }
  /** Drop the state of rules that no longer exist. */
  pruneAlertStates(project: string, keep: string[]) {
    for (const s of this.alertStates(project)) if (!keep.includes(s.rule)) this.#s('DELETE FROM alert_state WHERE project = ? AND rule = ?').run(project, s.rule)
  }
  addAlertEvent(e: Omit<AlertEventRow, 'id'>): number {
    const r = this.#s('INSERT INTO alert_events (ts, project, rule, label, metric, kind, value, threshold, window, notified) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(e.ts, e.project, e.rule, e.label, e.metric, e.kind, e.value, e.threshold, e.window, e.notified)
    return Number(r.lastInsertRowid)
  }
  setAlertNotified(id: number, notified: string) { this.#s('UPDATE alert_events SET notified = ? WHERE id = ?').run(notified, id) }
  alertEvents(project: string | null, opts: { since?: number; limit?: number } = {}): AlertEventRow[] {
    const w: string[] = [], a: (string | number)[] = []
    if (project !== null) { w.push('project = ?'); a.push(project) }
    if (opts.since) { w.push('ts >= ?'); a.push(opts.since) }
    return this.db.prepare(`SELECT * FROM alert_events ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...a, opts.limit ?? 50) as unknown as AlertEventRow[]
  }

  // ---------------------------------------------------------------------------------------------- reads
  /** WHERE clause for rollup-shaped tables (project, bucket, dataset, grp, principal). */
  #where(f: Filter, r: Range, cols: { dataset?: boolean; grp?: boolean; principal?: boolean } = { dataset: true, grp: true, principal: true }) {
    const x = this.#filters(f, cols)
    return { sql: ['bucket >= ?', 'bucket < ?', ...x.w].join(' AND '), args: [Math.floor(r.from / 1000), Math.ceil(r.to / 1000), ...x.a] }
  }

  /** The conditions of #where without the period (TES-508: #from puts them in every part of a read). */
  #filters(f: Filter, cols: { dataset?: boolean; grp?: boolean; principal?: boolean } = { dataset: true, grp: true, principal: true }) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (cols.dataset) {
      if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
      if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    }
    if (cols.grp && f.group) { w.push('grp = ?'); a.push(f.group) }
    if (cols.principal && f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    return { w, a }
  }

  /** Rollup table for a range: minutes while they are kept and the step is under an hour. */
  rollupTable(r: Range, step: number, minuteDays: number, now = Date.now()): 'rollup_minute' | 'rollup_hour' {
    return step < 3600 && r.from >= now - minuteDays * 86400_000 ? 'rollup_minute' : 'rollup_hour'
  }

  /** WS-A (TES-255): route and query statistics per minute for ranges up to 6 hours that minute rows still cover. */
  statsTable(r: Range, minuteStatsHours: number, now = Date.now()): StatsTable {
    return r.to - r.from <= 6 * 3600_000 && r.from >= now - minuteStatsHours * 3600_000 ? 'minute' : 'hour'
  }

  totals(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour'): Totals {
    const src = this.#from(table, f, r, this.#filters(f))
    const row = this.#s(`SELECT coalesce(sum(n),0) n, coalesce(sum(s2),0) s2, coalesce(sum(s3),0) s3, coalesce(sum(s4),0) s4, coalesce(sum(s5),0) s5, coalesce(sum(ms_sum),0) ms_sum, max(ms_max) ms_max,
      coalesce(sum(bytes),0) bytes, coalesce(sum(hit),0) hit, coalesce(sum(miss),0) miss, coalesce(sum(nm),0) nm, coalesce(sum(fw_block),0) fw_block, coalesce(sum(fw_limit),0) fw_limit,
      coalesce(sum(fw_log),0) fw_log, hist_sum(hist) hist FROM ${src.sql}`).get(...src.args) as any
    return totalsOf(row)
  }

  breakdown(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour', by: 'grp' | 'principal' | 'dataset' | 'project') {
    const src = this.#from(table, f, r, this.#filters(f))
    const rows = this.#s(`SELECT ${by} k, sum(n) n, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM ${src.sql} GROUP BY ${by} ORDER BY n DESC, k`).all(...src.args) as any[]
    return rows.map((x) => {
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      return { key: x.k as string, requests: x.n as number, errors: x.s4 + x.s5, s5: x.s5, avgMs: round(x.ms_sum / x.n), p50, p95, bytes: x.bytes, cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /** `off` (seconds east of UTC) aligns day buckets to midnight in the reader's time zone (TES-362). */
  timeseries(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour', step: number, off = 0) {
    const w = this.#from(table, f, r, this.#filters(f), seriesTiers(step, off))
    const rows = this.#s(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, sum(n) n, sum(s2) s2, sum(s3) s3, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes,
      sum(hit) hit, sum(miss) miss, sum(nm) nm, sum(fw_block) fw_block, sum(fw_limit) fw_limit, hist_sum(hist) hist FROM ${w.sql} GROUP BY t ORDER BY t`).all(...w.args) as any[]
    return fillSeries(rows, r, step, off)
  }

  routes(f: Filter, r: Range, table: StatsTable = 'hour') {
    const src = this.#from(`route_${table}`, f, r, this.#filters(f, { dataset: true, grp: true }))
    const rows = this.#s(`SELECT method, route, grp, sum(n) n, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM ${src.sql} GROUP BY method, route ORDER BY n DESC, method, route LIMIT 500`).all(...src.args) as any[]
    return rows.map((x) => {
      const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
      return { method: x.method as string, route: x.route as string, group: x.grp as string, requests: x.n as number, errors: x.s4 + x.s5, serverErrors: x.s5 as number, errorRate: ratio(x.s4 + x.s5, x.n),
        avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum), bytes: x.bytes as number, avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /**
   * TES-367: `search` matches the normalized text and the sample; with `searchIn: "all"` (the default) also a
   * fingerprint prefix and the fingerprints in `searchFps` (requests that matched the search). `textMatch` says which.
   */
  queries(f: Filter, r: Range, opts: { fp?: string; search?: string; searchIn?: 'text' | 'all'; searchFps?: Set<string>; actorKind?: string } = {}, table: StatsTable = 'hour') {
    const x = this.#filters(f, { dataset: true })
    if (opts.fp) { x.w.push('fp = ?'); x.a.push(opts.fp) }
    if (opts.actorKind) {
      // TES-358: queries this kind of actor ran in the range (hourly rows per actor; the numbers still cover every actor).
      const cw = this.#where(f, hourRange(r), { dataset: true })
      x.w.push(`(project, fp) IN (SELECT project, fp FROM query_caller_hour WHERE ${cw.sql} AND kind = ?)`)
      x.a.push(...cw.args, opts.actorKind)
    }
    const src = this.#from(`query_${table}`, f, r, x)
    const rows = this.#s(`SELECT project, fp, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, sum(bypass) bypass, sum(errors) errors, hist_sum(hist) hist,
      group_concat(DISTINCT dataset) datasets FROM ${src.sql} GROUP BY project, fp ORDER BY project, fp`).all(...src.args) as any[]
    const meta = this.#s('SELECT text, sample, params, first_seen, last_seen FROM queries WHERE project = ? AND fp = ?')
    const callers = this.#s('SELECT count(*) c FROM query_callers WHERE project = ? AND fp = ?')
    const s = opts.search?.toLowerCase()
    const out = []
    for (const x of rows) {
      const m = meta.get(x.project, x.fp) as any
      const textMatch = !s || (m?.text ?? '').toLowerCase().includes(s) || (m?.sample ?? '').toLowerCase().includes(s)
      if (!textMatch && (opts.searchIn === 'text' || !(x.fp.startsWith(s!) || opts.searchFps?.has(x.fp)))) continue
      const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
      out.push({
        fingerprint: x.fp as string, project: x.project as string, text: m?.text ?? '', sample: m?.sample ?? '', params: m?.params ? safeJson(m.params) : null, datasets: String(x.datasets ?? '').split(',').filter(Boolean).sort(),
        count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum),
        avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss), cacheHits: x.hit as number, cacheMisses: x.miss as number, uncached: x.bypass as number,
        firstSeen: m ? new Date(m.first_seen).toISOString() : null, lastSeen: m ? new Date(m.last_seen).toISOString() : null,
        actors: (callers.get(x.project, x.fp) as any)?.c ?? 0,
        ...(s ? { textMatch } : {}),
      })
    }
    return out
  }

  querySeries(f: Filter, r: Range, fp: string, step: number, table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const rows = this.#s(`SELECT (bucket / ${step}) * ${step} t, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(errors) errors, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM query_${table} WHERE ${w.sql} AND fp = ? GROUP BY t ORDER BY t`).all(...w.args, fp) as any[]
    const by = new Map(rows.map((x) => [x.t as number, x]))
    const out = []
    for (let t = Math.floor(r.from / 1000 / step) * step; t < r.to / 1000; t += step) {
      const x = by.get(t)
      if (!x) { out.push({ t: t * 1000, count: 0, ok: 0, avgMs: null, p50: null, p95: null, maxMs: null, errors: 0, cacheHitRatio: null }); continue }
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      out.push({ t: t * 1000, count: x.n, ok: x.n - x.errors, avgMs: round(x.ms_sum / x.n), p50, p95, maxMs: round(x.ms_max), errors: x.errors, cacheHitRatio: ratio(x.hit, x.hit + x.miss) })
    }
    return out
  }

  // ---------------------------------------------------------------------------------------------- one query (TES-358)
  /** One fingerprint's numbers in a range, merged over projects (instance views) and datasets; null without runs. */
  queryStat(f: Filter, r: Range, fp: string, table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const x = this.#s(`SELECT count(DISTINCT project) projects, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, sum(bypass) bypass, sum(errors) errors, hist_sum(hist) hist,
      group_concat(DISTINCT dataset) datasets, group_concat(DISTINCT project) project_ids FROM query_${table} WHERE ${w.sql} AND fp = ?`).get(...w.args, fp) as any
    if (!x?.n) return null
    const ids = String(x.project_ids ?? '').split(',')
    const meta = this.#s(`SELECT project, text, sample, params, first_seen, last_seen FROM queries WHERE fp = ? AND project IN (${ids.map(() => '?').join(',')}) ORDER BY last_seen DESC LIMIT 1`).get(fp, ...ids) as any
    const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
    return {
      fingerprint: fp, project: (meta?.project ?? ids[0]) as string, projects: ids, text: (meta?.text ?? '') as string, sample: (meta?.sample ?? '') as string, params: meta?.params ? safeJson(meta.params) : null,
      datasets: String(x.datasets ?? '').split(',').filter(Boolean), count: x.n as number, errors: x.errors as number, errorRate: ratio(x.errors, x.n) ?? 0,
      avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum), avgBytes: Math.round(x.bytes / x.n),
      cacheHitRatio: ratio(x.hit, x.hit + x.miss), cacheHits: x.hit as number, cacheMisses: x.miss as number, uncached: x.bypass as number,
      firstSeen: meta ? new Date(meta.first_seen).toISOString() : null, lastSeen: meta ? new Date(meta.last_seen).toISOString() : null,
    }
  }

  /** Total query time (ms) of every fingerprint in a range: the base of "share of query time". */
  queryTotalMs(f: Filter, r: Range, table: StatsTable = 'hour'): number {
    const w = this.#where(f, r, { dataset: true })
    return (this.#s(`SELECT coalesce(sum(ms_sum), 0) ms FROM query_${table} WHERE ${w.sql}`).get(...w.args) as { ms: number }).ms
  }

  /** One query's runs by dataset or by project. */
  queryBreakdown(f: Filter, r: Range, fp: string, by: 'dataset' | 'project', table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const rows = this.#s(`SELECT ${by} k, sum(n) n, sum(ms_sum) ms_sum, sum(errors) errors, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM query_${table} WHERE ${w.sql} AND fp = ? GROUP BY ${by} ORDER BY n DESC LIMIT 50`).all(...w.args, fp) as any[]
    return rows.map((x) => {
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      return { key: x.k as string, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), p50, p95, avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /** Who ran one query in a range (hourly rows), most runs first; empty for hours recorded before 0.31. */
  queryActorsIn(f: Filter, r: Range, fp: string, limit = 50) {
    const w = this.#where(f, hourRange(r), { dataset: true })
    const rows = this.#s(`SELECT caller, kind, max(label) label, sum(n) n, sum(ms_sum) ms_sum, sum(errors) errors, max(bucket) last FROM query_caller_hour WHERE ${w.sql} AND fp = ?
      GROUP BY caller ORDER BY n DESC LIMIT ?`).all(...w.args, fp, limit) as any[]
    return rows.map((x) => ({ ...actorOf(x.caller, x.kind), label: x.label as string | null, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), lastSeen: new Date(x.last * 1000).toISOString() }))
  }

  /** One query's errors in a range by code, with the latest message and hint. */
  queryErrors(f: Filter, r: Range, fp: string) {
    const w = this.#where(f, hourRange(r), { dataset: true })
    const rows = this.#s(`SELECT code, sum(n) n, max(last) last FROM query_error_hour WHERE ${w.sql} AND fp = ? GROUP BY code ORDER BY n DESC LIMIT 20`).all(...w.args, fp) as any[]
    const latest = this.#s(`SELECT status, message, hint FROM query_error_hour WHERE ${w.sql} AND fp = ? AND code = ? ORDER BY last DESC LIMIT 1`)
    return rows.map((x) => {
      const l = latest.get(...w.args, fp, x.code) as any
      return { code: x.code as string, status: (l?.status ?? null) as number | null, message: (l?.message ?? null) as string | null, hint: (l?.hint ?? null) as string | null, count: x.n as number, lastSeen: new Date(x.last).toISOString() }
    })
  }

  /** Status, size and cache of one query's runs in the (sampled) request log of a range. */
  queryRuns(f: Filter, r: Range, fp: string, limit = 20_000) {
    const w: string[] = ['fp = ?', 'ts >= ?', 'ts < ?']
    const a: (string | number)[] = [fp, r.from, r.to]
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    return this.db.prepare(`SELECT status, bytes, cache FROM requests WHERE ${w.join(' AND ')} ORDER BY ts DESC LIMIT ?`).all(...a, limit) as { status: number; bytes: number | null; cache: string | null }[]
  }

  queryActors(project: string | null, fp: string) {
    const rows = this.#s(`SELECT caller, kind, label, sum(n) n, sum(ms_sum) ms_sum, max(last_seen) last FROM query_callers WHERE fp = ?${project !== null ? ' AND project = ?' : ''}
      GROUP BY caller ORDER BY n DESC LIMIT 50`).all(...(project !== null ? [fp, project] : [fp])) as any[]
    return rows.map((x) => ({ ...actorOf(x.caller, x.kind), label: x.label as string | null, count: x.n as number, avgMs: round(x.ms_sum / x.n), lastSeen: new Date(x.last).toISOString() }))
  }

  /** WHERE clause of the request log for a filter (shared by the list, one request's neighbours and exports). */
  /** TES-517 (B17): the reader's scope, the period and the filters of the one grammar; nothing of the request log's own. */
  #requestWhere(f: Filter, q: RequestQuery) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    if (f.group) { w.push('grp = ?'); a.push(f.group) }
    if (f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    if (q.since) { w.push('ts >= ?'); a.push(q.since) }
    if (q.until) { w.push('ts < ?'); a.push(q.until) }
    if (q.fingerprint) { w.push('fp = ?'); a.push(q.fingerprint) } // one query's runs (query detail)
    if (q.failed) w.push('status >= 400')
    // TES-362: every dimension filter (multi-values, not., tag prefixes, ms ranges).
    if (f.dims) { const d = dimSql(f.dims, REQUEST_COLS, true); w.push(...d.w); a.push(...d.a) }
    return { w, a }
  }

  requests(f: Filter, q: RequestQuery & { limit: number; before?: number; after?: number }) {
    const { w, a } = this.#requestWhere(f, q)
    if (q.before) { w.push('id < ?'); a.push(q.before) }
    if (q.after) { w.push('id > ?'); a.push(q.after) }
    const order = q.after ? 'id ASC' : 'id DESC'
    const rows = this.db.prepare(`SELECT * FROM requests ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`).all(...a, q.limit) as any[]
    if (q.after) rows.reverse()
    return rows.map((x) => requestRow(x, false))
  }

  /**
   * TES-362: one page of the request log with the total. `after` (newer than an id, oldest first, then returned newest
   * first) is for tailing; `before` pages backwards by id. Sorts: time, ms, bytes, status.
   */
  requestsPage(f: Filter, q: RequestQuery, p: { offset: number; pageSize: number; sort: string; order: 'asc' | 'desc'; before?: number; after?: number }) {
    const { w, a } = this.#requestWhere(f, q)
    const where = w.length ? 'WHERE ' + w.join(' AND ') : ''
    const total = (this.db.prepare(`SELECT count(*) c FROM requests ${where}`).get(...a) as { c: number }).c
    const w2 = [...w], a2 = [...a]
    if (p.before) { w2.push('id < ?'); a2.push(p.before) }
    if (p.after) { w2.push('id > ?'); a2.push(p.after) }
    const col = REQUEST_SORT[p.sort] ?? 'id'
    const order = p.after ? 'id ASC' : `${col} ${p.order === 'asc' ? 'ASC' : 'DESC'}${col === 'id' ? '' : `, id ${p.order === 'asc' ? 'ASC' : 'DESC'}`}`
    const rows = this.db.prepare(`SELECT * FROM requests ${w2.length ? 'WHERE ' + w2.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...a2, p.pageSize, p.after || p.before ? 0 : p.offset) as any[]
    if (p.after) rows.reverse()
    return { items: rows.map((x) => requestRow(x, false)), total }
  }

  /** TES-363: the request log rows of one query fingerprint grouped by a column (query detail: sources). */
  requestBreakdown(f: Filter, r: Range, by: 'route' | 'origin' | 'client' | 'tag' | 'source', fp: string, limit = 20) {
    const { w, a } = this.#requestWhere(f, { since: r.from, until: r.to, fingerprint: fp })
    const rows = this.db.prepare(`SELECT coalesce(${by}, '') k, count(*) n, sum(CASE WHEN status >= 400 THEN 1 ELSE 0 END) errors, avg(ms) ms FROM requests WHERE ${w.join(' AND ')}
      GROUP BY k ORDER BY n DESC LIMIT ?`).all(...a, limit) as any[]
    return rows.map((x) => ({ key: (x.k as string) || null, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms) }))
  }

  /** TES-363: fingerprints of the queries run by requests that match the dimension filters (queries list filters). */
  fingerprintsMatching(f: Filter, r: Range): Set<string> {
    const { w, a } = this.#requestWhere(f, { since: r.from, until: r.to })
    w.push('fp IS NOT NULL')
    return new Set((this.db.prepare(`SELECT DISTINCT fp FROM requests WHERE ${w.join(' AND ')}`).all(...a) as { fp: string }[]).map((x) => x.fp))
  }

  /** The oldest request of the log in a scope (approximate reports for ranges that reach past the retention). */
  oldestRequest(project: string | null): number | null {
    const x = this.db.prepare(`SELECT min(ts) t FROM requests${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { t: number | null }
    return x.t
  }

  /** TES-357: one request of the log (within the reader's project and dataset scope), with every stored field. */
  request(f: Filter, id: number) {
    const { w, a } = this.#requestWhere(f, {})
    const x = this.db.prepare(`SELECT * FROM requests WHERE id = ?${w.length ? ' AND ' + w.join(' AND ') : ''}`).get(id, ...a) as any
    return x ? requestRow(x, true) : null
  }

  /** TES-357: the ids of the next newer and next older request under a filter (prev / next on the detail page). */
  neighbours(f: Filter, q: RequestQuery, id: number): { newer: number | null; older: number | null } {
    const { w, a } = this.#requestWhere(f, q)
    const where = w.length ? ' AND ' + w.join(' AND ') : ''
    const newer = this.db.prepare(`SELECT id FROM requests WHERE id > ?${where} ORDER BY id ASC LIMIT 1`).get(id, ...a) as { id: number } | undefined
    const older = this.db.prepare(`SELECT id FROM requests WHERE id < ?${where} ORDER BY id DESC LIMIT 1`).get(id, ...a) as { id: number } | undefined
    return { newer: newer?.id ?? null, older: older?.id ?? null }
  }

  /** TES-357: requests related to one: the same request id, and the same actor within 5 minutes either side. */
  related(f: Filter, row: { id: number; time: string; requestId: string | null; actor: string | null; ip: string | null; userAgent: string | null }) {
    const { w, a } = this.#requestWhere(f, {})
    const where = w.length ? ' AND ' + w.join(' AND ') : ''
    const sameRequestId = row.requestId
      ? (this.db.prepare(`SELECT * FROM requests WHERE rid = ? AND id != ?${where} ORDER BY id DESC LIMIT 20`).all(row.requestId, row.id, ...a) as any[]).map((x) => requestRow(x, false))
      : []
    const ts = Date.parse(row.time)
    let sameActor: RequestRow[] = []
    const who = row.actor ? { sql: 'actor = ?', args: [row.actor] } : row.ip ? { sql: "actor IS NULL AND ip = ? AND coalesce(ua, '') = ?", args: [row.ip, row.userAgent ?? ''] } : null
    if (who) {
      sameActor = (this.db.prepare(`SELECT * FROM requests WHERE ${who.sql} AND ts >= ? AND ts <= ? AND id != ?${where} ORDER BY id DESC LIMIT 30`)
        .all(...who.args, ts - 300_000, ts + 300_000, row.id, ...a) as any[]).map((x) => requestRow(x, false))
    }
    return { sameRequestId, sameActor }
  }

  /** TES-357: the stored text and sample of a query fingerprint (a request's Query section when its text was not logged). */
  queryText(project: string, fp: string): { text: string; sample: string } | null {
    return (this.#s('SELECT text, sample FROM queries WHERE project = ? AND fp = ?').get(project, fp) as { text: string; sample: string } | undefined) ?? null
  }

  /**
   * MCP tool calls in a range per tool, credential and outcome, and per `step` (UTC buckets) and outcome. TES-508: from
   * the day and month rows where whole ones fit (the series: day rows when the step is whole days). A credential's
   * kind and label are the greatest stored (one per credential, unless its label changed in the range).
   */
  mcp(f: Filter, r: Range, step: number) {
    const w = this.#from('mcp_hour', f, r, this.#filters(f, {}))
    const all = this.#s(`SELECT tool, credential, max(cred_kind) cred_kind, max(label) label, outcome, sum(n) n, sum(ms_sum) ms_sum FROM ${w.sql} GROUP BY tool, credential, outcome`).all(...w.args) as any[]
    const s = this.#from('mcp_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    const series = this.#s(`SELECT (bucket / ${step}) * ${step} t, outcome, sum(n) n FROM ${s.sql} GROUP BY t, outcome ORDER BY t`).all(...s.args) as any[]
    return { all, series }
  }

  /** TES-362: MCP calls per bucket, tool, credential and outcome (the agent series under a tool or caller filter). */
  mcpByBucket(f: Filter, r: Range, step: number) {
    const w = this.#from('mcp_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    return this.db.prepare(`SELECT (bucket / ${step}) * ${step} t, tool, credential, outcome, sum(n) n FROM ${w.sql} GROUP BY t, tool, credential, outcome`).all(...w.args) as { t: number; tool: string; credential: string; outcome: string; n: number }[]
  }

  firewall(f: Filter, r: Range) {
    const w = this.#from('firewall_hour', f, r, this.#filters(f, {}))
    return this.#s(`SELECT source, action, rule, sum(n) n FROM ${w.sql} GROUP BY source, action, rule ORDER BY n DESC, source, action, rule`).all(...w.args) as { source: string; action: string; rule: string; n: number }[]
  }

  firewallSeries(f: Filter, r: Range, step: number) {
    const w = this.#from('firewall_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    return this.#s(`SELECT (bucket / ${step}) * ${step} t, source, action, sum(n) n FROM ${w.sql} GROUP BY t, source, action`).all(...w.args) as { t: number; source: string; action: string; n: number }[]
  }

  /** Rows stored per table (Studio settings: storage use). */
  sizes(project: string | null) {
    const out: Record<string, number> = {}
    // Every table purge() deletes from: the storage panel, the erase dry run and its audit entry count what is erased.
    for (const t of PROJECT_TABLES) {
      out[t] = (this.db.prepare(`SELECT count(*) c FROM ${t}${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { c: number }).c
    }
    const oldest = this.db.prepare(`SELECT min(ts) t FROM requests${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { t: number | null }
    return { rows: out, oldestRequest: oldest.t ? new Date(oldest.t).toISOString() : null }
  }

  // ---------------------------------------------------------------------------------------------- filterable rollups (TES-362)
  /** dim_minute for recent ranges with a step under an hour (it keeps `minuteHours`), dim_hour otherwise. */
  cubeTable(r: Range, step: number, minuteHours: number, now = Date.now()): 'dim_minute' | 'dim_hour' {
    return step < 3600 && r.from >= now - minuteHours * 3600_000 ? 'dim_minute' : 'dim_hour'
  }

  /** WHERE clause of the filterable rollups: the reader's project and dataset scope plus every dimension filter. */
  #cubeWhere(f: Filter, r: Range, skipDim?: string) {
    const x = this.#cubeFilters(f, skipDim)
    return { sql: ['bucket >= ?', 'bucket < ?', ...x.w].join(' AND '), args: [Math.floor(r.from / 1000), Math.ceil(r.to / 1000), ...x.a] }
  }

  /** The conditions of #cubeWhere without the period (TES-508). */
  #cubeFilters(f: Filter, skipDim?: string) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    if (f.group) { w.push('grp = ?'); a.push(f.group) }
    if (f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    let dims = f.dims ?? {}
    if (skipDim) { dims = { ...dims }; delete (dims as Record<string, unknown>)[skipDim] }
    const d = dimSql(dims, CUBE_COLS, false)
    w.push(...d.w); a.push(...d.a)
    return { w, a }
  }

  cubeTotals(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour'): Totals {
    const src = this.#from(table, f, r, this.#cubeFilters(f), 'month', CUBE_METRIC_COLUMNS)
    return totalsOf(this.db.prepare(`SELECT ${CUBE_METRICS} FROM ${src.sql}`).get(...src.args))
  }

  /** Points of a series; `off` aligns day buckets to midnight in the reader's time zone (seconds east of UTC). */
  cubeSeries(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', step: number, off = 0) {
    const w = this.#from(table, f, r, this.#cubeFilters(f), seriesTiers(step, off), ['bucket', ...CUBE_METRIC_COLUMNS])
    const rows = this.db.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, ${CUBE_METRICS} FROM ${w.sql} GROUP BY t ORDER BY t`).all(...w.args) as any[]
    return fillSeries(rows, r, step, off)
  }

  /**
   * Rows grouped by one or more columns (explore tables, facets, breakdowns), most requests first. `types` rows are
   * split per type (a request that touched two types counts for both).
   */
  cubeGroup(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', by: CubeDim[] | ['project', ...CubeDim[]], opts: { skipDim?: string; limit?: number } = {}): CubeRow[] {
    const src = this.#from(table, f, r, this.#cubeFilters(f, opts.skipDim), 'month', [...new Set([...by, ...CUBE_METRIC_COLUMNS])])
    const cols = by.join(', ')
    const rows = this.db.prepare(`SELECT ${cols}, ${CUBE_METRICS} FROM ${src.sql} GROUP BY ${cols} ORDER BY n DESC, ${cols}${opts.limit && !by.includes('types' as never) ? ` LIMIT ${Math.floor(opts.limit)}` : ''}`).all(...src.args) as any[]
    return groupedRows(rows, by, opts.limit)
  }

  /**
   * TES-508: `cubeGroup` by each of several single dimensions (the overview's top lists), from one grouping by all of
   * them: the rows are read once, and each list is summed from the distinct combinations, with the same numbers,
   * histograms and order as one grouping per dimension.
   */
  cubeGroupEach(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', dims: { dim: CubeDim; limit?: number }[]): CubeRow[][] {
    const by = [...new Set(dims.map((d) => d.dim))]
    const src = this.#from(table, f, r, this.#cubeFilters(f), 'month', [...new Set([...by, ...CUBE_METRIC_COLUMNS])])
    const combos = this.db.prepare(`SELECT ${by.join(', ')}, ${CUBE_METRICS} FROM ${src.sql} GROUP BY ${by.join(', ')}`).all(...src.args) as any[]
    return dims.map(({ dim, limit }) => {
      const acc = new Map<unknown, { row: Record<string, any>; hist: HistAcc }>()
      for (const x of combos) {
        let a = acc.get(x[dim])
        if (!a) acc.set(x[dim], (a = { row: { [dim]: x[dim], ms_max: x.ms_max }, hist: histAcc() }))
        for (const k of SUMMED) a.row[k] = (a.row[k] ?? 0) + x[k]
        a.row.ms_max = sqlMax(a.row.ms_max, x.ms_max)
        accAdd(a.hist, x.hist)
      }
      // The order of ORDER BY n DESC, <dim> in SQLite (numbers before text, text by its UTF-8 bytes).
      const rows = [...acc.values()].map((a): Record<string, any> => ({ ...a.row, hist: accEncode(a.hist) })).sort((a, b) => b.n - a.n || sqlCompare(a[dim], b[dim]))
      return groupedRows(dim === 'types' || !limit ? rows : rows.slice(0, Math.floor(limit)), [dim], limit)
    })
  }

  /** Series per group (explore): one row per bucket and group key. */
  cubeGroupSeries(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', by: CubeDim[] | ['project', ...CubeDim[]], step: number, off = 0): (CubeRow & { t: number })[] {
    const w = this.#from(table, f, r, this.#cubeFilters(f), seriesTiers(step, off), [...new Set(['bucket', ...by, ...CUBE_METRIC_COLUMNS])])
    const cols = by.join(', ')
    const rows = this.db.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, ${cols}, ${CUBE_METRICS} FROM ${w.sql} GROUP BY t, ${cols}`).all(...w.args) as any[]
    return splitTypes(rows, ['t', ...by]) as (CubeRow & { t: number })[]
  }

  /** Distinct values of the capped dimensions in one project hour (the collector's cardinality caps after a restart). */
  cubeValues(project: string, bucket: number): Record<'origin' | 'client' | 'tag' | 'caller' | 'types', Set<string>> {
    const out = { origin: new Set<string>(), client: new Set<string>(), tag: new Set<string>(), caller: new Set<string>(), types: new Set<string>() }
    for (const d of Object.keys(out) as (keyof typeof out)[]) {
      for (const x of this.db.prepare(`SELECT DISTINCT ${d} v FROM dim_hour WHERE project = ? AND bucket = ? LIMIT 400`).all(project, bucket) as { v: string }[]) out[d].add(x.v)
    }
    return out
  }

  /** Labels of actors (facets, explore). */
  actorLabels(project: string | null, ids: string[]): Map<string, { kind: string | null; label: string | null }> {
    const out = new Map<string, { kind: string | null; label: string | null }>()
    if (!ids.length) return out
    const rows = this.db.prepare(`SELECT value, max(kind) kind, max(label) label FROM dim_labels WHERE dim = 'caller' AND value IN (${ids.map(() => '?').join(',')})${project !== null ? ' AND project = ?' : ''} GROUP BY value`)
      .all(...ids, ...(project !== null ? [project] : [])) as any[]
    for (const x of rows) out.set(x.value, { kind: x.kind, label: x.label })
    return out
  }

  // ---------------------------------------------------------------------------------------------- usage (TES-363)
  /** Per month (in a zone, via `monthOf`): requests by source, cached, bytes; from the filterable rollups. */
  usageRows(f: Filter, r: Range) {
    const w = this.#cubeWhere(f, r)
    return this.db.prepare(`SELECT (bucket / 3600) * 3600 h, source, sum(n) n, sum(bytes) bytes, sum(CASE WHEN cache = 'hit' OR status = 304 THEN n ELSE 0 END) cached
      FROM dim_hour WHERE ${w.sql} GROUP BY h, source`).all(...w.args) as { h: number; source: string; n: number; bytes: number; cached: number }[]
  }
  /** Per hour totals from the 0.31 rollups (months before the filterable rollups existed). */
  usageLegacyRows(f: Filter, r: Range) {
    const w = this.#where(f, r)
    return this.db.prepare(`SELECT bucket h, sum(n) n, sum(bytes) bytes, sum(hit) + sum(nm) cached FROM rollup_hour WHERE ${w.sql} GROUP BY h`).all(...w.args) as { h: number; n: number; bytes: number; cached: number }[]
  }
  usageMcpRows(f: Filter, r: Range) {
    const w = this.#where(f, r, {})
    return this.db.prepare(`SELECT bucket h, sum(n) n FROM mcp_hour WHERE ${w.sql} GROUP BY h`).all(...w.args) as { h: number; n: number }[]
  }
  /** The content snapshot of one day (one row per dataset). */
  setContentDay(project: string, day: string, rows: { dataset: string; documents: number; assets: number; assetBytes: number }[], now = Date.now()) {
    this.db.exec('BEGIN')
    try {
      this.#s('DELETE FROM content_daily WHERE project = ? AND day = ?').run(project, day)
      const ins = this.#s('INSERT INTO content_daily (project, day, dataset, documents, assets, asset_bytes, ts) VALUES (?,?,?,?,?,?,?)')
      for (const x of rows) ins.run(project, day, x.dataset, x.documents, x.assets, x.assetBytes, now)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }
  hasContentDay(project: string, day: string): boolean { return !!this.#s('SELECT 1 FROM content_daily WHERE project = ? AND day = ? LIMIT 1').get(project, day) }
  /** Content snapshots of one project (or of every project) from `fromDay` on, oldest first. */
  contentDays(project: string | null, fromDay: string) {
    return this.db.prepare(`SELECT project, day, dataset, documents, assets, asset_bytes FROM content_daily WHERE day >= ?${project !== null ? ' AND project = ?' : ''} ORDER BY day`)
      .all(fromDay, ...(project !== null ? [project] : [])) as { project: string; day: string; dataset: string; documents: number; assets: number; asset_bytes: number }[]
  }
}

/** The columns CUBE_METRICS reads (TES-508: the parts of a read over day and month rows carry only these and the groups). */
const CUBE_METRIC_COLUMNS = ['n', 'status', 'ms_sum', 'ms_max', 'bytes', 'cache', 'fw', 'hist']
/** TES-362: the metrics of rollup-shaped rows from the filterable rollups (status classes, cache and firewall from the dimension columns). */
const CUBE_METRICS = `sum(n) n, sum(CASE WHEN status < 300 THEN n ELSE 0 END) s2, sum(CASE WHEN status >= 300 AND status < 400 THEN n ELSE 0 END) s3,
  sum(CASE WHEN status >= 400 AND status < 500 THEN n ELSE 0 END) s4, sum(CASE WHEN status >= 500 THEN n ELSE 0 END) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes,
  sum(CASE WHEN cache = 'hit' THEN n ELSE 0 END) hit, sum(CASE WHEN cache = 'miss' THEN n ELSE 0 END) miss, sum(CASE WHEN status = 304 THEN n ELSE 0 END) nm,
  sum(CASE WHEN fw = 'block' THEN n ELSE 0 END) fw_block, sum(CASE WHEN fw = 'rate_limit' THEN n ELSE 0 END) fw_limit, sum(CASE WHEN fw = 'log' THEN n ELSE 0 END) fw_log, hist_sum(hist) hist`

/** One grouped row: the group columns and its metrics. */
export interface CubeRow { key: Record<string, string | number>; metrics: Metrics; hist: Hist; raw: Record<string, number> }
export function metricsOf(x: any, h: Hist = decode(x?.hist)): Metrics {
  const n = x?.n ?? 0
  const [p50, p95, p99] = quantiles(h, [0.5, 0.95, 0.99], x?.ms_max)
  const errors = (x?.s4 ?? 0) + (x?.s5 ?? 0)
  return { requests: n, errors, errorRate: ratio(errors, n), s4: x?.s4 ?? 0, s5: x?.s5 ?? 0, avgMs: n ? round(x.ms_sum / n) : null, p50, p95, p99, maxMs: n ? round(x.ms_max) : null,
    bytes: x?.bytes ?? 0, cacheHitRatio: ratio(x?.hit ?? 0, (x?.hit ?? 0) + (x?.miss ?? 0)), notModified: x?.nm ?? 0, blocked: x?.fw_block ?? 0, rateLimited: x?.fw_limit ?? 0 }
}
const SUMMED = ['n', 's2', 's3', 's4', 's5', 'ms_sum', 'bytes', 'hit', 'miss', 'nm', 'fw_block', 'fw_limit', 'fw_log']

/** Rows grouped and sorted in SQL (or as SQL would) → CubeRows, at most `limit` of them. */
function groupedRows(rows: any[], by: readonly string[], limit?: number): CubeRow[] {
  const out = splitTypes(rows, by as string[])
  return limit ? out.slice(0, limit) : out
}
/** SQLite's max() of two values, where NULL loses. */
const sqlMax = (a: unknown, b: unknown) => (a === null || a === undefined ? b : b === null || b === undefined ? a : (a as number) >= (b as number) ? a : b)
/**
 * TES-508: the coarsest rows a series with `step` and alignment `off` can read: day rows when its buckets are whole
 * UTC days (a step of whole days and an offset of whole days, which is no offset: UTC, or a zone at UTC+0 when the
 * range starts); hourly rows otherwise. A day in a zone east or west of UTC contains no whole UTC day, so a chart by
 * days in the reader's zone reads hours, and so do steps under a day.
 */
export const seriesTiers = (step: number, off: number): 'day' | false => (step % DAY === 0 && off % DAY === 0 ? 'day' : false)

/** Grouped SQL rows → CubeRows; rows grouped by `types` are split into one row per type and merged again. */
function splitTypes(rows: any[], by: string[]): CubeRow[] {
  const typed = by.includes('types')
  const rawOf = (x: any) => { const o: Record<string, number> = { ms_max: x.ms_max ?? 0 }; for (const f of SUMMED) o[f] = x[f] ?? 0; return o }
  if (!typed) return rows.map((x) => { const h = decode(x.hist); return { key: Object.fromEntries(by.map((b) => [b, x[b]])), metrics: metricsOf(x, h), hist: h, raw: rawOf(x) } })
  const acc = new Map<string, any>()
  for (const x of rows) {
    const types = x.types ? String(x.types).split(',') : ['']
    for (const t of types) {
      const key = Object.fromEntries(by.map((b) => [b, b === 'types' ? t : x[b]]))
      const k = JSON.stringify(key)
      let a = acc.get(k)
      if (!a) acc.set(k, (a = { key, raw: { ms_max: 0 } as any, hist: new Map() as Hist }))
      for (const f of SUMMED) a.raw[f] = (a.raw[f] ?? 0) + (x[f] ?? 0)
      a.raw.ms_max = Math.max(a.raw.ms_max, x.ms_max ?? 0)
      decode(x.hist, a.hist)
    }
  }
  return [...acc.values()].map((a) => ({ key: a.key, metrics: metricsOf(a.raw, a.hist), hist: a.hist, raw: a.raw })).sort((x, y) => y.metrics.requests - x.metrics.requests)
}

/** Fill a series with empty points (rows carry `t`, aligned with `off`). */
function fillSeries(rows: any[], r: Range, step: number, off: number) {
  const by = new Map(rows.map((x) => [x.t as number, x]))
  const out = []
  for (let t = Math.floor((r.from / 1000 + off) / step) * step - off; t < r.to / 1000; t += step) {
    const x = by.get(t)
    if (!x) { out.push({ t: t * 1000, requests: 0, s2: 0, s3: 0, s4: 0, s5: 0, errors: 0, errorRate: null, avgMs: null, p50: null, p95: null, p99: null, bytes: 0, cacheHitRatio: null, notModified: 0, blocked: 0, rateLimited: 0 }); continue }
    const m = metricsOf(x)
    out.push({ t: t * 1000, requests: m.requests, s2: x.s2, s3: x.s3, s4: x.s4, s5: x.s5, errors: m.errors, errorRate: m.errorRate, avgMs: m.avgMs, p50: m.p50, p95: m.p95, p99: m.p99, bytes: m.bytes,
      cacheHitRatio: m.cacheHitRatio, notModified: m.notModified, blocked: m.blocked, rateLimited: m.rateLimited })
  }
  return out
}

/** TES-362: filter dimensions → columns of the request log and of the filterable rollups. */
const REQUEST_COLS: ColumnMap = {
  project: 'project', dataset: 'dataset', group: 'grp', actorKind: 'principal', actor: 'actor', source: 'source', origin: 'origin', client: 'client', tag: 'tag', method: 'method', route: 'route',
  status: 'status', type: 'types', tool: 'tool', cache: 'cache', firewall: 'fw_action', ms: 'ms', fingerprint: 'fp', requestId: 'rid', error: 'error', ip: 'ip',
  q: 'route|path|tag|actor_label|tool|ua|error|err_message|rid|error_id',
}
/** The filterable rollups keep neither ms, the fingerprint, the request id, the error code nor text (LOG_ONLY_DIMS). */
export const CUBE_COLS: ColumnMap = {
  project: 'project', dataset: 'dataset', group: 'grp', actorKind: 'principal', actor: 'caller', source: 'source', origin: 'origin', client: 'client', tag: 'tag', method: 'method', route: 'route',
  status: 'status', type: 'types', tool: 'tool', cache: 'cache', firewall: 'fw',
}
const REQUEST_SORT: Record<string, string> = { time: 'id', ms: 'ms', bytes: 'bytes', status: 'status' }

/** The request log row of a freshly written batch row (the live stream sends rows before anyone reads them back). */
export function liveRow(r: RawRow) {
  return requestRow({ id: r.id, ts: r.ts, project: r.project, dataset: r.dataset, method: r.method, route: r.route, grp: r.grp, status: r.status, ms: Math.round(r.ms * 100) / 100, bytes: r.bytes, cache: r.cache,
    principal: r.principal, actor: r.actor, actor_label: r.actorLabel, tool: r.tool, fw_action: r.fwAction, fw_rule: r.fwRule, ip: r.ip, ua: r.ua, fp: r.fp, params: r.params, error: r.error,
    rid: r.rid, path: r.path, qs: r.qs, referer: r.referer, req_bytes: r.reqBytes, err_message: r.errMessage, error_id: r.errorId,
    tag: r.tag, client: r.client, origin: r.origin, source: r.source, types: r.types }, false)
}

/** One request log row for the API; `full` adds the error hint, details and stack trace and the timing phases (detail view). */
function requestRow(x: any, full: boolean) {
  return {
    id: x.id as number, time: new Date(x.ts).toISOString(), project: x.project as string, dataset: x.dataset as string | null, method: x.method as string, route: x.route as string, group: x.grp as string,
    status: x.status as number, ms: x.ms as number, bytes: x.bytes as number | null, cache: x.cache as string | null, actorKind: x.principal as string, actor: x.actor as string | null, actorLabel: x.actor_label as string | null,
    tool: x.tool as string | null, firewall: x.fw_action ? { action: x.fw_action as string, rule: x.fw_rule as string | null } : null, ip: x.ip as string | null, userAgent: x.ua as string | null,
    fingerprint: x.fp as string | null, params: x.params ? safeJson(x.params) : null, error: x.error as string | null,
    // TES-357
    requestId: (x.rid ?? null) as string | null, path: (x.path ?? null) as string | null, query: (x.qs ?? null) as string | null, referer: (x.referer ?? null) as string | null,
    requestBytes: (x.req_bytes ?? null) as number | null, errorMessage: (x.err_message ?? null) as string | null, errorId: (x.error_id ?? null) as string | null,
    // TES-361 (0.32)
    tag: (x.tag ?? null) as string | null, client: (x.client ?? null) as string | null, origin: (x.origin ?? null) as string | null, source: (x.source ?? null) as string | null,
    types: x.types ? String(x.types).split(',') : [],
    ...(full ? {
      errorHint: (x.err_hint ?? null) as string | null, errorDetails: x.err_details ? safeJson(x.err_details) : null, stack: (x.err_stack ?? null) as string | null,
      timing: x.timing ? (safeJson(x.timing) as { name: string; start: number; ms: number }[]) : null,
    } : {}),
  }
}
export type RequestRow = ReturnType<typeof requestRow>

/** A stored query caller ("kind:id", "anonymous:anonymous") as the activity log names it: actor id (null when anonymous) and actorKind. */
const actorOf = (caller: string, kind: string) => ({ actor: kind === 'anonymous' ? null : caller.slice(caller.indexOf(':') + 1) || null, actorKind: kind })

/** The range widened to whole hours (hourly tables). */
const hourRange = (r: Range): Range => ({ from: Math.floor(r.from / 3600_000) * 3600_000, to: r.to })
export const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null)
export const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null)
const safeJson = (s: string) => { try { return JSON.parse(s) } catch { return s } }

function totalsOf(row: any): Totals {
  const n = row?.n ?? 0
  const [p50, p95, p99] = quantiles(decode(row?.hist), [0.5, 0.95, 0.99], row?.ms_max)
  return {
    requests: n, s2: row?.s2 ?? 0, s3: row?.s3 ?? 0, s4: row?.s4 ?? 0, s5: row?.s5 ?? 0, errorRate: ratio((row?.s4 ?? 0) + (row?.s5 ?? 0), n) ?? 0,
    avgMs: n ? round(row.ms_sum / n) : null, p50, p95, p99, maxMs: n ? round(row.ms_max) : null, bytes: row?.bytes ?? 0,
    cacheHitRatio: ratio(row?.hit ?? 0, (row?.hit ?? 0) + (row?.miss ?? 0)), cacheHits: row?.hit ?? 0, cacheMisses: row?.miss ?? 0, notModified: row?.nm ?? 0,
    blocked: row?.fw_block ?? 0, rateLimited: row?.fw_limit ?? 0, logged: row?.fw_log ?? 0,
  }
}
