// WS-N (TES-251): the reads behind every analytics report, the same for each database that keeps the numbers. The SQL is
// in the SQLite dialect; what Postgres says differently is in `Query` or translated (./postgres/query.ts). Who opens the
// database and writes to it: ./sqlite/store.ts and ./postgres/. The tables and what each keeps: ./tables.ts.
//
// Buckets are epoch seconds, times of single requests epoch milliseconds.
import { accAdd, accEncode, decode, histAcc, quantiles, type Hist, type HistAcc } from './hist.ts'
import { dimSql, type ColumnMap } from './filters.ts' // TES-362
import type { RawRow } from './batch.ts'
import { then, type Awaitable, type HourNames } from './engine.ts'
import type { AlertEventRow, AlertStateRow, Filter, Metrics, Range, RequestQuery, Totals } from './reads.ts'
import { PROJECT_TABLES } from './tables.ts'
import { BUCKET_INDEXED, DAY, FAMILY_OF, SEP, everyProject, familyColumns, sqlCompare, tierSpans, type CubeDim, type Span, type Tier, type TierBounds } from './tiers.ts' // TES-508

export type { CubeDim, Filter, Metrics, Range, RequestQuery, Totals }

/** A statement of either database: SQLite answers at once, Postgres with a promise. */
export interface Statement { all(...args: (string | number)[]): Awaitable<unknown[]>; get(...args: (string | number)[]): Awaitable<unknown> }
/** What the reads need of a database. */
export interface Query {
  /** A statement in the SQLite dialect. */
  prepare(sql: string): Statement
  /** SQL: the sum of the column `hist` as text (./hist.ts). */
  readonly histSum: string
  /** SQL: the distinct values of a column, joined with commas. */
  list(column: string): string
  /** The hours that the day and month rows cover. */
  tiers(): Awaitable<TierBounds>
}
/** `column` is one of the values; no value at all matches nothing. */
export const inList = (column: string, values: readonly unknown[]): string => (values.length ? `${column} IN (${values.map(() => '?').join(',')})` : '1 = 0')

/** WS-A: route and query statistics tables (hourly, or per minute for short ranges). */
type StatsTable = 'hour' | 'minute'

export class ReportStore {
  readonly q: Query
  constructor(q: Query) { this.q = q }

  /**
   * The FROM clause of a read of `table` in a range with `filters` (no bucket condition): the rows of the hourly
   * rollups come from the day and month rows where whole ones fit (TES-508; `tiers`: the coarsest rows to use, false
   * for hourly rows only; `columns`: the ones the query reads, when that is not all); instance views of tables without
   * a bucket index read one key range per project.
   */
  async #from(table: string, f: Filter, r: Range, filters: { w: string[]; a: (string | number)[] }, tiers: 'month' | 'day' | false = 'month', columns?: string[]): Promise<{ sql: string; args: (string | number)[] }> {
    const from = Math.floor(r.from / 1000), to = Math.ceil(r.to / 1000)
    const family = tiers ? FAMILY_OF[table] : undefined
    const spans = family && tiers ? tierSpans(from, to, await this.q.tiers(), tiers) : [{ tier: 'hour' as Tier, from, to }]
    const arm = (t: string, s: Span) => ({
      w: [...(f.project === null && !BUCKET_INDEXED.has(t) ? [everyProject(t)] : []), 'bucket >= ?', 'bucket < ?', ...filters.w].join(' AND '),
      a: [s.from, s.to, ...filters.a],
    })
    if (spans.length === 1 && spans[0].tier === 'hour') { const x = arm(table, spans[0]); return { sql: `${table} WHERE ${x.w}`, args: x.a } }
    const cols = (columns ?? familyColumns(family!)).join(', ')
    const parts = spans.map((s) => { const t = s.tier === 'hour' ? table : `${family!}_${s.tier}`; const x = arm(t, s); return { sql: `SELECT ${cols} FROM ${t} WHERE ${x.w}`, a: x.a } })
    return { sql: `(${parts.map((p) => p.sql).join(' UNION ALL ')})`, args: parts.flatMap((p) => p.a) }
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
      if (f.scope) { w.push(inList('dataset', f.scope)); a.push(...f.scope) }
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

  async totals(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour'): Promise<Totals> {
    const src = await this.#from(table, f, r, this.#filters(f))
    const row = await this.q.prepare(`SELECT coalesce(sum(n),0) n, coalesce(sum(s2),0) s2, coalesce(sum(s3),0) s3, coalesce(sum(s4),0) s4, coalesce(sum(s5),0) s5, coalesce(sum(ms_sum),0) ms_sum, max(ms_max) ms_max,
      coalesce(sum(bytes),0) bytes, coalesce(sum(hit),0) hit, coalesce(sum(miss),0) miss, coalesce(sum(nm),0) nm, coalesce(sum(fw_block),0) fw_block, coalesce(sum(fw_limit),0) fw_limit,
      coalesce(sum(fw_log),0) fw_log, ${this.q.histSum} hist FROM ${src.sql}`).get(...src.args) as any
    return totalsOf(row)
  }

  async breakdown(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour', by: 'grp' | 'principal' | 'dataset' | 'project') {
    const src = await this.#from(table, f, r, this.#filters(f))
    const rows = await this.q.prepare(`SELECT ${by} k, sum(n) n, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, ${this.q.histSum} hist
      FROM ${src.sql} GROUP BY ${by} ORDER BY n DESC, k`).all(...src.args) as any[]
    return rows.map((x) => {
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      return { key: x.k as string, requests: x.n as number, errors: x.s4 + x.s5, s5: x.s5, avgMs: round(x.ms_sum / x.n), p50, p95, bytes: x.bytes, cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /** `off` (seconds east of UTC) aligns day buckets to midnight in the reader's time zone (TES-362). */
  async timeseries(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour', step: number, off = 0) {
    const w = await this.#from(table, f, r, this.#filters(f), seriesTiers(step, off))
    const rows = await this.q.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, sum(n) n, sum(s2) s2, sum(s3) s3, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes,
      sum(hit) hit, sum(miss) miss, sum(nm) nm, sum(fw_block) fw_block, sum(fw_limit) fw_limit, ${this.q.histSum} hist FROM ${w.sql} GROUP BY t ORDER BY t`).all(...w.args) as any[]
    return fillSeries(rows, r, step, off)
  }

  async routes(f: Filter, r: Range, table: StatsTable = 'hour') {
    const src = await this.#from(`route_${table}`, f, r, this.#filters(f, { dataset: true, grp: true }))
    const rows = await this.q.prepare(`SELECT method, route, max(grp) grp, sum(n) n, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, ${this.q.histSum} hist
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
  async queries(f: Filter, r: Range, opts: { fp?: string; search?: string; searchIn?: 'text' | 'all'; searchFps?: Set<string>; actorKind?: string } = {}, table: StatsTable = 'hour') {
    const x = this.#filters(f, { dataset: true })
    if (opts.fp) { x.w.push('fp = ?'); x.a.push(opts.fp) }
    if (opts.actorKind) {
      // TES-358: queries this kind of actor ran in the range (hourly rows per actor; the numbers still cover every actor).
      const cw = this.#where(f, hourRange(r), { dataset: true })
      x.w.push(`(project, fp) IN (SELECT project, fp FROM query_caller_hour WHERE ${cw.sql} AND kind = ?)`)
      x.a.push(...cw.args, opts.actorKind)
    }
    const src = await this.#from(`query_${table}`, f, r, x)
    const rows = await this.q.prepare(`SELECT project, fp, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, sum(bypass) bypass, sum(errors) errors, ${this.q.histSum} hist,
      ${this.q.list('dataset')} datasets FROM ${src.sql} GROUP BY project, fp ORDER BY project, fp`).all(...src.args) as any[]
    const names = await this.#queryNames(rows)
    const s = opts.search?.toLowerCase()
    const out = []
    for (const x of rows) {
      const m = names.get(x.project + SEP + x.fp)
      const textMatch = !s || (m?.text ?? '').toLowerCase().includes(s) || (m?.sample ?? '').toLowerCase().includes(s)
      if (!textMatch && (opts.searchIn === 'text' || !(x.fp.startsWith(s!) || opts.searchFps?.has(x.fp)))) continue
      const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
      out.push({
        fingerprint: x.fp as string, project: x.project as string, text: m?.text ?? '', sample: m?.sample ?? '', params: m?.params ? safeJson(m.params) : null, datasets: String(x.datasets ?? '').split(',').filter(Boolean).sort(),
        count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum),
        avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss), cacheHits: x.hit as number, cacheMisses: x.miss as number, uncached: x.bypass as number,
        firstSeen: m ? new Date(m.first_seen).toISOString() : null, lastSeen: m ? new Date(m.last_seen).toISOString() : null,
        actors: m?.actors ?? 0,
        ...(s ? { textMatch } : {}),
      })
    }
    return out
  }

  /** The text, times and number of callers of the queries in `rows`, by project and fingerprint. */
  async #queryNames(rows: { project: string; fp: string }[]) {
    const out = new Map<string, { text: string; sample: string; params: string | null; first_seen: number; last_seen: number; actors: number }>()
    const byProject = new Map<string, string[]>()
    for (const x of rows) { const l = byProject.get(x.project); if (l) l.push(x.fp); else byProject.set(x.project, [x.fp]) }
    for (const [project, fps] of byProject) {
      for (let i = 0; i < fps.length; i += 500) {
        const part = fps.slice(i, i + 500), list = inList('fp', part)
        for (const m of await this.q.prepare(`SELECT fp, text, sample, params, first_seen, last_seen FROM queries WHERE project = ? AND ${list}`).all(project, ...part) as any[]) out.set(project + SEP + m.fp, { ...m, actors: 0 })
        for (const c of await this.q.prepare(`SELECT fp, count(*) c FROM query_callers WHERE project = ? AND ${list} GROUP BY fp`).all(project, ...part) as any[]) { const m = out.get(project + SEP + c.fp); if (m) m.actors = c.c }
      }
    }
    return out
  }

  async querySeries(f: Filter, r: Range, fp: string, step: number, table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const rows = await this.q.prepare(`SELECT (bucket / ${step}) * ${step} t, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(errors) errors, sum(hit) hit, sum(miss) miss, ${this.q.histSum} hist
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
  async queryStat(f: Filter, r: Range, fp: string, table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const x = await this.q.prepare(`SELECT count(DISTINCT project) projects, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, sum(bypass) bypass, sum(errors) errors, ${this.q.histSum} hist,
      ${this.q.list('dataset')} datasets, ${this.q.list('project')} project_ids FROM query_${table} WHERE ${w.sql} AND fp = ?`).get(...w.args, fp) as any
    if (!x?.n) return null
    const ids = String(x.project_ids ?? '').split(',').sort()
    const meta = await this.q.prepare(`SELECT project, text, sample, params, first_seen, last_seen FROM queries WHERE fp = ? AND project IN (${ids.map(() => '?').join(',')}) ORDER BY last_seen DESC, project LIMIT 1`).get(fp, ...ids) as any
    const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
    return {
      fingerprint: fp, project: (meta?.project ?? ids[0]) as string, projects: ids, text: (meta?.text ?? '') as string, sample: (meta?.sample ?? '') as string, params: meta?.params ? safeJson(meta.params) : null,
      datasets: String(x.datasets ?? '').split(',').filter(Boolean).sort(), count: x.n as number, errors: x.errors as number, errorRate: ratio(x.errors, x.n) ?? 0,
      avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum), avgBytes: Math.round(x.bytes / x.n),
      cacheHitRatio: ratio(x.hit, x.hit + x.miss), cacheHits: x.hit as number, cacheMisses: x.miss as number, uncached: x.bypass as number,
      firstSeen: meta ? new Date(meta.first_seen).toISOString() : null, lastSeen: meta ? new Date(meta.last_seen).toISOString() : null,
    }
  }

  /** Total query time (ms) of every fingerprint in a range: the base of "share of query time". */
  async queryTotalMs(f: Filter, r: Range, table: StatsTable = 'hour'): Promise<number> {
    const w = this.#where(f, r, { dataset: true })
    return (await this.q.prepare(`SELECT coalesce(sum(ms_sum), 0) ms FROM query_${table} WHERE ${w.sql}`).get(...w.args) as { ms: number }).ms
  }

  /** One query's runs by dataset or by project. */
  async queryBreakdown(f: Filter, r: Range, fp: string, by: 'dataset' | 'project', table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const rows = await this.q.prepare(`SELECT ${by} k, sum(n) n, sum(ms_sum) ms_sum, sum(errors) errors, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, ${this.q.histSum} hist
      FROM query_${table} WHERE ${w.sql} AND fp = ? GROUP BY ${by} ORDER BY n DESC, k LIMIT 50`).all(...w.args, fp) as any[]
    return rows.map((x) => {
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      return { key: x.k as string, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), p50, p95, avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /** Who ran one query in a range (hourly rows), most runs first; empty for hours recorded before 0.31. */
  async queryActorsIn(f: Filter, r: Range, fp: string, limit = 50) {
    const w = this.#where(f, hourRange(r), { dataset: true })
    const rows = await this.q.prepare(`SELECT caller, max(kind) kind, max(label) label, sum(n) n, sum(ms_sum) ms_sum, sum(errors) errors, max(bucket) last FROM query_caller_hour WHERE ${w.sql} AND fp = ?
      GROUP BY caller ORDER BY n DESC, caller LIMIT ?`).all(...w.args, fp, limit) as any[]
    return rows.map((x) => ({ ...actorOf(x.caller, x.kind), label: x.label as string | null, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), lastSeen: new Date(x.last * 1000).toISOString() }))
  }

  /** One query's errors in a range by code, with the latest message and hint. */
  async queryErrors(f: Filter, r: Range, fp: string) {
    const w = this.#where(f, hourRange(r), { dataset: true })
    const rows = await this.q.prepare(`SELECT code, sum(n) n, max(last) last FROM query_error_hour WHERE ${w.sql} AND fp = ? GROUP BY code ORDER BY n DESC, code LIMIT 20`).all(...w.args, fp) as any[]
    const latest = this.q.prepare(`SELECT status, message, hint FROM query_error_hour WHERE ${w.sql} AND fp = ? AND code = ? ORDER BY last DESC, bucket DESC, dataset, project LIMIT 1`)
    const out = []
    for (const x of rows) {
      const l = await latest.get(...w.args, fp, x.code) as any
      out.push({ code: x.code as string, status: (l?.status ?? null) as number | null, message: (l?.message ?? null) as string | null, hint: (l?.hint ?? null) as string | null, count: x.n as number, lastSeen: new Date(x.last).toISOString() })
    }
    return out
  }

  /** Status, size and cache of one query's runs in the (sampled) request log of a range. */
  async queryRuns(f: Filter, r: Range, fp: string, limit = 20_000) {
    const w: string[] = ['fp = ?', 'ts >= ?', 'ts < ?']
    const a: (string | number)[] = [fp, r.from, r.to]
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(inList('dataset', f.scope)); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    return await this.q.prepare(`SELECT status, bytes, cache FROM requests WHERE ${w.join(' AND ')} ORDER BY ts DESC, id DESC LIMIT ?`).all(...a, limit) as { status: number; bytes: number | null; cache: string | null }[]
  }

  async queryActors(project: string | null, fp: string) {
    const rows = await this.q.prepare(`SELECT caller, max(kind) kind, max(label) label, sum(n) n, sum(ms_sum) ms_sum, max(last_seen) last FROM query_callers WHERE fp = ?${project !== null ? ' AND project = ?' : ''}
      GROUP BY caller ORDER BY n DESC, caller LIMIT 50`).all(...(project !== null ? [fp, project] : [fp])) as any[]
    return rows.map((x) => ({ ...actorOf(x.caller, x.kind), label: x.label as string | null, count: x.n as number, avgMs: round(x.ms_sum / x.n), lastSeen: new Date(x.last).toISOString() }))
  }

  /** WHERE clause of the request log for a filter (shared by the list, one request's neighbours and exports). */
  /** TES-517 (B17): the reader's scope, the period and the filters of the one grammar; nothing of the request log's own. */
  #requestWhere(f: Filter, q: RequestQuery) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(inList('dataset', f.scope)); a.push(...f.scope) }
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

  async requests(f: Filter, q: RequestQuery & { limit: number; before?: number; after?: number }) {
    const { w, a } = this.#requestWhere(f, q)
    if (q.before) { w.push('id < ?'); a.push(q.before) }
    if (q.after) { w.push('id > ?'); a.push(q.after) }
    const order = q.after ? 'id ASC' : 'id DESC'
    const rows = await this.q.prepare(`SELECT * FROM requests ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`).all(...a, q.limit) as any[]
    if (q.after) rows.reverse()
    return rows.map((x) => requestRow(x, false))
  }

  /**
   * TES-362: one page of the request log with the total. `after` (newer than an id, oldest first, then returned newest
   * first) is for tailing; `before` pages backwards by id. Sorts: time, ms, bytes, status.
   */
  async requestsPage(f: Filter, q: RequestQuery, p: { offset: number; pageSize: number; sort: string; order: 'asc' | 'desc'; before?: number; after?: number }) {
    const { w, a } = this.#requestWhere(f, q)
    const where = w.length ? 'WHERE ' + w.join(' AND ') : ''
    const total = (await this.q.prepare(`SELECT count(*) c FROM requests ${where}`).get(...a) as { c: number }).c
    const w2 = [...w], a2 = [...a]
    if (p.before) { w2.push('id < ?'); a2.push(p.before) }
    if (p.after) { w2.push('id > ?'); a2.push(p.after) }
    const col = REQUEST_SORT[p.sort] ?? 'id'
    const order = p.after ? 'id ASC' : `${col} ${p.order === 'asc' ? 'ASC' : 'DESC'}${col === 'id' ? '' : col === 'bytes' ? ` NULLS ${p.order === 'asc' ? 'FIRST' : 'LAST'}, id ${p.order === 'asc' ? 'ASC' : 'DESC'}` : `, id ${p.order === 'asc' ? 'ASC' : 'DESC'}`}`
    const rows = await this.q.prepare(`SELECT * FROM requests ${w2.length ? 'WHERE ' + w2.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...a2, p.pageSize, p.after || p.before ? 0 : p.offset) as any[]
    if (p.after) rows.reverse()
    return { items: rows.map((x) => requestRow(x, false)), total }
  }

  /** TES-363: the request log rows of one query fingerprint grouped by a column (query detail: sources). */
  async requestBreakdown(f: Filter, r: Range, by: 'route' | 'origin' | 'client' | 'tag' | 'source', fp: string, limit = 20) {
    const { w, a } = this.#requestWhere(f, { since: r.from, until: r.to, fingerprint: fp })
    const rows = await this.q.prepare(`SELECT coalesce(${by}, '') k, count(*) n, sum(CASE WHEN status >= 400 THEN 1 ELSE 0 END) errors, avg(ms) ms FROM requests WHERE ${w.join(' AND ')}
      GROUP BY k ORDER BY n DESC, k LIMIT ?`).all(...a, limit) as any[]
    return rows.map((x) => ({ key: (x.k as string) || null, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms) }))
  }

  /** TES-363: fingerprints of the queries run by requests that match the dimension filters (queries list filters). */
  async fingerprintsMatching(f: Filter, r: Range): Promise<Set<string>> {
    const { w, a } = this.#requestWhere(f, { since: r.from, until: r.to })
    w.push('fp IS NOT NULL')
    return new Set((await this.q.prepare(`SELECT DISTINCT fp FROM requests WHERE ${w.join(' AND ')}`).all(...a) as { fp: string }[]).map((x) => x.fp))
  }

  /** The oldest request of the log in a scope (approximate reports for ranges that reach past the retention). */
  async oldestRequest(project: string | null): Promise<number | null> {
    const x = await this.q.prepare(`SELECT min(ts) t FROM requests${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { t: number | null }
    return x.t
  }

  /** TES-357: one request of the log (within the reader's project and dataset scope), with every stored field. */
  async request(f: Filter, id: number) {
    const { w, a } = this.#requestWhere(f, {})
    const x = await this.q.prepare(`SELECT * FROM requests WHERE id = ?${w.length ? ' AND ' + w.join(' AND ') : ''}`).get(id, ...a) as any
    return x ? requestRow(x, true) : null
  }

  /** TES-357: the ids of the next newer and next older request under a filter (prev / next on the detail page). */
  async neighbours(f: Filter, q: RequestQuery, id: number): Promise<{ newer: number | null; older: number | null }> {
    const { w, a } = this.#requestWhere(f, q)
    const where = w.length ? ' AND ' + w.join(' AND ') : ''
    const newer = await this.q.prepare(`SELECT id FROM requests WHERE id > ?${where} ORDER BY id ASC LIMIT 1`).get(id, ...a) as { id: number } | undefined
    const older = await this.q.prepare(`SELECT id FROM requests WHERE id < ?${where} ORDER BY id DESC LIMIT 1`).get(id, ...a) as { id: number } | undefined
    return { newer: newer?.id ?? null, older: older?.id ?? null }
  }

  /** TES-357: requests related to one: the same request id, and the same actor within 5 minutes either side. */
  async related(f: Filter, row: { id: number; time: string; requestId: string | null; actor: string | null; ip: string | null; userAgent: string | null }) {
    const { w, a } = this.#requestWhere(f, {})
    const where = w.length ? ' AND ' + w.join(' AND ') : ''
    const sameRequestId = row.requestId
      ? (await this.q.prepare(`SELECT * FROM requests WHERE rid = ? AND id != ?${where} ORDER BY id DESC LIMIT 20`).all(row.requestId, row.id, ...a) as any[]).map((x) => requestRow(x, false))
      : []
    const ts = Date.parse(row.time)
    let sameActor: RequestRow[] = []
    const who = row.actor ? { sql: 'actor = ?', args: [row.actor] } : row.ip ? { sql: "actor IS NULL AND ip = ? AND coalesce(ua, '') = ?", args: [row.ip, row.userAgent ?? ''] } : null
    if (who) {
      sameActor = (await this.q.prepare(`SELECT * FROM requests WHERE ${who.sql} AND ts >= ? AND ts <= ? AND id != ?${where} ORDER BY id DESC LIMIT 30`)
        .all(...who.args, ts - 300_000, ts + 300_000, row.id, ...a) as any[]).map((x) => requestRow(x, false))
    }
    return { sameRequestId, sameActor }
  }

  /** TES-357: the stored text and sample of a query fingerprint (a request's Query section when its text was not logged). */
  async queryText(project: string, fp: string): Promise<{ text: string; sample: string } | null> {
    return (await this.q.prepare('SELECT text, sample FROM queries WHERE project = ? AND fp = ?').get(project, fp) as { text: string; sample: string } | undefined) ?? null
  }

  /**
   * MCP tool calls in a range per tool, credential and outcome, and per `step` (UTC buckets) and outcome. TES-508: from
   * the day and month rows where whole ones fit (the series: day rows when the step is whole days). A credential's
   * kind and label are the greatest stored (one per credential, unless its label changed in the range).
   */
  async mcp(f: Filter, r: Range, step: number) {
    const w = await this.#from('mcp_hour', f, r, this.#filters(f, {}))
    const all = await this.q.prepare(`SELECT tool, credential, max(cred_kind) cred_kind, max(label) label, outcome, sum(n) n, sum(ms_sum) ms_sum FROM ${w.sql} GROUP BY tool, credential, outcome ORDER BY n DESC, tool, credential, outcome`).all(...w.args) as any[]
    const s = await this.#from('mcp_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    const series = await this.q.prepare(`SELECT (bucket / ${step}) * ${step} t, outcome, sum(n) n FROM ${s.sql} GROUP BY t, outcome ORDER BY t`).all(...s.args) as any[]
    return { all, series }
  }

  /** TES-362: MCP calls per bucket, tool, credential and outcome (the agent series under a tool or caller filter). */
  async mcpByBucket(f: Filter, r: Range, step: number) {
    const w = await this.#from('mcp_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    return await this.q.prepare(`SELECT (bucket / ${step}) * ${step} t, tool, credential, outcome, sum(n) n FROM ${w.sql} GROUP BY t, tool, credential, outcome`).all(...w.args) as { t: number; tool: string; credential: string; outcome: string; n: number }[]
  }

  async firewall(f: Filter, r: Range) {
    const w = await this.#from('firewall_hour', f, r, this.#filters(f, {}))
    return await this.q.prepare(`SELECT source, action, rule, sum(n) n FROM ${w.sql} GROUP BY source, action, rule ORDER BY n DESC, source, action, rule`).all(...w.args) as { source: string; action: string; rule: string; n: number }[]
  }

  async firewallSeries(f: Filter, r: Range, step: number) {
    const w = await this.#from('firewall_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    return await this.q.prepare(`SELECT (bucket / ${step}) * ${step} t, source, action, sum(n) n FROM ${w.sql} GROUP BY t, source, action`).all(...w.args) as { t: number; source: string; action: string; n: number }[]
  }

  /** Rows stored per table (Studio settings: storage use). */
  async sizes(project: string | null) {
    const out: Record<string, number> = {}
    // Every table purge() deletes from: the storage panel, the erase dry run and its audit entry count what is erased.
    for (const t of PROJECT_TABLES) {
      out[t] = (await this.q.prepare(`SELECT count(*) c FROM ${t}${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { c: number }).c
    }
    const oldest = await this.q.prepare(`SELECT min(ts) t FROM requests${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { t: number | null }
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
    if (f.scope) { w.push(inList('dataset', f.scope)); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    if (f.group) { w.push('grp = ?'); a.push(f.group) }
    if (f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    let dims = f.dims ?? {}
    if (skipDim) { dims = { ...dims }; delete (dims as Record<string, unknown>)[skipDim] }
    const d = dimSql(dims, CUBE_COLS, false)
    w.push(...d.w); a.push(...d.a)
    return { w, a }
  }

  async cubeTotals(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour'): Promise<Totals> {
    const src = await this.#from(table, f, r, this.#cubeFilters(f), 'month', CUBE_METRIC_COLUMNS)
    return totalsOf(await this.q.prepare(`SELECT ${cubeMetrics(this.q)} FROM ${src.sql}`).get(...src.args))
  }

  /** Points of a series; `off` aligns day buckets to midnight in the reader's time zone (seconds east of UTC). */
  async cubeSeries(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', step: number, off = 0) {
    const w = await this.#from(table, f, r, this.#cubeFilters(f), seriesTiers(step, off), ['bucket', ...CUBE_METRIC_COLUMNS])
    const rows = await this.q.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, ${cubeMetrics(this.q)} FROM ${w.sql} GROUP BY t ORDER BY t`).all(...w.args) as any[]
    return fillSeries(rows, r, step, off)
  }

  /**
   * Rows grouped by one or more columns (explore tables, facets, breakdowns), most requests first. `types` rows are
   * split per type (a request that touched two types counts for both).
   */
  async cubeGroup(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', by: CubeDim[] | ['project', ...CubeDim[]], opts: { skipDim?: string; limit?: number } = {}): Promise<CubeRow[]> {
    const src = await this.#from(table, f, r, this.#cubeFilters(f, opts.skipDim), 'month', [...new Set([...by, ...CUBE_METRIC_COLUMNS])])
    const cols = by.join(', ')
    const rows = await this.q.prepare(`SELECT ${cols}, ${cubeMetrics(this.q)} FROM ${src.sql} GROUP BY ${cols} ORDER BY n DESC, ${cols}${opts.limit && !by.includes('types' as never) ? ` LIMIT ${Math.floor(opts.limit)}` : ''}`).all(...src.args) as any[]
    return groupedRows(rows, by, opts.limit)
  }

  /**
   * TES-508: `cubeGroup` by each of several single dimensions (the overview's top lists), from one grouping by all of
   * them: the rows are read once, and each list is summed from the distinct combinations, with the same numbers,
   * histograms and order as one grouping per dimension.
   */
  async cubeGroupEach(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', dims: { dim: CubeDim; limit?: number }[]): Promise<CubeRow[][]> {
    const by = [...new Set(dims.map((d) => d.dim))]
    const src = await this.#from(table, f, r, this.#cubeFilters(f), 'month', [...new Set([...by, ...CUBE_METRIC_COLUMNS])])
    const combos = await this.q.prepare(`SELECT ${by.join(', ')}, ${cubeMetrics(this.q)} FROM ${src.sql} GROUP BY ${by.join(', ')}`).all(...src.args) as any[]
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
  async cubeGroupSeries(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', by: CubeDim[] | ['project', ...CubeDim[]], step: number, off = 0): Promise<(CubeRow & { t: number })[]> {
    const w = await this.#from(table, f, r, this.#cubeFilters(f), seriesTiers(step, off), [...new Set(['bucket', ...by, ...CUBE_METRIC_COLUMNS])])
    const cols = by.join(', ')
    const rows = await this.q.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, ${cols}, ${cubeMetrics(this.q)} FROM ${w.sql} GROUP BY t, ${cols}`).all(...w.args) as any[]
    return splitTypes(rows, ['t', ...by]) as (CubeRow & { t: number })[]
  }

  /** Distinct values of the capped dimensions in one project hour (the collector's cardinality caps after a restart). At once on SQLite. */
  cubeValues(project: string, bucket: number): Awaitable<HourNames> {
    const dims = ['origin', 'client', 'tag', 'caller', 'types'] as const
    const sql = dims.map((d) => `SELECT '${d}' AS d, v FROM (SELECT DISTINCT ${d} AS v FROM dim_hour WHERE project = ? AND bucket = ? LIMIT 400)`).join(' UNION ALL ')
    return then(this.q.prepare(sql).all(...dims.flatMap(() => [project, bucket])) as Awaitable<{ d: keyof HourNames; v: string }[]>, (rows) => {
      const out: HourNames = { origin: new Set(), client: new Set(), tag: new Set(), caller: new Set(), types: new Set() }
      for (const r of rows) out[r.d].add(r.v)
      return out
    })
  }

  /** Labels of actors (facets, explore). */
  async actorLabels(project: string | null, ids: string[]): Promise<Map<string, { kind: string | null; label: string | null }>> {
    const out = new Map<string, { kind: string | null; label: string | null }>()
    if (!ids.length) return out
    const rows = await this.q.prepare(`SELECT value, max(kind) kind, max(label) label FROM dim_labels WHERE dim = 'caller' AND value IN (${ids.map(() => '?').join(',')})${project !== null ? ' AND project = ?' : ''} GROUP BY value`)
      .all(...ids, ...(project !== null ? [project] : [])) as any[]
    for (const x of rows) out.set(x.value, { kind: x.kind, label: x.label })
    return out
  }

  // ---------------------------------------------------------------------------------------------- usage (TES-363)
  /** Per month (in a zone, via `monthOf`): requests by source, cached, bytes; from the filterable rollups. */
  async usageRows(f: Filter, r: Range) {
    const w = this.#cubeWhere(f, r)
    return await this.q.prepare(`SELECT (bucket / 3600) * 3600 h, source, sum(n) n, sum(bytes) bytes, sum(CASE WHEN cache = 'hit' OR status = 304 THEN n ELSE 0 END) cached
      FROM dim_hour WHERE ${w.sql} GROUP BY h, source`).all(...w.args) as { h: number; source: string; n: number; bytes: number; cached: number }[]
  }
  /** Per hour totals from the 0.31 rollups (months before the filterable rollups existed). */
  async usageLegacyRows(f: Filter, r: Range) {
    const w = this.#where(f, r)
    return await this.q.prepare(`SELECT bucket h, sum(n) n, sum(bytes) bytes, sum(hit) + sum(nm) cached FROM rollup_hour WHERE ${w.sql} GROUP BY h`).all(...w.args) as { h: number; n: number; bytes: number; cached: number }[]
  }
  async usageMcpRows(f: Filter, r: Range) {
    const w = this.#where(f, r, {})
    return await this.q.prepare(`SELECT bucket h, sum(n) n FROM mcp_hour WHERE ${w.sql} GROUP BY h`).all(...w.args) as { h: number; n: number }[]
  }
  async hasContentDay(project: string, day: string): Promise<boolean> { return !!await this.q.prepare('SELECT 1 FROM content_daily WHERE project = ? AND day = ? LIMIT 1').get(project, day) }
  /** Content snapshots of one project (or of every project) from `fromDay` on, oldest first. */
  async contentDays(project: string | null, fromDay: string) {
    return await this.q.prepare(`SELECT project, day, dataset, documents, assets, asset_bytes FROM content_daily WHERE day >= ?${project !== null ? ' AND project = ?' : ''} ORDER BY day, project, dataset`)
      .all(fromDay, ...(project !== null ? [project] : [])) as { project: string; day: string; dataset: string; documents: number; assets: number; asset_bytes: number }[]
  }

  // ---------------------------------------------------------------------------------------------- alerts (WS-A)
  async alertStates(project: string | null): Promise<AlertStateRow[]> {
    return (project === null ? await this.q.prepare('SELECT * FROM alert_state').all() : await this.q.prepare('SELECT * FROM alert_state WHERE project = ?').all(project)) as unknown as AlertStateRow[]
  }
  async alertEvents(project: string | null, opts: { since?: number; limit?: number } = {}): Promise<AlertEventRow[]> {
    const w: string[] = [], a: (string | number)[] = []
    if (project !== null) { w.push('project = ?'); a.push(project) }
    if (opts.since) { w.push('ts >= ?'); a.push(opts.since) }
    return await this.q.prepare(`SELECT * FROM alert_events ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...a, opts.limit ?? 50) as unknown as AlertEventRow[]
  }
}

/** The columns CUBE_METRICS reads (TES-508: the parts of a read over day and month rows carry only these and the groups). */
const CUBE_METRIC_COLUMNS = ['n', 'status', 'ms_sum', 'ms_max', 'bytes', 'cache', 'fw', 'hist']
/** TES-362: the metrics of rollup-shaped rows from the filterable rollups (status classes, cache and firewall from the dimension columns). */
const cubeMetrics = (q: Query) => `sum(n) n, sum(CASE WHEN status < 300 THEN n ELSE 0 END) s2, sum(CASE WHEN status >= 300 AND status < 400 THEN n ELSE 0 END) s3,
  sum(CASE WHEN status >= 400 AND status < 500 THEN n ELSE 0 END) s4, sum(CASE WHEN status >= 500 THEN n ELSE 0 END) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes,
  sum(CASE WHEN cache = 'hit' THEN n ELSE 0 END) hit, sum(CASE WHEN cache = 'miss' THEN n ELSE 0 END) miss, sum(CASE WHEN status = 304 THEN n ELSE 0 END) nm,
  sum(CASE WHEN fw = 'block' THEN n ELSE 0 END) fw_block, sum(CASE WHEN fw = 'rate_limit' THEN n ELSE 0 END) fw_limit, sum(CASE WHEN fw = 'log' THEN n ELSE 0 END) fw_log, ${q.histSum} hist`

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