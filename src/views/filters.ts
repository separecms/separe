// TES-485: saved filters of the activity log and analytics (kinds `activity` and `analytics` of saved_views). A person
// or token saves the filters of a view under a name and applies them later in the Studio, over HTTP or with MCP
// (list_activity savedFilter). Each filter is private to whoever saved it; saving needs read access to that log, and
// every use re-checks it (the list only returns filters of logs the caller can still read).
import { assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (security review)
import type { App } from '../server/context.ts'
import { SepareError, badRequest, unauthorized } from '../lib/errors.ts'
import { principalKey } from '../auth/permissions.ts'
import { orgCaller } from '../organizations/access.ts'
import { ACTIVITY_DIMS, parseActivityDims, parsePeriod } from '../activity/filters.ts'
import { FILTER_DIMS, parseDims, parseRange } from '../analytics/filters.ts'
import { isObj } from '../lib/json.ts'
import { newId } from '../lib/ids.ts'
import { SavedViewStore, type StoredView } from './store.ts'
import type { ViewCaller } from './saved.ts'

export const FILTER_KINDS = ['activity', 'analytics'] as const
export type FilterKind = (typeof FILTER_KINDS)[number]
export interface SavedFilter { id: string; kind: FilterKind; scope: string; name: string; query: Record<string, string>; createdAt: string; updatedAt: string }
const MAX_PER_SCOPE = 50
const PERIOD_KEYS = ['range', 'from', 'to', 'tz']
const KEYS: Record<FilterKind, string[]> = {
  activity: [...ACTIVITY_DIMS, ...ACTIVITY_DIMS.filter((d) => d !== 'q').map((d) => `not.${d}`), ...PERIOD_KEYS],
  analytics: [...FILTER_DIMS, ...FILTER_DIMS.filter((d) => d !== 'q').map((d) => `not.${d}`), ...PERIOD_KEYS, 'compare', 'studio'],
}
const SCOPE_RE = /^(project|organization):([A-Za-z0-9_-]{1,64})$|^instance$/
type Row = StoredView<Record<string, string>>
const out = (r: Row): SavedFilter => ({ id: r.id, kind: r.kind as FilterKind, scope: r.scope, name: r.name, query: r.config, createdAt: r.createdAt, updatedAt: r.updatedAt })

export class SavedFilters {
  app: App
  constructor(app: App) { this.app = app }
  get #store() { return new SavedViewStore(this.app.admin.db) }

  #owner(caller: ViewCaller): string {
    const key = principalKey(caller.principal)
    if (!key) throw unauthorized('Sign in or use a token to save filters')
    return key
  }

  /** May the caller read this log? (403 with what is missing.) */
  #reader(caller: ViewCaller, kind: FilterKind, scope: string) {
    const m = SCOPE_RE.exec(scope)
    if (!m) throw badRequest('scope must be project:<id>, organization:<id> or instance', { scope: scope.slice(0, 80) })
    if (scope === 'instance') { caller.instanceAdmin(); return { level: 'instance' as const } }
    if (m[1] === 'organization') {
      if (kind === 'analytics') throw badRequest('Analytics has no organization view', undefined, 'Use scope project:<id> or instance')
      orgCaller(this.app, caller.principal, m[2], 'administrator', { limited: true }) // TES-714: a saved query; the log it runs filters itself
      return { level: 'organization' as const }
    }
    const a = caller.access(m[2])
    caller.need(a, kind === 'activity' ? 'activity:read' : 'analytics:read')
    return { level: 'project' as const, datasets: a.datasets }
  }
  #readable(caller: ViewCaller, kind: FilterKind, scope: string) { try { this.#reader(caller, kind, scope); return true } catch { return false } }

  /** The query as the list route would parse it (400 for unknown keys and invalid values). */
  #query(kind: FilterKind, level: 'project' | 'organization' | 'instance', q: unknown, datasets?: string[] | null): Record<string, string> {
    if (!q || typeof q !== 'object' || Array.isArray(q)) throw badRequest('query must be an object of filter parameters, e.g. { "via": "mcp", "range": "7d" }')
    const o: Record<string, string> = {}
    for (const [k, v] of Object.entries(q as Record<string, unknown>)) {
      if (v === undefined || v === null || v === '') continue
      if (!KEYS[kind].includes(k)) throw new SepareError(400, 'bad_request', `Unknown ${kind} filter parameter "${k}"`, { details: { parameter: k }, hint: `Parameters: ${KEYS[kind].filter((x) => !x.startsWith('not.')).join(', ')} (and not.<dimension>)` })
      o[k] = Array.isArray(v) ? v.map(String).join(',') : String(v)
      if (o[k].length > 2000) throw badRequest(`${k} is too long`)
    }
    if (kind === 'activity') { parseActivityDims(o, { level }); parsePeriod(o) } else { parseDims(o, { instance: level === 'instance', scope: datasets ?? null }); parseRange(o) }
    return o
  }

  /** One of the caller's filters by id (`scope` narrows the lookup; ids are unique without it); 404 otherwise. */
  #mine(kind: FilterKind, who: string, id: string, scope?: string): Row {
    const r = scope ? this.#store.get<Record<string, string>>(kind, scope, id) : this.#store.owned<Record<string, string>>(kind, who).find((x) => x.id === id) ?? null
    if (!r || r.owner !== who) throw new SepareError(404, 'view_not_found', `Saved filter ${id} not found`, { hint: `GET /v1/views/${kind} (MCP list_views kind ${kind}) lists yours` })
    return r
  }

  /** The caller's filters of a log (`scope`), or of every log of the kind they can still read. */
  list(caller: ViewCaller, kind: FilterKind, scope?: string): { views: SavedFilter[] } {
    const who = this.#owner(caller)
    const rows = this.#store.owned<Record<string, string>>(kind, who).filter((r) => !scope || r.scope === scope)
    return { views: rows.filter((r) => this.#readable(caller, kind, r.scope)).map(out) }
  }

  get(caller: ViewCaller, kind: FilterKind, id: string, scope?: string): { view: SavedFilter } {
    const r = this.#mine(kind, this.#owner(caller), id, scope)
    this.#reader(caller, kind, r.scope)
    return { view: out(r) }
  }

  /**
   * Save a filter. Without an id the name decides: the same name again replaces its query, a new name makes a filter
   * (it needs the `scope`). With an id (one of the caller's filters) the name and the query are replaced.
   */
  save(caller: ViewCaller, kind: FilterKind, id: string | undefined, input: unknown, opts: { scope?: string; dryRun?: boolean } = {}): { view: SavedFilter; created: boolean; dryRun?: true } {
    const who = this.#owner(caller)
    if (!isObj(input)) throw badRequest('Body must be an object: { "name", "query" }')
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 80 || /[\r\n]/.test(name)) throw badRequest('name must be one line of 1 to 80 characters')
    const byId = id === undefined ? null : this.#mine(kind, who, id, opts.scope)
    const scope = byId?.scope ?? opts.scope ?? ''
    const r = this.#reader(caller, kind, scope)
    const query = this.#query(kind, r.level, input.query, 'datasets' in r ? r.datasets : null)
    const store = this.#store
    const named = store.find<Record<string, string>>(kind, scope, who, name)
    const sameName = named && named.name === name ? named : null
    if (byId && sameName && sameName.id !== byId.id) throw new SepareError(409, 'conflict', `You already have a saved ${kind} filter called "${name}"`, { hint: 'Pick another name, or save without an id to replace that one' })
    const existing = byId ?? sameName
    if (!existing && store.count(kind, scope, who) >= MAX_PER_SCOPE) throw new SepareError(409, 'too_many_saved_filters', `At most ${MAX_PER_SCOPE} saved filters per log`, { hint: 'Delete saved filters you no longer use (DELETE /v1/views/<kind>/<id>)' })
    const now = new Date().toISOString()
    const row = { kind, scope, id: existing?.id ?? newId('flt'), owner: who, name, config: query }
    if (opts.dryRun) return { view: out({ ...row, type: null, layout: null, position: 0, createdBy: null, updatedBy: null, createdAt: existing?.createdAt ?? now, updatedAt: now }), created: !existing, dryRun: true }
    return { view: out(store.put(row, null)), created: !existing }
  }

  delete(caller: ViewCaller, kind: FilterKind, id: string, opts: { scope?: string; dryRun?: boolean } = {}): { deleted: boolean; view: SavedFilter; dryRun?: true } {
    assertNotAiDestroy('delete a saved filter', { id }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    const r = this.#mine(kind, this.#owner(caller), id, opts.scope)
    this.#reader(caller, kind, r.scope)
    if (opts.dryRun) return { deleted: false, view: out(r), dryRun: true }
    this.#store.delete(kind, r.scope, id)
    return { deleted: true, view: out(r) }
  }

  /** A saved filter of `ownerKey` by id or name (MCP list_activity savedFilter). */
  find(ownerKey: string, kind: FilterKind, scope: string, idOrName: string): SavedFilter | null {
    const r = this.#store.find<Record<string, string>>(kind, scope, ownerKey, idOrName)
    return r ? out(r) : null
  }
}
