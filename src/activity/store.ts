// 0.34 (N1, TES-365): persistence of the activity log: the `audit_log` table (000_baseline.sql)
// in the admin database, SQLite or Postgres (one SQL text in the SQLite dialect; the Postgres
// translator handles the rest). Writes are write-behind on Postgres (runDeferred): nobody reads an event back in the
// request that records it, except the coalescing lookup, which runs on the same connection after the queued writes.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { newId, nowIso } from '../lib/ids.ts'
import { inJson, runDeferred, stmt } from '../store/sqlite/db.ts'
import { likeEscape as esc, LIKE_ESCAPE } from '../store/like.ts'
import { dimsSql, periodSql, SORT_SQL, type ActivityDims, type ActivitySort } from './filters.ts'
import type { ActivityEvent, Category } from './types.ts'
import { parseJsonColumn } from '../lib/json.ts'
import { eventSummary, genericSummary } from './summary.ts'

type Row = Record<string, any>

/**
 * 0.121 (H): the sentence as it reads now. MCP tool events are worded from their details (the tool, the route a
 * call_api reached, the error's message), so events recorded before keep up; older content sentences lose their
 * " with <tool>" ending (the tool has its own place).
 */
function readSummary(r: Row, details: Record<string, unknown> | null): string {
  const s: string = r.summary ?? ''
  const target = { type: r.target_type, id: r.target_id, label: r.target_label }
  if ((r.action === 'mcp.tool' || r.action === 'mcp.read' || r.action === 'request.denied') && details) { try { return eventSummary(r.action, details, target) } catch { return s } }
  // TES-716: an event recorded with the generic sentence ("Webhook deleted: wh_1") reads as its action's sentence now.
  if (s === genericSummary(r.action, target)) return eventSummary(r.action, details, target)
  const tool = typeof details?.tool === 'string' ? details.tool : null
  return tool && s.endsWith(` with ${tool}`) ? s.slice(0, -(tool.length + 6)) : s
}

/** 0.121 (H): the person an agent acted for, from the column and the name stored with the event. */
const behalfOf = (r: Row, details: Record<string, unknown> | null): ActivityEvent['actor']['onBehalfOf'] => {
  if (!r.behalf_user_id) return undefined
  const b = details?.onBehalfOf as { name?: unknown } | undefined
  return { id: r.behalf_user_id, name: typeof b?.name === 'string' ? b.name : null }
}

export const toEvent = (r: Row): ActivityEvent => { const details = parseJsonColumn<Record<string, unknown> | null>(r.details, null); const behalf = behalfOf(r, details); return {
  id: r.id, ts: r.ts, firstTs: r.first_ts ?? null, count: Number(r.count ?? 1), projectId: r.project_id ?? null, organizationId: r.organization_id ?? null, dataset: r.dataset ?? null,
  category: (r.category ?? 'system') as Category, action: r.action, outcome: r.outcome ?? 'success', via: r.via ?? 'system', client: r.client ?? null, requestId: r.request_id ?? null,
  actor: { kind: r.actor_kind, id: r.actor_id ?? null, label: r.actor_label ?? null, ...(r.as_user_id ? { as: { id: r.as_user_id, label: typeof (details?.asUser as { label?: unknown } | undefined)?.label === 'string' ? (details!.asUser as { label: string }).label : null } } : {}), ...(behalf ? { onBehalfOf: behalf } : {}) }, target: { type: r.target_type ?? null, id: r.target_id ?? null, label: r.target_label ?? null },
  docType: r.doc_type ?? null, revision: r.revision ?? null, summary: readSummary(r, details), changes: parseJsonColumn<string[] | null>(r.changes, null), ip: r.ip ?? null, userAgent: r.user_agent ?? null,
  details,
} }

/** What a reader may see: one project, one organization or the instance, narrowed by dataset scope, private datasets and types. */
export interface ActivityScope {
  projectId?: string | null
  organizationId?: string | null
  /** The reader's dataset scope (tokens and roles limited to datasets): only events of these datasets. */
  datasets?: string[] | null
  /** Private datasets of the project the reader cannot read: their events are left out. */
  hiddenDatasets?: string[]
  /**
   * C15: the types the reader reads, as ContentService.readableTypes lists them (null = every type): content events of
   * other types are left out. The route computes both lists with the one read rule (canReadType).
   */
  types?: string[] | null
  /**
   * Types that can hold private documents whose private content the reader may not read (a token not granted them,
   * WS-S TES-217 R-01). Their events are left out, and bulk events do not list their documents (narrowEvent).
   */
  hiddenTypes?: string[]
  /**
   * TES-556: restricted documents the reader is not invited to, by dataset (base ids): their events are left out, and
   * bulk events do not list them (narrowEvent).
   */
  hiddenDocs?: Record<string, string[]>
  /** TES-954: document type → its private fields the reader may not read: events do not name them (narrowEvent). */
  privateFields?: Record<string, string[]>
  /** Per-document activity: events whose target is the document, or bulk events that list it. */
  document?: { dataset: string; id: string }
  /** Instance and organization views: projects the reader may not see at all (none today; kept for symmetry). */
  excludeProjects?: string[]
  /** TES-416: only these projects' events (the organization home of a reader who is not an administrator). */
  projectIds?: string[]
}

/** Is `type` within the lists the route computed (asset documents always; untyped entries only without a type scope)? */
function inTypeScope(type: unknown, s: Pick<ActivityScope, 'types' | 'hiddenTypes'>): boolean {
  if (typeof type !== 'string' || !type) return !s.types && !s.hiddenTypes?.length
  if (type.startsWith('separe.')) return true
  return (!s.types || s.types.includes(type)) && !s.hiddenTypes?.includes(type)
}
/** Does the scope narrow the reader by document type? */
export const narrowsTypes = (s: Pick<ActivityScope, 'types' | 'hiddenTypes' | 'hiddenDocs' | 'privateFields'>): boolean => !!s.types || !!s.hiddenTypes?.length || !!(s.privateFields && Object.keys(s.privateFields).length) || !!(s.hiddenDocs && Object.keys(s.hiddenDocs).length)

/** TES-556: is this document (in this dataset) one of the reader's hidden restricted documents? */
export const hiddenDoc = (s: Pick<ActivityScope, 'hiddenDocs'>, dataset: string | null | undefined, id: unknown): boolean =>
  !!dataset && typeof id === 'string' && !!s.hiddenDocs?.[dataset]?.includes(id.replace(/^drafts\./, ''))

/**
 * An event as a type-scoped reader may see it. A bulk event (one transaction or MCP call over several documents) has no
 * single document type, so the scope's WHERE clause lets it through; its `details.documents` lists every document with
 * id, type, title and changed fields. Entries of types outside the reader's scope are removed here (`details.hidden`
 * says how many), so a reader never learns the ids or titles of documents it could not read. The document a
 * per-document view asks for stays. Every read path of the log (lists, detail, export, archives, live) passes through this.
 */
export function narrowEvent(e: ActivityEvent, s: Pick<ActivityScope, 'types' | 'hiddenTypes' | 'document' | 'hiddenDocs' | 'privateFields'>): ActivityEvent {
  if (!narrowsTypes(s)) return e
  if (s.privateFields) e = withoutPrivateNames(e, s.privateFields)
  const docs = e.details?.documents
  if (!Array.isArray(docs)) return e
  const kept = docs.filter((d: { id?: unknown; type?: unknown } | null) => !!d && !hiddenDoc(s, e.dataset, d.id) && (inTypeScope(d.type, s) || (!!s.document && d.id === s.document.id)))
  if (kept.length === docs.length) return e
  return { ...e, details: { ...e.details, documents: kept, hidden: docs.length - kept.length } }
}

/** TES-954: an event whose changed fields leave out the private ones, for the document and for each one a bulk event lists. */
function withoutPrivateNames(e: ActivityEvent, fields: Record<string, string[]>): ActivityEvent {
  const names = (type: unknown) => (typeof type === 'string' && Object.hasOwn(fields, type) ? fields[type] : null)
  const kept = (changes: string[], hidden: string[]) => changes.filter((p) => !hidden.includes(p.split(/[.[]/)[0]))
  const own = names(e.docType)
  if (own && e.changes) e = { ...e, changes: kept(e.changes, own) }
  const docs = e.details?.documents
  if (!Array.isArray(docs) || !docs.some((d) => names(d?.type) && Array.isArray(d.changes))) return e
  return { ...e, details: { ...e.details, documents: docs.map((d) => { const h = names(d?.type); return h && Array.isArray(d.changes) ? { ...d, changes: kept(d.changes, h) } : d }) } }
}

const list = (n: number) => Array.from({ length: n }, () => '?').join(',')
/** TES-508: below this many events every access path is fast; the store does not look before counting. */
const SCAN_MIN_ROWS = 50_000
/**
 * SQLite's BINARY order of two TEXT values: NULL first, then by code point (memcmp of UTF-8). JavaScript compares
 * UTF-16 units, which differ from code points only between a surrogate and U+E000–U+FFFF: those are swapped back.
 */
function binary(x: string | null, y: string | null): number {
  if (x === y) return 0
  if (x === null) return -1
  if (y === null) return 1
  const n = Math.min(x.length, y.length)
  for (let i = 0; i < n; i++) {
    let c = x.charCodeAt(i), d = y.charCodeAt(i)
    if (c === d) continue
    if (c >= 0xd800 && d >= 0xd800) { c = c >= 0xe000 ? c - 0x800 : c + 0x2000; d = d >= 0xe000 ? d - 0x800 : d + 0x2000 }
    return c - d
  }
  return x.length - y.length
}

/**
 * TES-508: the columns whose values come from the code or the schema (categories, channels, outcomes, actor kinds,
 * actions, dataset names, document and target types), so a few hundred at most. The facets count them in memory on
 * SQLite. Actors, addresses, clients, projects and organizations grow with the visitors and the instance: GROUP BY.
 */
const FEW_VALUES = new Set(['category', 'via', 'outcome', 'actor_kind', 'action', 'dataset', 'doc_type', 'target_type'])

/** The first `limit` entries by count (most first), then by value in SQLite's BINARY order, without sorting them all. */
function top(counts: Map<string | null, number>, limit: number): [string | null, number][] {
  const out: [string | null, number][] = []
  if (limit < 1) return out
  const before = (x: [string | null, number], y: [string | null, number]) => x[1] > y[1] || (x[1] === y[1] && binary(x[0], y[0]) < 0)
  for (const e of counts) {
    if (out.length === limit && !before(e, out[limit - 1])) continue
    let i = out.length
    while (i > 0 && before(e, out[i - 1])) i--
    out.splice(i, 0, e)
    if (out.length > limit) out.pop()
  }
  return out
}

/**
 * A facet of the filter bar: its name, the column it counts and the column of its label (actor). TES-716: `people`
 * (the actor facet) also counts the person an agent acted for (behalf_user_id) and gives each value its actor kind.
 */
export interface FacetColumn { name: string; col: string; label?: string; people?: boolean }
/** `kind` and `onBehalf` (the events agents made for the person, part of `count`): the actor facet only. */
export interface FacetValue { value: string | null; label?: string | null; count: number; kind?: string | null; onBehalf?: number }

export class ActivityStore {
  db: DatabaseSync
  /** TES-508: the size from which SQLite counts may read the table instead of an index (#source; tests set 0). */
  scanMinRows = SCAN_MIN_ROWS
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }

  // ---------------------------------------------------------------------------------------------- writes
  insert(e: Omit<ActivityEvent, 'id' | 'ts'> & { id?: string; ts?: string }): string {
    const id = e.id ?? newId('aud')
    runDeferred(this.db, `INSERT INTO audit_log (id,ts,project_id,dataset,actor_kind,actor_id,actor_label,action,target_type,target_id,ip,user_agent,details,organization_id,
      category,via,client,request_id,outcome,target_label,doc_type,revision,summary,changes,count,first_ts,as_user_id,behalf_user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, e.ts ?? nowIso(), e.projectId, e.dataset, e.actor.kind, e.actor.id, e.actor.label?.slice(0, 300) ?? null, e.action, e.target.type, e.target.id, e.ip, e.userAgent?.slice(0, 300) ?? null,
    e.details && Object.keys(e.details).length ? JSON.stringify(e.details) : null, e.organizationId ?? null,
    e.category, e.via, e.client, e.requestId, e.outcome, e.target.label?.slice(0, 300) ?? null, e.docType, e.revision, e.summary.slice(0, 500), e.changes?.length ? JSON.stringify(e.changes) : null,
    e.count ?? 1, e.firstTs ?? null, e.actor.as?.id ?? null, e.actor.onBehalfOf?.id ?? null)
    return id
  }

  /** The newest single-document content event of a document (the coalescing candidate). */
  latestFor(projectId: string, dataset: string, targetId: string): ActivityEvent | null {
    const r = this.#get(`SELECT * FROM audit_log WHERE project_id = ? AND target_id = ? AND dataset = ? AND category IN ('content', 'media', 'agents') ORDER BY ts DESC, id DESC LIMIT 1`, projectId, targetId, dataset)
    return r ? toEvent(r) : null
  }

  /** Fold one more save into a coalesced edit event. */
  coalesce(id: string, p: { ts: string; firstTs: string; count: number; changes: string[]; revision: string | null; label: string | null; summary: string; details: Record<string, unknown> | null; requestId: string | null }) {
    runDeferred(this.db, 'UPDATE audit_log SET ts = ?, first_ts = ?, count = ?, changes = ?, revision = ?, target_label = ?, summary = ?, details = ?, request_id = ? WHERE id = ?',
      p.ts, p.firstTs, p.count, p.changes.length ? JSON.stringify(p.changes) : null, p.revision, p.label?.slice(0, 300) ?? null, p.summary.slice(0, 500),
      p.details && Object.keys(p.details).length ? JSON.stringify(p.details) : null, p.requestId, id)
  }

  get(id: string): ActivityEvent | null {
    const r = this.#get('SELECT * FROM audit_log WHERE id = ?', id)
    return r ? toEvent(r) : null
  }

  // ---------------------------------------------------------------------------------------------- reads
  /** WHERE clause of a scope, filters and period. */
  where(s: ActivityScope, dims: ActivityDims = {}, period: { from: string | null; to: string | null } = { from: null, to: null }): { sql: string; a: unknown[] } {
    const w: string[] = [], a: unknown[] = []
    if (s.projectId) { w.push('project_id = ?'); a.push(s.projectId) }
    if (s.organizationId) { w.push('organization_id = ?'); a.push(s.organizationId) }
    if (s.projectIds) {
      if (!s.projectIds.length) w.push('1 = 0')
      else { w.push(`project_id IN (${list(s.projectIds.length)})`); a.push(...s.projectIds) }
    }
    if (s.excludeProjects?.length) { w.push(`(project_id IS NULL OR project_id NOT IN (${list(s.excludeProjects.length)}))`); a.push(...s.excludeProjects) }
    if (s.datasets) {
      if (!s.datasets.length) w.push('1 = 0')
      else { w.push(`dataset IN (${list(s.datasets.length)})`); a.push(...s.datasets) }
    }
    if (s.hiddenDatasets?.length) { w.push(`(dataset IS NULL OR dataset NOT IN (${list(s.hiddenDatasets.length)}))`); a.push(...s.hiddenDatasets) }
    if (s.types) {
      if (!s.types.length) w.push('doc_type IS NULL')
      else { w.push(`(doc_type IS NULL OR doc_type IN (${list(s.types.length)}))`); a.push(...s.types) }
    }
    if (s.hiddenTypes?.length) { w.push(`(doc_type IS NULL OR doc_type NOT IN (${list(s.hiddenTypes.length)}))`); a.push(...s.hiddenTypes) }
    for (const [dataset, ids] of Object.entries(s.hiddenDocs ?? {})) { // TES-556
      if (!ids.length) continue
      // TES-850: one JSON parameter, not one per id (SQLite's parameter cap at a few thousand restricted documents).
      const both = ids.flatMap((id) => [id, `drafts.${id}`])
      w.push(`(dataset IS NULL OR dataset <> ? OR target_id IS NULL OR ${inJson(this.db, 'target_id', true)})`); a.push(dataset, JSON.stringify(both))
    }
    if (s.document) {
      w.push(`dataset = ? AND (target_id = ? OR (target_type = 'documents' AND details LIKE ? ${LIKE_ESCAPE}))`)
      a.push(s.document.dataset, s.document.id, `%"id":"${esc(s.document.id)}"%`)
    }
    const d = dimsSql(dims), p = periodSql(period)
    w.push(...d.w, ...p.w); a.push(...d.a, ...p.a)
    return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', a }
  }

  count(s: ActivityScope, dims?: ActivityDims, period?: { from: string | null; to: string | null }): number {
    const { sql, a } = this.where(s, dims, period)
    return Number((this.#get(`SELECT COUNT(*) AS n FROM ${this.#source(s, dims, period, { countOnly: true })} ${sql}`, ...a) as Row).n)
  }

  /**
   * TES-508: the table a COUNT or GROUP BY over a scope reads, on SQLite `audit_log NOT INDEXED` when the scope holds
   * a large share of the log. SQLite plans without knowing how many events one project has, and takes the project's
   * index: it then visits every event of the project out of order, about ten times slower than reading the table
   * (1.1 s against 0.11 s for a filtered count at 1,000,000 events). So the store looks first: the scope's index
   * entries (counted up to an eighth of the table, a few milliseconds) against the table's size. Scopes that an index
   * narrows on its own (one document, one target, one actor) keep the planner's choice, and so does Postgres, which
   * plans from its own statistics. A COUNT(*) of the scope and period alone reads only the index (its entries hold
   * the scope and the time: 25 ms at 1,000,000 events) and keeps it. Only the access path changes, never the rows.
   */
  #source(s: ActivityScope, dims: ActivityDims = {}, period: { from: string | null; to: string | null } = { from: null, to: null }, opts: { countOnly?: boolean } = {}): string {
    if ((this.db as unknown as { dialect?: string }).dialect === 'postgres' || s.document || dims.actor?.in?.length || dims.target?.in?.length) return 'audit_log'
    const col = s.projectId ? 'project_id' : s.organizationId ? 'organization_id' : null
    if (!col) return 'audit_log'
    const only = { [s.projectId ? 'projectId' : 'organizationId']: s.projectId ?? s.organizationId } as ActivityScope
    if (opts.countOnly && this.where(s, dims, period).sql === this.where(only, {}, period).sql) return 'audit_log'
    const size = Number((this.#get('SELECT coalesce((SELECT MAX(rowid) FROM audit_log) - (SELECT MIN(rowid) FROM audit_log) + 1, 0) AS n') as Row).n)
    if (size < this.scanMinRows) return 'audit_log'
    const p = periodSql(period)
    const share = Math.ceil(size / 8)
    const n = Number((this.#get(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM audit_log WHERE ${col} = ?${p.w.map((x) => ` AND ${x}`).join('')} LIMIT ?)`, s.projectId ?? s.organizationId, ...p.a, share) as Row).n)
    return n >= share ? 'audit_log NOT INDEXED' : 'audit_log'
  }

  /**
   * TES-925: the projects deleted for good, the last first: of one organization, or one project's. The log outlives them,
   * so it says whose a project was that no longer exists (as long as the log keeps the event).
   */
  deletedProjects(of: { organizationId: string } | { projectId: string }): ActivityEvent[] {
    const [column, id] = 'projectId' in of ? ['project_id', of.projectId] : ['organization_id', of.organizationId]
    return this.#all(`SELECT * FROM audit_log WHERE action = 'project.deleted' AND ${column} = ? ORDER BY ts DESC, id DESC LIMIT 500`, id).map(toEvent)
  }

  page(s: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, p: { offset: number; pageSize: number; sort: ActivitySort; order: 'asc' | 'desc' }): { events: ActivityEvent[]; total: number } {
    const { sql, a } = this.where(s, dims, period)
    const dir = p.order === 'asc' ? 'ASC' : 'DESC'
    const total = Number((this.#get(`SELECT COUNT(*) AS n FROM ${this.#source(s, dims, period, { countOnly: true })} ${sql}`, ...a) as Row).n)
    const rows = this.#all(`SELECT * FROM audit_log ${sql} ORDER BY ${SORT_SQL[p.sort]} ${dir}, ts ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...a, p.pageSize, p.offset)
    return { events: rows.map(toEvent), total }
  }

  /**
   * 0.121 (H): one row per request (?group=request): the events one request recorded (an agent's tool call, the
   * publish it made, a review it closed) show as the event that says most, with the others in `folded`. The lead is
   * the request's content or media event, else any other module's event, else a review decision, else the MCP tool
   * event (then the newest). Only events within the reader's scope, filters and period take part, so the lead is
   * always one the reader may see and that matches. Events without a request id stand alone. Paging and the total
   * count the rows shown.
   */
  pageByRequest(s: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, p: { offset: number; pageSize: number; sort: ActivitySort; order: 'asc' | 'desc' }): { events: (ActivityEvent & { folded?: ActivityEvent[] })[]; total: number } {
    const { sql, a } = this.where(s, dims, period)
    const rank = (t: string) => `(CASE WHEN ${t}category IN ('content', 'media') AND substr(${t}action, 1, 4) <> 'mcp.' THEN 3 WHEN substr(${t}action, 1, 4) = 'mcp.' THEN 0 WHEN ${t}action IN ('agent.review_approved', 'agent.review_rejected') THEN 1 ELSE 2 END)`
    // Unqualified columns inside the subquery are the other event's (b); the row itself is o.
    const lead = `(o.request_id IS NULL OR NOT EXISTS (SELECT 1 FROM audit_log b ${sql ? sql + ' AND' : 'WHERE'} b.request_id = o.request_id AND b.id <> o.id AND (${rank('b.')} > ${rank('o.')} OR (${rank('b.')} = ${rank('o.')} AND (b.ts > o.ts OR (b.ts = o.ts AND b.id > o.id))))))`
    const w = `${sql ? sql + ' AND' : 'WHERE'} ${lead}`
    const dir = p.order === 'asc' ? 'ASC' : 'DESC'
    // TES-716: each request with a matching event shows one row, and each event without a request id its own, so the
    // total is a count of distinct request ids, not a NOT EXISTS per event (2.0 s against 0.33 s on Postgres at
    // 1,000,000 events of one project).
    const total = Number((this.#get(`SELECT COUNT(DISTINCT request_id) + coalesce(SUM(CASE WHEN request_id IS NULL THEN 1 ELSE 0 END), 0) AS n FROM ${this.#source(s, dims, period)} ${sql}`, ...a) as Row).n)
    const rows = this.#all(`SELECT o.* FROM audit_log o ${w} ORDER BY ${SORT_SQL[p.sort]} ${dir}, o.ts ${dir}, o.id ${dir} LIMIT ? OFFSET ?`, ...a, ...a, p.pageSize, p.offset)
    const events: (ActivityEvent & { folded?: ActivityEvent[] })[] = rows.map(toEvent)
    const ids = [...new Set(events.map((e) => e.requestId).filter((x): x is string => !!x))]
    if (!ids.length) return { events, total }
    const shown = new Set(events.map((e) => e.id))
    const byRequest = new Map<string, ActivityEvent[]>()
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      for (const r of this.#all(`SELECT * FROM audit_log ${sql ? sql + ' AND' : 'WHERE'} request_id IN (${list(part.length)}) ORDER BY ts ASC, id ASC LIMIT 2000`, ...a, ...part)) {
        if (shown.has(r.id)) continue
        const e = toEvent(r)
        byRequest.set(e.requestId!, [...(byRequest.get(e.requestId!) ?? []), e])
      }
    }
    for (const e of events) { const f = e.requestId ? byRequest.get(e.requestId) : undefined; if (f?.length) e.folded = f.slice(0, 50) }
    return { events, total }
  }

  /**
   * TES-507: the newest event that matches, without counting the matches. The list asked page() for one row to get it,
   * which counted every event of the scope a second time on each page after the first (50 ms at 1,000,000 events).
   */
  newest(s: ActivityScope, dims: ActivityDims = {}, period: { from: string | null; to: string | null } = { from: null, to: null }): ActivityEvent | undefined {
    const { sql, a } = this.where(s, dims, period)
    const r = this.#get(`SELECT * FROM audit_log ${sql} ORDER BY ts DESC, id DESC LIMIT 1`, ...a)
    return r ? toEvent(r) : undefined
  }

  /** TES-416: the newest events of a scope, without counting them all (the organization home's recent activity). */
  latest(s: ActivityScope, limit: number): ActivityEvent[] {
    const { sql, a } = this.where(s)
    return this.#all(`SELECT * FROM audit_log ${sql} ORDER BY ts DESC, id DESC LIMIT ?`, ...a, limit).map(toEvent)
  }

  /**
   * TES-377: the sign-ins of one user (successful sign-ins and failed attempts for the user's address), newest first.
   * Instance-level events only (sign-ins never belong to a project).
   */
  signIns(userId: string, p: { offset: number; limit: number }): { events: ActivityEvent[]; total: number } {
    return this.aboutUser(userId, ['auth.login', 'auth.login_failed'], p)
  }

  /** Server-level events about one user (target the user, no project) of the given actions, newest first (sign-ins; TES-551: reads of their AI preferences). */
  aboutUser(userId: string, actions: string[], p: { offset: number; limit: number }): { events: ActivityEvent[]; total: number } {
    const w = `WHERE target_type = 'user' AND target_id = ? AND action IN (${actions.map(() => '?').join(', ')}) AND project_id IS NULL`
    const total = Number((this.#get(`SELECT COUNT(*) AS n FROM audit_log ${w}`, userId, ...actions) as Row).n)
    const rows = this.#all(`SELECT * FROM audit_log ${w} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`, userId, ...actions, p.limit, p.offset)
    return { events: rows.map(toEvent), total }
  }

  /** Events changed since a cursor, oldest first (tailing; coalesced edits come back with a later time). */
  tail(s: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, after: { ts: string; id: string }, limit: number): ActivityEvent[] {
    const { sql, a } = this.where(s, dims, period)
    const rows = this.#all(`SELECT * FROM audit_log ${sql ? sql + ' AND' : 'WHERE'} (ts > ? OR (ts = ? AND id > ?)) ORDER BY ts ASC, id ASC LIMIT ?`, ...a, after.ts, after.ts, after.id, limit)
    return rows.map(toEvent)
  }

  /** Every matching event, newest first, in batches (exports stream this; keyset paging keeps memory flat). */
  *iterate(s: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, order: 'asc' | 'desc' = 'desc', batch = 500): Generator<ActivityEvent> {
    const { sql, a } = this.where(s, dims, period)
    const dir = order === 'asc' ? 'ASC' : 'DESC', cmp = order === 'asc' ? '>' : '<'
    let last: { ts: string; id: string } | null = null
    for (;;) {
      const key: string = last ? `${sql ? sql + ' AND' : 'WHERE'} (ts ${cmp} ? OR (ts = ? AND id ${cmp} ?))` : sql
      const rows: Row[] = this.#all(`SELECT * FROM audit_log ${key} ORDER BY ts ${dir}, id ${dir} LIMIT ?`, ...a, ...(last ? [last.ts, last.ts, last.id] : []), batch)
      for (const r of rows) yield toEvent(r)
      if (rows.length < batch) return
      const end: Row = rows[rows.length - 1]
      last = { ts: end.ts, id: end.id }
    }
  }

  /**
   * Counts per value of each dimension (top `limit`, most events first, then by value) and the number of matching
   * events, for the filter bar. TES-508, measured at 1,000,000 events:
   *  - One dimension (what the Studio asks for when a filter opens): one GROUP BY, the total a window sum over its
   *    groups (every event has exactly one value per dimension, NULL included), no COUNT(*) of its own.
   *  - Several on SQLite: the dimensions of few values (FEW_VALUES) in one pass over the matching events, counted
   *    here (eleven GROUP BYs took 16 to 30 s through the project's index, and 3.3 to 4.3 s reading the table, because
   *    SQLite sorts each grouping); the others (actor, IP, client, project, organization: one value per visitor or
   *    credential at worst) with a GROUP BY each, which SQLite can spill to disk. Counting those in memory too took
   *    365 MB of heap for one request when every event had its own actor and address.
   *  - Several on Postgres: one GROUP BY each, as before, then the total from the first. Postgres reads each in
   *    parallel (about 70 ms); the one-pass forms were not faster (GROUPING SETS 0.8 to 1.4 s, the events paired with
   *    the list of dimensions 0.8 to 1.3 s, against 0.8 s).
   * The order is the database's: most events first, then by value (SQLite: NULL first, then by code point, as BINARY).
   */
  facets(s: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, names: FacetColumn[], limit = 20): { facets: Record<string, FacetValue[]>; total: number } {
    const facets: Record<string, FacetValue[]> = {}
    if (!names.length) return { facets, total: this.count(s, dims, period) }
    const { sql, a } = this.where(s, dims, period)
    const from = this.#source(s, dims, period)
    const sqlite = (this.db as unknown as { dialect?: string }).dialect !== 'postgres'
    const pass = sqlite && names.length > 1 ? names.filter((f) => !f.label && FEW_VALUES.has(f.col)) : []
    const counted = pass.length > 1 ? this.#onePass(`FROM ${from} ${sql}`, a, pass, limit) : null
    let total: number | null = counted?.total ?? null
    for (const f of names) {
      if (counted && f.name in counted.facets) { facets[f.name] = counted.facets[f.name]; continue }
      if (f.people) {
        const r = this.#people(from, sql, a, f, limit)
        if (total === null) total = r.total
        facets[f.name] = r.values
        continue
      }
      const rows = this.#all(`SELECT ${f.col} AS v${f.label ? `, MAX(${f.label}) AS l` : ''}, COUNT(*) AS n${total === null ? ', SUM(COUNT(*)) OVER () AS t' : ''} FROM ${from} ${sql} GROUP BY ${f.col} ORDER BY n DESC, v ASC LIMIT ?`, ...a, limit)
      if (total === null) total = Number(rows[0]?.t ?? 0)
      facets[f.name] = rows.map((r) => ({ value: r.v ?? null, ...(f.label ? { label: r.l ?? null } : {}), count: Number(r.n) }))
    }
    return { facets, total: total ?? 0 }
  }

  /**
   * TES-716: the actor facet. Each event counts for its actor and, when an agent acted for a person (behalf_user_id),
   * for that person too, so a person reads with what they did and what agents did for them: the same events the actor
   * filter matches (actor_id = x OR behalf_user_id = x). Everyone an event names once: a person acting with their own
   * credential is not counted twice. `onBehalf` is the agents' share; the total is every matching event once.
   * One pass grouped by (actor, person), merged here: the pairs are few (the actors and the people their credentials
   * belong to), and a UNION of the two columns read the events twice (3.3 s against 0.8 s on SQLite at 1,000,000; on
   * Postgres 0.2–0.3 s either way, against 0.1–0.25 s for the actors alone).
   */
  #people(from: string, sql: string, a: unknown[], f: FacetColumn, limit: number): { values: FacetValue[]; total: number } {
    // Every event of the instance, unfiltered: SQLite would walk the actor index for the grouping and visit the events
    // out of order (2.9 s against 1.2 s reading the table at 1,000,000 events).
    const table = !sql && from === 'audit_log' && (this.db as unknown as { dialect?: string }).dialect !== 'postgres' ? 'audit_log NOT INDEXED' : from
    const rows = this.#all(`SELECT ${f.col} AS v, behalf_user_id AS p, MAX(${f.label ?? 'NULL'}) AS l, MAX(actor_kind) AS k, COUNT(*) AS n FROM ${table} ${sql} GROUP BY ${f.col}, behalf_user_id`, ...a)
    const by = new Map<string | null, FacetValue & { onBehalf: number }>()
    const entry = (v: string | null) => {
      let e = by.get(v)
      if (!e) by.set(v, (e = { value: v, label: null, kind: null, count: 0, onBehalf: 0 }))
      return e
    }
    let total = 0
    for (const r of rows) {
      const n = Number(r.n), v = (r.v ?? null) as string | null, person = (r.p ?? null) as string | null
      total += n
      const e = entry(v)
      e.count += n
      e.label ??= (r.l ?? null) as string | null
      if (r.k != null) e.kind = r.k as string
      if (person === null || person === v) continue
      const o = entry(person)
      o.kind ??= 'user'
      o.count += n
      o.onBehalf += n
    }
    const values = [...by.values()]
      .sort((x, y) => y.count - x.count || (x.value === y.value ? 0 : x.value === null ? -1 : y.value === null ? 1 : x.value < y.value ? -1 : 1))
      .slice(0, limit)
      .map(({ onBehalf, ...e }) => (onBehalf ? { ...e, onBehalf } : e))
    return { values, total }
  }

  /** SQLite: dimensions of few values counted in one pass over the matching events (rows as arrays: no object per event). */
  #onePass(fromWhere: string, a: unknown[], names: FacetColumn[], limit: number): { facets: Record<string, FacetValue[]>; total: number } {
    const st = stmt(this.db, `SELECT ${names.map((f) => f.col).join(', ')} ${fromWhere}`)
    st.setReturnArrays(true)
    const counts = names.map(() => new Map<string | null, number>())
    let total = 0
    for (const r of st.iterate(...(a as SQLInputValue[])) as Iterable<(string | null)[]>) {
      total++
      for (let i = 0; i < names.length; i++) { const v = r[i] ?? null, m = counts[i]; m.set(v, (m.get(v) ?? 0) + 1) }
    }
    const facets: Record<string, FacetValue[]> = {}
    names.forEach((f, i) => { facets[f.name] = top(counts[i], limit).map(([value, count]) => ({ value, count })) })
    return { facets, total }
  }

  // ---------------------------------------------------------------------------------------------- archive support
  /** The oldest events of a scope before a cutoff (archive job), oldest first. */
  before(scopeSql: string, params: unknown[], cutoff: string, limit: number): ActivityEvent[] {
    return this.#all(`SELECT * FROM audit_log WHERE ${scopeSql} AND ts < ? ORDER BY ts ASC, id ASC LIMIT ?`, ...params, cutoff, limit).map(toEvent)
  }

  countBefore(scopeSql: string, params: unknown[], cutoff: string): number {
    return Number((this.#get(`SELECT COUNT(*) AS n FROM audit_log WHERE ${scopeSql} AND ts < ?`, ...params, cutoff) as Row).n)
  }

  deleteIds(ids: string[]): number {
    let n = 0
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500)
      n += Number(stmt(this.db, `DELETE FROM audit_log WHERE id IN (${list(part.length)})`).run(...part).changes)
    }
    return n
  }

  /** Project ids that have events but no project any more (deleted projects): archived under the instance settings. */
  orphanProjects(): string[] {
    return this.#all('SELECT DISTINCT project_id AS id FROM audit_log WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM projects)').map((r) => r.id)
  }

}

// ------------------------------------------------------------------------------------------------ archive index
export interface ArchiveRow {
  scope: string; month: string; projectId: string | null; organizationId: string | null; file: string; events: number; bytes: number; sha256: string
  targets: { id: string; name: string; ok: boolean; error?: string }[]; createdAt: string; updatedAt: string
}
const toArchive = (r: Row): ArchiveRow => ({
  scope: r.scope, month: r.month, projectId: r.project_id ?? null, organizationId: r.organization_id ?? null, file: r.file, events: Number(r.events), bytes: Number(r.bytes), sha256: r.sha256,
  targets: parseJsonColumn<ArchiveRow['targets'] | null>(r.targets, null) ?? [], createdAt: r.created_at, updatedAt: r.updated_at,
})

export class ArchiveIndex {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  get(scope: string, month: string): ArchiveRow | null {
    const r = stmt(this.db, 'SELECT * FROM activity_archives WHERE scope = ? AND month = ?').get(scope, month) as Row | undefined
    return r ? toArchive(r) : null
  }
  list(scope: string): ArchiveRow[] { return (stmt(this.db, 'SELECT * FROM activity_archives WHERE scope = ? ORDER BY month DESC').all(scope) as Row[]).map(toArchive) }
  /** Every archive of an organization's projects and the organization itself (organization view). */
  listOrganization(oid: string): ArchiveRow[] { return (stmt(this.db, 'SELECT * FROM activity_archives WHERE organization_id = ? ORDER BY month DESC, scope ASC').all(oid) as Row[]).map(toArchive) }
  all(): ArchiveRow[] { return (stmt(this.db, 'SELECT * FROM activity_archives ORDER BY month DESC, scope ASC').all() as Row[]).map(toArchive) }
  upsert(a: Omit<ArchiveRow, 'createdAt' | 'updatedAt'>) {
    const now = nowIso()
    stmt(this.db, `INSERT INTO activity_archives (scope,month,project_id,organization_id,file,events,bytes,sha256,targets,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (scope, month) DO UPDATE SET file = excluded.file, events = excluded.events, bytes = excluded.bytes, sha256 = excluded.sha256, targets = excluded.targets, updated_at = excluded.updated_at`)
      .run(a.scope, a.month, a.projectId, a.organizationId, a.file, a.events, a.bytes, a.sha256, JSON.stringify(a.targets), now, now)
  }
  delete(scope: string, month: string) { stmt(this.db, 'DELETE FROM activity_archives WHERE scope = ? AND month = ?').run(scope, month) }
}
