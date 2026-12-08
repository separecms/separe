// 0.34 (N1, TES-365): the activity log's dimensions, period and paging. TES-517 (B17): the grammar itself (comma lists
// are OR, different dimensions AND, `not.<dim>=` excludes, "(none)" matches events without a value, a trailing * is a
// prefix) is src/lib/filters.ts, shared with analytics. The same filters run as SQL (the list, facets, export) and as
// a predicate over events (the live stream and archive search), so the three always agree.
//
//   Dimensions  actor (id; a person's id also matches what agents did for them, actor.onBehalfOf), actorKind (stored kinds and the derived token, automation and plugin kinds, types.ts), via,
//               client (a name matches every version: claude-code = claude-code/2), category, action (`document.*` or
//               `document` is a prefix), outcome, project, organization, dataset, targetType, target (id), docType,
//               ip (the address as stored; a trailing * is a prefix: 192.0.2.*), q (text in the summary, labels,
//               action and target id)
//   Period      range (presets of analytics: 15m 1h 6h 24h 7d 30d 90d 1y today yesterday thisMonth lastMonth) or from/to
//               (ISO or epoch ms), tz (IANA) for calendar ranges, compare=previous|yearAgo or compareFrom/compareTo.
//               Without any, the whole retained log.
//   Paging      page, pageSize (default 50, max 500), sort (time, action, actor, category, count), order; after=<cursor>
//               tails the log (events changed since the cursor, oldest first).
import { SepareError, badRequest } from '../lib/errors.ts'
import { parseRange } from '../analytics/filters.ts'
import { ACTOR_KIND_FILTERS, CATEGORIES, OUTCOMES, TOKEN_ID_PREFIX, VIAS, type ActivityEvent } from './types.ts'
import { likeEscape as esc, LIKE_ESCAPE } from '../store/like.ts'
import { NONE, filtersMatch, filtersOut, filtersSql, invalidFilterValue, parseCompare, parseFilters, parseTime, type DimValues, type Filters, type SqlTerm } from '../lib/filters.ts'

export { NONE }
export type { DimValues }
export const ACTIVITY_DIMS = ['actor', 'actorKind', 'via', 'client', 'category', 'action', 'outcome', 'project', 'organization', 'dataset', 'targetType', 'target', 'docType', 'ip', 'q'] as const
export type ActivityDim = typeof ACTIVITY_DIMS[number]
export type ActivityDims = Filters<ActivityDim>

const COLUMNS: Record<Exclude<ActivityDim, 'q'>, string> = {
  actor: 'actor_id', actorKind: 'actor_kind', via: 'via', client: 'client', category: 'category', action: 'action', outcome: 'outcome',
  project: 'project_id', organization: 'organization_id', dataset: 'dataset', targetType: 'target_type', target: 'target_id', docType: 'doc_type', ip: 'ip',
}
const Q_COLUMNS = ['summary', 'target_label', 'actor_label', 'target_id', 'action']

function check(dim: ActivityDim, v: string, ctx: { level: 'project' | 'organization' | 'instance' }): string {
  const bad = (allowed: string) => invalidFilterValue(dim, v, allowed)
  if (v === NONE) return v
  switch (dim) {
    case 'actorKind': if (!(ACTOR_KIND_FILTERS as readonly string[]).includes(v)) throw bad(`actorKind is one of ${ACTOR_KIND_FILTERS.join(', ')}`); return v
    case 'ip': if (!/^[A-Za-z0-9:._-]{1,64}\*?$/.test(v)) throw bad('An IP address as the log stores it (192.0.2.0, 2001:db8:1::, h:… for hashed ones), or a prefix ending in *: 192.0.2.*'); return v
    case 'via': if (!(VIAS as readonly string[]).includes(v)) throw bad(`via is one of ${VIAS.join(', ')}`); return v
    case 'category': if (!(CATEGORIES as readonly string[]).includes(v)) throw bad(`category is one of ${CATEGORIES.join(', ')}`); return v
    case 'outcome': if (!(OUTCOMES as readonly string[]).includes(v)) throw bad(`outcome is one of ${OUTCOMES.join(', ')}`); return v
    case 'action': if (!/^[A-Za-z0-9_.*-]{1,120}$/.test(v) || v.slice(0, -1).includes('*')) throw bad('An action such as document.published, or a prefix: document.* (or document)'); return v
    case 'project': if (ctx.level === 'project') throw new SepareError(400, 'bad_request', 'The project filter is only available on the organization and instance activity', { hint: 'Project activity (/v1/projects/:pid/activity) always covers that one project' }); return v
    case 'organization': if (ctx.level !== 'instance') throw new SepareError(400, 'bad_request', 'The organization filter is only available on the instance activity (/v1/instance/activity)', { hint: 'Organization and project activity always cover their own organization' }); return v
    case 'client': return v.toLowerCase()
    default: return v
  }
}

/** The dimension filters of a query string (400 bad_request with a hint for unknown dimensions and invalid values). */
export function parseActivityDims(q: Record<string, string | undefined>, ctx: { level: 'project' | 'organization' | 'instance' }): ActivityDims {
  return parseFilters<ActivityDim>(q, { dims: ACTIVITY_DIMS, check: (dim, v) => check(dim, v, ctx) })
}

/** The filters as query parameters (what every answer echoes). */
export const dimsOut = (d: ActivityDims): Record<string, string[]> => filtersOut(d, ACTIVITY_DIMS)

const isPrefix = (dim: ActivityDim, v: string) => (dim === 'action' && (v.endsWith('.*') || v.endsWith('*') || !v.includes('.'))) || (dim === 'ip' && v.endsWith('*'))
const prefixOf = (v: string) => v.replace(/\.?\*$/, '')
/** An IP prefix keeps its dot (192.0.2.* must not match 192.0.20.1). */
const ipPrefixOf = (v: string) => v.slice(0, -1)
/** SQL for a derived actor kind (types.ts DERIVED_ACTOR_KINDS), or null for a stored one. */
function derivedKindSql(x: string, a: unknown[]): string | null {
  if (x === 'admin_as_user') return "coalesce(as_user_id, '') <> ''"
  if (x === 'automation' || x === 'plugin') { a.push(x); return "coalesce(via, '') = ?" }
  const prefix = TOKEN_ID_PREFIX[x]
  if (prefix) { a.push(prefix + '%'); return `(actor_kind IN ('token', 'agent') AND coalesce(actor_id, '') LIKE ? ${LIKE_ESCAPE})` }
  return null
}
function derivedKindMatches(e: ActivityEvent, x: string): boolean | null {
  if (x === 'admin_as_user') return !!e.actor.as?.id || !!(e.details as { asUser?: unknown } | null)?.asUser
  if (x === 'automation' || x === 'plugin') return e.via === x
  const prefix = TOKEN_ID_PREFIX[x]
  if (prefix) return (e.actor.kind === 'token' || e.actor.kind === 'agent') && !!e.actor.id?.startsWith(prefix)
  return null
}

/** WHERE terms of the dimension filters (SQLite dialect; the Postgres translator handles LIKE … ESCAPE). */
export function dimsSql(d: ActivityDims): { w: string[]; a: unknown[] } {
  /** The dimensions that do not test their column for equality. */
  const term = (dim: ActivityDim, col: string, x: string): SqlTerm | undefined => {
    if (dim === 'q') return { sql: `(${Q_COLUMNS.map((c) => `coalesce(${c}, '') LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`, args: Q_COLUMNS.map(() => `%${esc(x)}%`), nullSafe: true }
    if (x === NONE) return undefined
    // 0.121 (H): an actor id also matches the events agents made for that person (behalf_user_id).
    if (dim === 'actor') return { sql: '(actor_id = ? OR (behalf_user_id IS NOT NULL AND behalf_user_id = ?))', args: [x, x] }
    // A derived actor kind tests other columns (via, actor_id) and is NULL-safe itself.
    if (dim === 'actorKind') { const a: unknown[] = []; const sql = derivedKindSql(x, a); if (sql) return { sql, args: a, nullSafe: true } }
    if (dim === 'ip' && x.endsWith('*')) return { sql: `${col} LIKE ? ${LIKE_ESCAPE}`, args: [esc(ipPrefixOf(x)) + '%'] }
    if (isPrefix(dim, x)) { const p = prefixOf(x); return { sql: `(${col} = ? OR ${col} LIKE ? ${LIKE_ESCAPE})`, args: [p, esc(p) + '.%'] } }
    if (dim === 'client' && !x.includes('/')) return { sql: `(${col} = ? OR ${col} LIKE ? ${LIKE_ESCAPE})`, args: [x, esc(x) + '/%'] }
    return undefined
  }
  const col = (dim: ActivityDim) => (dim === 'q' ? Q_COLUMNS[0] : COLUMNS[dim])
  const { w, a } = filtersSql(d, ACTIVITY_DIMS, (dim) => ({ col: col(dim), term: (x) => term(dim, col(dim), x) }), { nullable: true })
  return { w, a }
}

const field = (e: ActivityEvent, dim: Exclude<ActivityDim, 'q'>): string | null => {
  switch (dim) {
    case 'actor': return e.actor.id
    case 'actorKind': return e.actor.kind
    case 'project': return e.projectId
    case 'organization': return e.organizationId
    case 'targetType': return e.target.type
    case 'target': return e.target.id
    default: return (e as unknown as Record<string, string | null>)[dim] ?? null
  }
}

/** The same filters as a predicate over events (live stream, archive search). */
export function eventMatches(e: ActivityEvent, d: ActivityDims): boolean {
  const one = (dim: ActivityDim, x: string): boolean => {
    if (dim === 'q') { const s = x.toLowerCase(); return [e.summary, e.target.label, e.actor.label, e.target.id, e.action].some((y) => typeof y === 'string' && y.toLowerCase().includes(s)) }
    if (dim === 'actorKind') { const d = derivedKindMatches(e, x); if (d !== null) return d }
    if (dim === 'actor' && x !== NONE && e.actor.onBehalfOf?.id === x) return true // 0.121 (H)
    const v = field(e, dim)
    if (x === NONE) return v === null || v === undefined || v === ''
    if (dim === 'ip' && x.endsWith('*')) return typeof v === 'string' && v.startsWith(ipPrefixOf(x))
    if (v === null || v === undefined) return false
    if (isPrefix(dim, x)) { const p = prefixOf(x); return v === p || v.startsWith(p + '.') }
    if (dim === 'client' && !x.includes('/')) return v === x || v.startsWith(x + '/')
    return v === x
  }
  return filtersMatch(d, one)
}

// ------------------------------------------------------------------------------------------------ period
export interface ActivityPeriod { from: string | null; to: string | null; label: string; tz: string; compare?: { from: string; to: string; label: string } }

const iso = (n: number) => new Date(n).toISOString()

/**
 * The period of a request: a `range` preset (in `tz`), or `from`/`to`, or none (the whole log). Unlike analytics there
 * is no 400-day cap: the activity log keeps up to 3650 days.
 */
export function parsePeriod(q: Record<string, string | undefined>, now = Date.now()): ActivityPeriod {
  const tz = q.tz || 'UTC'
  if (tz !== 'UTC') parseRange({ range: '24h', tz }) // validates the zone (400 with a hint)
  let from: number | null = null, to: number | null = null, label = 'all'
  if (q.from || q.to) {
    to = q.to ? parseTime(q.to, 'to') : null
    from = q.from ? parseTime(q.from, 'from') : null
    if (from !== null && to !== null && !(from < to)) throw badRequest('from must be before to')
    label = 'custom'
  } else if (q.range) {
    const r = parseRange({ range: q.range, tz }, now)
    from = r.from; to = r.to; label = r.label
  }
  const p: ActivityPeriod = { from: from === null ? null : iso(from), to: to === null ? null : iso(to), label, tz }
  const compare = parseCompare(q, from, to ?? now)
  if (compare) p.compare = { from: iso(compare.from), to: iso(compare.to), label: compare.label }
  return p
}

export function periodSql(p: { from: string | null; to: string | null }): { w: string[]; a: unknown[] } {
  const w: string[] = [], a: unknown[] = []
  if (p.from) { w.push('ts >= ?'); a.push(p.from) }
  if (p.to) { w.push('ts <= ?'); a.push(p.to) }
  return { w, a }
}
export const inPeriod = (e: ActivityEvent, p: { from: string | null; to: string | null }) => (!p.from || e.ts >= p.from) && (!p.to || e.ts <= p.to)

// ------------------------------------------------------------------------------------------------ paging
export const ACTIVITY_SORTS = ['time', 'action', 'actor', 'category', 'count'] as const
export type ActivitySort = typeof ACTIVITY_SORTS[number]
export const SORT_SQL: Record<ActivitySort, string> = { time: 'ts', action: 'action', actor: "LOWER(coalesce(actor_label, ''))", category: 'category', count: 'count' }

/** `after` cursors are "<ts>|<id>" (what lists return as `cursor`); a bare ISO time also works. */
export function parseCursor(v: string | undefined): { ts: string; id: string } | null {
  if (!v) return null
  const [ts, id] = v.split('|')
  if (!ts || !Number.isFinite(Date.parse(ts))) throw badRequest('after must be a cursor from a previous answer ("<time>|<id>") or an ISO time', { after: v.slice(0, 80) })
  return { ts: new Date(Date.parse(ts)).toISOString() === ts ? ts : new Date(Date.parse(ts)).toISOString(), id: id ?? '' }
}
export const cursorOf = (e: Pick<ActivityEvent, 'ts' | 'id'>) => `${e.ts}|${e.id}`
