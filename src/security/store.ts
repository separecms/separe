// TES-767: persistence of the security log, the `security_events` table (migration 045) in the admin database, SQLite
// or Postgres (one SQL text in the SQLite dialect). Every read narrows by time first (`ts`, indexed newest first), so
// lists, summaries and per-client counts read only the rows of their period; per-client and per-account counts use
// the `ip_hex` and `identifier` indexes. Measured with 100,000 events: test/security-log.test.ts (perf note there).
import type { DatabaseSync } from 'node:sqlite'
import { stmt, tx } from '../store/sqlite/db.ts'
import { parseJsonColumn } from '../lib/json.ts'
import { securityDimSql, type SecurityDims } from './filters.ts'

type Row = Record<string, any>

/** A row as the log writes it (before it has an id when it is new). */
export interface SecurityRow {
  id: string; ts: string; lastTs: string; count: number; kind: string; action: string; hit: string
  result?: string | null; method?: string | null; factor?: string | null; userId?: string | null; identifier?: string | null
  ip?: string | null; ipHex?: string | null; country?: string | null; userAgent?: string | null; uaClass?: string | null
  httpMethod?: string | null; path?: string | null; status?: number | null; rule?: string | null; scope?: string | null
  requestId?: string | null; sessionId?: string | null; auditId?: string | null; details?: Record<string, unknown> | null
}

/** A stored event in the shape of the API (without the reading of its user agent and the sentence: src/security/view.ts). */
export interface StoredEvent {
  id: string; time: string; lastTime: string; count: number; kind: string; action: string; hit: string; result: string | null; method: string | null; factor: string | null
  userId: string | null; account: string | null; ip: string | null; country: string | null; userAgent: string | null; uaClass: string | null
  httpMethod: string | null; path: string | null; status: number | null; rule: string | null; scope: string | null; requestId: string | null; sessionId: string | null; auditId: string | null
  details: Record<string, unknown> | null
}

export const toStored = (r: Row): StoredEvent => ({
  id: r.id, time: r.ts, lastTime: r.last_ts, count: Number(r.count ?? 1), kind: r.kind, action: r.action, hit: r.hit, result: r.result ?? null, method: r.method ?? null, factor: r.factor ?? null,
  userId: r.user_id ?? null, account: r.identifier ?? null, ip: r.ip ?? null, country: r.country ?? null, userAgent: r.user_agent ?? null, uaClass: r.ua_class ?? null,
  httpMethod: r.http_method ?? null, path: r.path ?? null, status: r.status === null || r.status === undefined ? null : Number(r.status), rule: r.rule ?? null, scope: r.scope ?? null,
  requestId: r.request_id ?? null, sessionId: r.session_id ?? null, auditId: r.audit_id ?? null, details: parseJsonColumn<Record<string, unknown> | null>(r.details, null),
})
/** The API shape back to a row (tests, the demo seed). */
export const toRow = (e: StoredEvent & { ipHex?: string | null }): SecurityRow => ({
  id: e.id, ts: e.time, lastTs: e.lastTime, count: e.count, kind: e.kind, action: e.action, hit: e.hit, result: e.result, method: e.method, factor: e.factor, userId: e.userId, identifier: e.account,
  ip: e.ip, ipHex: e.ipHex ?? null, country: e.country, userAgent: e.userAgent, uaClass: e.uaClass, httpMethod: e.httpMethod, path: e.path, status: e.status, rule: e.rule, scope: e.scope,
  requestId: e.requestId, sessionId: e.sessionId, auditId: e.auditId, details: e.details,
})

/** What a read covers: kinds (none: every kind), the filters and the period (ISO times; null = open). */
export interface SecurityQuery { kinds?: readonly string[]; dims?: SecurityDims; from?: string | null; to?: string | null }

const list = (n: number) => Array.from({ length: n }, () => '?').join(',')

/** A bucket of the timeline: ts text cut to the minute, ten minutes, the hour or the day (the same in both engines). */
const BUCKET: Record<number, (col: string) => string> = {
  60: (c) => `substr(${c}, 1, 16)`,
  600: (c) => `substr(${c}, 1, 15)`,
  3600: (c) => `substr(${c}, 1, 13)`,
  86400: (c) => `substr(${c}, 1, 10)`,
}
export const BUCKET_STEPS = Object.keys(BUCKET).map(Number)

/** Failed sign-ins of a window (folded rows count with their count). */
export interface Failures { failures: number; accounts: number; addresses: number }
const FAILED_SIGN_IN = "kind = 'sign_in' AND action = 'auth.login_failed'"
const FAILURES = 'SUM(count) AS failures, COUNT(DISTINCT identifier) AS accounts, COUNT(DISTINCT ip) AS addresses'
const toFailures = (r: Row | undefined): Failures => ({ failures: Number(r?.failures ?? 0), accounts: Number(r?.accounts ?? 0), addresses: Number(r?.addresses ?? 0) })

export class SecurityStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #get(sql: string, ...p: unknown[]): Row | undefined { return stmt(this.db, sql).get(...(p as never[])) as Row | undefined }
  #all(sql: string, ...p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }

  // ---------------------------------------------------------------------------------------------- writes
  /** New rows and bumps of folded rows, in one transaction. */
  write(rows: SecurityRow[], bumps: { id: string; n: number; lastTs: string }[]) {
    if (!rows.length && !bumps.length) return
    const ins = stmt(this.db, `INSERT INTO security_events (id, ts, last_ts, count, kind, action, hit, result, method, factor, user_id, identifier, ip, ip_hex, country, user_agent, ua_class,
      http_method, path, status, rule, scope, request_id, session_id, audit_id, details) VALUES (${list(26)})`)
    const bump = stmt(this.db, 'UPDATE security_events SET count = count + ?, last_ts = ? WHERE id = ?')
    tx(this.db, () => {
      for (const r of rows) {
        ins.run(r.id, r.ts, r.lastTs, r.count, r.kind, r.action, r.hit, r.result ?? null, r.method ?? null, r.factor ?? null, r.userId ?? null, r.identifier ?? null, r.ip ?? null, r.ipHex ?? null,
          r.country ?? null, r.userAgent?.slice(0, 500) ?? null, r.uaClass ?? null, r.httpMethod ?? null, r.path?.slice(0, 500) ?? null, r.status ?? null, r.rule ?? null, r.scope ?? null,
          r.requestId ?? null, r.sessionId ?? null, r.auditId ?? null, r.details && Object.keys(r.details).length ? JSON.stringify(r.details) : null)
      }
      for (const b of bumps) bump.run(b.n, b.lastTs, b.id)
    })
  }

  /** Delete events older than a time (the hourly retention job). Returns how many. */
  deleteBefore(cutoff: string): number {
    return Number(stmt(this.db, 'DELETE FROM security_events WHERE ts < ?').run(cutoff).changes)
  }

  // ---------------------------------------------------------------------------------------------- accounts and failures
  /** The accounts of these addresses (lower case), by address. */
  userIds(emails: string[]): Map<string, string> {
    const out = new Map<string, string>()
    for (let i = 0; i < emails.length; i += 500) {
      const part = emails.slice(i, i + 500)
      for (const r of this.#all(`SELECT id, email FROM users WHERE email IN (${list(part.length)})`, ...part)) out.set(String(r.email).toLowerCase(), r.id)
    }
    return out
  }

  /** The failed sign-ins of the whole server since a time: how many, against how many accounts, from how many addresses. */
  failures(since: string): Failures {
    return toFailures(this.#get(`SELECT ${FAILURES} FROM security_events WHERE ${FAILED_SIGN_IN} AND ts >= ?`, since))
  }

  /** The same for some accounts, only those with at least `min` failures. */
  failuresOf(userIds: string[], since: string, min: number): (Failures & { userId: string })[] {
    if (!userIds.length) return []
    return this.#all(`SELECT user_id, ${FAILURES} FROM security_events WHERE user_id IN (${list(userIds.length)}) AND ts >= ? AND ${FAILED_SIGN_IN} GROUP BY user_id HAVING SUM(count) >= ? ORDER BY failures DESC, user_id`,
      ...userIds, since, min).map((r) => ({ userId: r.user_id, ...toFailures(r) }))
  }

  /**
   * The sign-ins and failed attempts of an organization's members (src/security/organization.ts): only events of a
   * current member, and only since they joined. The join is the limit: no filter can widen it.
   */
  memberSignIns(organizationId: string, q: { from: string; to: string | null; userId?: string | null; failed?: boolean }, p: { offset: number; pageSize: number; order: 'asc' | 'desc' }): { events: StoredEvent[]; total: number } {
    const w = ["e.kind = 'sign_in'", "e.action IN ('auth.login', 'auth.login_failed')", 'e.ts >= m.created_at', 'e.ts >= ?'], a: unknown[] = [organizationId, q.from]
    if (q.to) { w.push('e.ts < ?'); a.push(q.to) }
    if (q.userId) { w.push('e.user_id = ?'); a.push(q.userId) }
    if (q.failed) w.push("e.action = 'auth.login_failed'")
    const sql = `FROM security_events e JOIN organization_members m ON m.user_id = e.user_id AND m.organization_id = ? WHERE ${w.join(' AND ')}`
    const dir = p.order === 'asc' ? 'ASC' : 'DESC'
    const total = Number(this.#get(`SELECT COUNT(*) AS n ${sql}`, ...a)?.n ?? 0)
    return { events: this.#all(`SELECT e.* ${sql} ORDER BY e.ts ${dir}, e.id ${dir} LIMIT ? OFFSET ?`, ...a, p.pageSize, p.offset).map(toStored), total }
  }

  // ---------------------------------------------------------------------------------------------- reads
  where(q: SecurityQuery): { sql: string; a: unknown[] } {
    const w: string[] = [], a: unknown[] = []
    if (q.from) { w.push('ts >= ?'); a.push(q.from) }
    if (q.to) { w.push('ts < ?'); a.push(q.to) }
    if (q.kinds?.length) { w.push(q.kinds.length === 1 ? 'kind = ?' : `kind IN (${list(q.kinds.length)})`); a.push(...q.kinds) }
    if (q.dims) { const d = securityDimSql(q.dims); w.push(...d.w); a.push(...d.a) }
    return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', a }
  }

  /** One page, newest first, and the number of matching rows. */
  page(q: SecurityQuery, p: { offset: number; pageSize: number; order?: 'asc' | 'desc' }): { events: StoredEvent[]; total: number } {
    const { sql, a } = this.where(q)
    const dir = p.order === 'asc' ? 'ASC' : 'DESC'
    const total = Number(this.#get(`SELECT COUNT(*) AS n FROM security_events ${sql}`, ...a)?.n ?? 0)
    const rows = this.#all(`SELECT * FROM security_events ${sql} ORDER BY ts ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...a, p.pageSize, p.offset)
    return { events: rows.map(toStored), total }
  }

  /** Events after a cursor, oldest first (a live stream's backlog). */
  after(q: SecurityQuery, cursor: { ts: string; id: string }, limit: number): StoredEvent[] {
    const { sql, a } = this.where(q)
    return this.#all(`SELECT * FROM security_events ${sql ? `${sql} AND` : 'WHERE'} (ts > ? OR (ts = ? AND id > ?)) ORDER BY ts ASC, id ASC LIMIT ?`, ...a, cursor.ts, cursor.ts, cursor.id, limit).map(toStored)
  }

  get(id: string): StoredEvent | null { const r = this.#get('SELECT * FROM security_events WHERE id = ?', id); return r ? toStored(r) : null }

  /** Every matching event, newest first, in batches (exports; keyset paging keeps memory flat). */
  *iterate(q: SecurityQuery, batch = 500): Generator<StoredEvent> {
    const { sql, a } = this.where(q)
    let last: { ts: string; id: string } | null = null
    for (;;) {
      const key: string = last ? `${sql ? `${sql} AND` : 'WHERE'} (ts < ? OR (ts = ? AND id < ?))` : sql
      const rows: Row[] = this.#all(`SELECT * FROM security_events ${key} ORDER BY ts DESC, id DESC LIMIT ?`, ...a, ...(last ? [last.ts, last.ts, last.id] : []), batch)
      for (const r of rows) yield toStored(r)
      if (rows.length < batch) return
      last = { ts: rows[rows.length - 1].ts, id: rows[rows.length - 1].id }
    }
  }

  /** The top values of columns (occurrences, folded rows counted with their count), most first. */
  top(q: SecurityQuery, cols: { name: string; col: string; label?: string }[], limit = 10): Record<string, { value: string | null; label?: string | null; count: number }[]> {
    const { sql, a } = this.where(q)
    const out: Record<string, { value: string | null; label?: string | null; count: number }[]> = {}
    for (const c of cols) {
      out[c.name] = this.#all(`SELECT ${c.col} AS v${c.label ? `, MAX(${c.label}) AS l` : ''}, SUM(count) AS n FROM security_events ${sql ? `${sql} AND` : 'WHERE'} ${c.col} IS NOT NULL GROUP BY ${c.col} ORDER BY n DESC, v ASC LIMIT ?`, ...a, limit)
        .map((r) => ({ value: r.v ?? null, ...(c.label ? { label: r.l ?? null } : {}), count: Number(r.n) }))
    }
    return out
  }

  /** Occurrences per bucket and series (`series` is an SQL expression naming the series of a row). */
  timeline(q: SecurityQuery, step: number, series: string): { bucket: string; series: string; n: number }[] {
    const { sql, a } = this.where(q)
    const b = BUCKET[step] ?? BUCKET[3600]
    return this.#all(`SELECT ${b('ts')} AS b, ${series} AS s, SUM(count) AS n FROM security_events ${sql} GROUP BY ${b('ts')}, ${series} ORDER BY b`, ...a)
      .map((r) => ({ bucket: r.b, series: r.s, n: Number(r.n) }))
  }


  // ---------------------------------------------------------------------------------------------- one client
  /** A client address (or range, as an ipHex range): occurrences since times, first and last seen, the accounts it tried. */
  client(range: [string, string], since: { hour: string; day: string }) {
    const w = 'ip_hex >= ? AND ip_hex <= ?'
    const r = this.#get(`SELECT MIN(ts) AS first, MAX(last_ts) AS last, SUM(count) AS total,
        SUM(CASE WHEN ts >= ? THEN count ELSE 0 END) AS hour, SUM(CASE WHEN ts >= ? THEN count ELSE 0 END) AS day,
        SUM(CASE WHEN kind = 'sign_in' AND ts >= ? THEN count ELSE 0 END) AS sign_ins_day,
        SUM(CASE WHEN kind = 'sign_in' AND result IS NOT NULL AND result <> 'success' AND ts >= ? THEN count ELSE 0 END) AS failed_day,
        SUM(CASE WHEN kind = 'sign_in' AND result IS NOT NULL AND result <> 'success' AND ts >= ? THEN count ELSE 0 END) AS failed_hour
      FROM security_events WHERE ${w}`, since.hour, since.day, since.day, since.day, since.hour, ...range)
    const accounts = this.#all(`SELECT identifier AS v, MAX(user_id) AS u, SUM(count) AS n, MAX(last_ts) AS last FROM security_events WHERE ${w} AND identifier IS NOT NULL GROUP BY identifier ORDER BY n DESC LIMIT 20`, ...range)
    const accountsTotal = Number(this.#get(`SELECT COUNT(DISTINCT identifier) AS n FROM security_events WHERE ${w} AND identifier IS NOT NULL`, ...range)?.n ?? 0)
    const kinds = this.#all(`SELECT kind AS k, SUM(count) AS n FROM security_events WHERE ${w} GROUP BY kind`, ...range)
    return {
      firstSeen: r?.first ?? null, lastSeen: r?.last ?? null, total: Number(r?.total ?? 0), lastHour: Number(r?.hour ?? 0), last24h: Number(r?.day ?? 0),
      signIns24h: Number(r?.sign_ins_day ?? 0), failed24h: Number(r?.failed_day ?? 0), failedHour: Number(r?.failed_hour ?? 0),
      byKind: Object.fromEntries(kinds.map((k) => [k.k, Number(k.n)])),
      accounts: accounts.map((x) => ({ account: x.v as string, userId: (x.u ?? null) as string | null, count: Number(x.n), lastSeen: x.last as string })), accountsTotal,
    }
  }

  /** An account: the addresses that tried it (most first) and how many in all. */
  account(identifier: string, since: string) {
    const rows = this.#all(`SELECT ip AS v, MAX(country) AS c, SUM(count) AS n, SUM(CASE WHEN result IS NOT NULL AND result <> 'success' THEN count ELSE 0 END) AS f, MAX(last_ts) AS last
      FROM security_events WHERE identifier = ? AND ts >= ? AND ip IS NOT NULL GROUP BY ip ORDER BY n DESC LIMIT 20`, identifier, since)
    const total = Number(this.#get('SELECT COUNT(DISTINCT ip) AS n FROM security_events WHERE identifier = ? AND ts >= ? AND ip IS NOT NULL', identifier, since)?.n ?? 0)
    return { ips: rows.map((r) => ({ ip: r.v as string, country: (r.c ?? null) as string | null, count: Number(r.n), failed: Number(r.f), lastSeen: r.last as string })), ipsTotal: total }
  }

  /** Occurrences from an address range since a time (the preview of a block). */
  countRange(range: [string, string], since: string): number {
    return Number(this.#get('SELECT SUM(count) AS n FROM security_events WHERE ip_hex >= ? AND ip_hex <= ? AND ts >= ?', ...range, since)?.n ?? 0)
  }
}
