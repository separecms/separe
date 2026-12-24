// 0.34 (TES-365): the activity log's client. One log answers "what happened" for a project, an organization and the
// whole instance: who did what, through which surface (Studio, MCP, API, CLI, automation, plugin), with what outcome.
// normalize() reads the answers tolerantly (and the 0.33
// audit entry shape), so the Studio keeps working while the server's fields settle.
import { api } from './api'
import type { IpPolicyMode } from '@/components/client-details/IpPolicyNote' // TES-823
import { savedViewsApi } from './saved-views'
import { actionLabel } from './identity'
import { readDims } from './list-view'
import { browserTz, RANGES, toPaged, type ApiQuery, type DimFilter, type Paged, type RangeKey } from './analytics-filters'

// ------------------------------------------------------------------------------------------------ wire types
export type ActorKind = 'user' | 'token' | 'agent' | 'system' | 'anonymous'
/** TES-485: actor kinds the filter accepts beyond the stored ones (matched by credential or surface on the server). */
export type DerivedActorKind = 'admin_as_user' | 'project_token' | 'organization_token' | 'instance_token' | 'automation' | 'plugin'
export type Via = 'studio' | 'mcp' | 'api' | 'cli' | 'automation' | 'plugin' | 'webhook' | 'system'
export type Outcome = 'success' | 'denied' | 'failed'
export interface ActivityActor {
  kind: ActorKind; id: string | null; label: string | null; email?: string | null; agent?: { name?: string | null; client?: string | null } | null
  /** TES-371: the person who created the API token (event detail only). */
  createdBy?: { id: string; name: string | null; email: string | null } | null
  /** TES-485/TES-493: the person an administrator acted as ("admin as user"). */
  as?: { id: string; label: string | null } | null
  /** 0.121 (H): the person an agent credential acts for (personal token, OAuth connection or grant); `removed` when the account is gone. */
  onBehalfOf?: { id: string; name: string | null; email: string | null; removed: boolean } | null
  /** 0.121 (H): the credential of an agent or token event (event detail only) and whether it still exists. */
  credential?: { type: string; exists: boolean | null } | null
}
export interface ActivityDoc { id: string; type: string | null; title: string | null; revision?: string | null; changes?: string[] | null; action?: string | null }
export interface ActivityTarget { type: string | null; id: string | null; label: string | null }
export interface ActivityEvent {
  id: string
  /** The (last) time of the event. */
  ts: string
  /** A coalesced edit: its first save (with `count` saves in all). */
  firstTs: string | null
  count: number
  projectId: string | null; projectName: string | null; organizationId: string | null; organizationName: string | null
  dataset: string | null
  category: string
  action: string
  outcome: Outcome
  /** A failure or denial: the code, and (0.121) the message, hint and HTTP status the caller got. */
  error: { code: string; message?: string; hint?: string; status?: number } | null
  via: Via | string
  client: string | null
  tool: string | null
  requestId: string | null
  actor: ActivityActor
  target: ActivityTarget | null
  docType: string | null
  revision: string | null
  summary: string
  changes: string[]
  documents: ActivityDoc[]
  ip: string | null
  userAgent: string | null
  /** TES-700: browser, system, device and country (client details; readers of the log) */
  clientDetails?: import('@/components/client-details/ClientSummary').ClientDetails
  details: Record<string, unknown> | null
  /** Read from an archived month (no detail route). */
  archived?: boolean
  /** 0.121 (H): the other events of the same request (a list read with group=request). */
  folded?: ActivityEvent[]
  /** 0.121 (H): the event as the API returned it (the detail: Copy and Export JSON). */
  raw?: Record<string, unknown>
}
export interface ArchiveMonth {
  month: string; events: number; bytes: number; createdAt: string | null; targets: string[]
  /** The archive's scope (a project id, an organization id or "instance"): an organization or instance page lists several per month. */
  scope: string | null
  /** The download path the server gives (GET …/archives/:month[?scope=]). */
  download: string | null
}
export interface ArchiveInfo { months: ArchiveMonth[]; retentionDays: number | null; archiveMonths: number | null; /** TES-370: false deletes older events instead. */ archiveEnabled: boolean; filtered: boolean }
/** GET/PATCH …/activity/settings: retention and whether older events are archived and for how long. */
export interface ActivitySettings {
  retentionDays: number; archiveMonths: number; archiveEnabled: boolean
  /** TES-485: the categories recorded (security and access always). */
  categories: string[]
  /** TES-485, projects: record agents' MCP read calls as mcp.read events. */
  agentReads?: boolean
}
/** TES-485: what the instance allows (GET …/activity/settings `limits`). */
export interface InstanceLimits { maxRetentionDays: number; requiredCategories: string[]; agentReads: boolean; exports: boolean }
/** TES-485: the instance's logging limits (GET/PUT /v1/instance/logging). */
export interface LoggingLimits {
  activity: { maxRetentionDays: number; requiredCategories: string[]; agentReads: boolean; exports: boolean }
  /** maxLogGb: the size of the request logs of all projects together (GB). */
  analytics: { maxRetentionDays: number; maxLogGb: number; logParams: boolean }
}
export interface ArchiveTarget { id: string; name: string; kind: string }
export interface ActivitySettingsInfo {
  settings: ActivitySettings
  defaults: ActivitySettings
  limits: { retentionDays: [number, number]; archiveMonths: [number, number] }
  /** TES-485: the instance's limits for this level; `level` is project, organization or instance. */
  instanceLimits: InstanceLimits
  level: ActivityScope
  /** TES-823: how addresses are kept here: the client details policy (`ip` of …/client-details). */
  ip: IpPolicyMode
  canManage: boolean
  /** TES-370: where archive files are copied (empty: the data folder only; missing: not shown to this reader). */
  backupTargets?: ArchiveTarget[]
}
export type ActivityPage = Paged<ActivityEvent> & { /** The newest event's cursor: `after=` tails the log from it. */ cursor?: string | null }

// ------------------------------------------------------------------------------------------------ normalizing
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v !== '' && Number.isFinite(+v) ? +v : null)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const OUTCOMES = new Set(['success', 'denied', 'failed'])

/** The category of an action when the server does not say: "document.published" → content. */
export function categoryOf(action: string): string {
  const head = action.split('.')[0]
  const MAP: Record<string, string> = {
    document: 'content', content: 'content', release: 'content', asset: 'media', media: 'media', schema: 'schema',
    member: 'access', invite: 'access', role: 'access', token: 'access', oauth: 'access', auth: 'security', user: 'access',
    project: 'settings', cors: 'settings', webhook: 'settings', analytics: 'settings', email: 'settings', organization: 'settings',
    plugin: 'plugins', automation: 'automations', dataset: 'data', backup: 'data', backup_target: 'data', export: 'data', import: 'data',
    firewall: 'security', agent: 'agents', review: 'agents', activity: 'data',
  }
  return MAP[head] ?? 'system'
}

/** One event from the server (or a 0.33 audit entry), with every field present. */
export function normalize(raw: Record<string, unknown>): ActivityEvent {
  const actor = obj(raw.actor) ?? {}
  const det = obj(raw.details)
  const cred = obj(det?.credential)
  const agent = obj(actor.agent) ?? obj(raw.agent) ?? obj(det?.agent)
  const tgt = obj(raw.target)
  const action = str(raw.action) ?? 'unknown'
  const target: ActivityTarget | null = tgt || raw.targetId
    ? { type: str(tgt?.type ?? raw.targetType), id: str(tgt?.id ?? raw.targetId), label: str(tgt?.label ?? raw.targetLabel ?? raw.target_label) }
    : null
  const docType = str(raw.docType ?? raw.doc_type ?? (target?.type === 'document' ? tgt?.docType : null))
  const outcome = str(raw.outcome)
  const err = obj(raw.error) ?? obj(det?.error)
  const errCode = str(raw.errorCode) ?? str(det?.error)
  const documents = arr(raw.documents ?? det?.documents).map((d) => {
    const o = obj(d) ?? {}
    return { id: str(o.id) ?? '', type: str(o.type ?? o.docType), title: str(o.title ?? o.label), revision: str(o.revision ?? o.rev), changes: arr(o.changes).map(String), action: str(o.action ?? o.kind) }
  }).filter((d) => d.id)
  return {
    id: str(raw.id) ?? '',
    ts: str(raw.ts ?? raw.time ?? raw.createdAt) ?? new Date(0).toISOString(),
    firstTs: str(raw.firstTs ?? raw.first_ts),
    count: Math.max(1, num(raw.count) ?? 1),
    projectId: str(raw.projectId ?? raw.project), projectName: str(raw.projectName),
    organizationId: str(raw.organizationId ?? raw.organization), organizationName: str(raw.organizationName),
    dataset: str(raw.dataset),
    category: str(raw.category) ?? categoryOf(action),
    action,
    outcome: outcome && OUTCOMES.has(outcome) ? (outcome as Outcome) : 'success',
    error: err ? { code: str(err.code) ?? 'error', message: str(err.message) ?? undefined } : errCode ? { code: errCode, message: str(det?.message) ?? undefined, hint: str(det?.hint) ?? undefined, status: num(det?.status) ?? undefined } : null,
    via: str(raw.via) ?? (actor.kind === 'agent' ? 'mcp' : actor.kind === 'token' ? 'api' : actor.kind === 'system' ? 'system' : 'studio'),
    client: str(raw.client ?? cred?.client ?? agent?.client),
    tool: str(raw.tool ?? det?.tool),
    requestId: str(raw.requestId ?? raw.request_id),
    actor: { kind: (str(actor.kind) ?? 'system') as ActorKind, id: str(actor.id), label: str(actor.label ?? actor.name), email: str(actor.email), agent: agent ? { name: str(agent.name ?? agent.label), client: str(agent.client) } : null, createdBy: creatorOf(actor.createdBy),
      as: obj(actor.as) && str(obj(actor.as)!.id) ? { id: str(obj(actor.as)!.id)!, label: str(obj(actor.as)!.label) } : null,
      onBehalfOf: behalfOf(actor.onBehalfOf), credential: obj(actor.credential) && str(obj(actor.credential)!.type) ? { type: str(obj(actor.credential)!.type)!, exists: typeof obj(actor.credential)!.exists === 'boolean' ? obj(actor.credential)!.exists as boolean : null } : null },
    target,
    docType,
    revision: str(raw.revision ?? raw.rev),
    summary: str(raw.summary) ?? fallbackSummary(action, target, documents.length),
    changes: arr(raw.changes ?? raw.fields).map(String),
    documents,
    ip: str(raw.ip), userAgent: str(raw.userAgent ?? raw.user_agent),
    // TES-700: client details' browser, system, device and country (0.121: they were dropped here).
    ...(obj(raw.clientDetails) ? { clientDetails: { browser: str(obj(raw.clientDetails)!.browser), os: str(obj(raw.clientDetails)!.os), device: str(obj(raw.clientDetails)!.device), country: str(obj(raw.clientDetails)!.country), at: str(obj(raw.clientDetails)!.at) ?? "" } } : {}),
    details: det,
    archived: raw.archived === true || undefined,
    ...(Array.isArray(raw.folded) && raw.folded.length ? { folded: raw.folded.map((x) => normalize(obj(x) ?? {})) } : {}),
  }
}
function behalfOf(v: unknown): ActivityActor['onBehalfOf'] {
  const o = obj(v)
  return o && str(o.id) ? { id: str(o.id)!, name: str(o.name), email: str(o.email), removed: o.removed === true } : null
}
function creatorOf(v: unknown): ActivityActor['createdBy'] {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  return typeof o.id === 'string' ? { id: o.id, name: typeof o.name === 'string' ? o.name : null, email: typeof o.email === 'string' ? o.email : null } : null
}

function fallbackSummary(action: string, target: ActivityTarget | null, docs: number): string {
  const label = target?.label ?? target?.id
  const verb = actionLabel(action)
  if (docs > 1) return `${verb} ${docs} documents`
  return label ? `${verb} “${label}”` : verb
}

// ------------------------------------------------------------------------------------------------ labels
export const VIA_LABEL: Record<string, string> = { studio: 'Studio', mcp: 'MCP', api: 'API', cli: 'CLI', automation: 'Automation', plugin: 'Plugin', webhook: 'Webhook', chat: 'Chat', system: 'System' }
export const VIA_HINT: Record<string, string> = {
  studio: 'A person in the Studio', mcp: 'An AI agent over MCP', api: 'An API token (SDK, scripts, your website)', cli: 'The separe CLI',
  automation: 'An automation run', plugin: 'A plugin inside the server', webhook: 'An incoming webhook', chat: 'A person in a team chat (a decision from a card)', system: 'The server itself (scheduled jobs, retention)',
}
export const ACTOR_KIND_LABEL: Record<string, string> = {
  user: 'People', agent: 'Agents', token: 'API tokens', system: 'System', anonymous: 'Anonymous',
  // TES-485: matched by credential or surface (the server derives them).
  admin_as_user: 'Admin as user', project_token: 'Project tokens', organization_token: 'Organization tokens', instance_token: 'Instance tokens', automation: 'Automations', plugin: 'Plugins',
}
export const OUTCOME_LABEL: Record<string, string> = { success: 'Success', denied: 'Denied', failed: 'Failed' }
export const CATEGORY_LABEL: Record<string, string> = {
  content: 'Content', media: 'Media', schema: 'Schema', access: 'Access', settings: 'Settings', plugins: 'Plugins',
  automations: 'Automations', data: 'Data', security: 'Security', agents: 'Agents', system: 'System',
}
const opts = (r: Record<string, string>) => Object.entries(r).map(([value, label]) => ({ value, label }))

// ------------------------------------------------------------------------------------------------ filters
export type ActivityScope = 'project' | 'organization' | 'instance'
export type ActDim = 'category' | 'action' | 'actorKind' | 'actor' | 'via' | 'client' | 'outcome' | 'dataset' | 'docType' | 'targetType' | 'target' | 'project' | 'organization' | 'ip'
export interface ActDimDef { id: ActDim; label: string; hint: string; values?: { value: string; label: string }[]; mono?: boolean; prefix?: boolean; scopes?: ActivityScope[] }
// TES-485: one vocabulary in the Studio, the API (the parameter in brackets), MCP and the docs: Who (actor), Actor kind
// (actorKind), Action, Area (category), Channel (via), Outcome, Dataset, Document type, Project, Organization, IP address
// (ip), Client, Target kind, Target.
export const ACT_DIMS: ActDimDef[] = [
  { id: 'actor', label: 'Who', hint: 'A person (what they did and what agents did for them), an agent or a token', mono: true },
  { id: 'actorKind', label: 'Actor kind', hint: 'People, agents, the kinds of tokens, automations, plugins, admins acting as a user, the system', values: opts(ACTOR_KIND_LABEL) },
  { id: 'action', label: 'Action', hint: 'An action, or a prefix ending in *: document.*, member.*', mono: true, prefix: true },
  { id: 'category', label: 'Area', hint: 'Content, media, schema, access, settings, plugins, automations, data, security, agents', values: opts(CATEGORY_LABEL) },
  { id: 'via', label: 'Channel', hint: 'Studio, MCP, API, CLI, automation, plugin, webhook, chat or system', values: opts(VIA_LABEL) },
  { id: 'client', label: 'Client', hint: 'The MCP client or the tool (Claude Code, Cursor, separe-cli)', mono: true },
  { id: 'outcome', label: 'Outcome', hint: 'Success, denied (permissions) or failed', values: opts(OUTCOME_LABEL) },
  { id: 'dataset', label: 'Dataset', hint: 'The dataset the event touched', mono: true },
  { id: 'docType', label: 'Document type', hint: 'The document type of a content event', mono: true },
  { id: 'targetType', label: 'Target kind', hint: 'document, asset, member, role, token, schema, …', mono: true },
  { id: 'target', label: 'Target', hint: 'One document, asset, member or other target (its id)', mono: true },
  { id: 'project', label: 'Project', hint: 'One project', mono: true, scopes: ['instance', 'organization'] },
  { id: 'organization', label: 'Organization', hint: 'One organization', mono: true, scopes: ['instance'] },
  { id: 'ip', label: 'IP address', hint: 'The address as stored (truncated by default), or a prefix ending in *: 203.0.113.*', mono: true },
]
export const ACT_DIM = Object.fromEntries(ACT_DIMS.map((d) => [d.id, d])) as Record<ActDim, ActDimDef>
export const dimsFor = (scope: ActivityScope) => ACT_DIMS.filter((d) => !d.scopes || d.scopes.includes(scope))
export const actValueLabel = (dim: string, v: string) => ACT_DIM[dim as ActDim]?.values?.find((x) => x.value === v)?.label ?? (dim === 'actor' ? actorNames.get(v) : undefined) ?? (v === '' ? '(none)' : v)

/**
 * TES-716: the names of people, agents and tokens the Studio has seen in events and in the Who suggestions, so a Who
 * chip reads "Who is Jana" rather than her id.
 */
const actorNames = new Map<string, string>()
const remember = (id: string | null | undefined, name: string | null | undefined) => { if (id && name && actorNames.size < 5000) actorNames.set(id, name) }
/** TES-716: the Who suggestions in groups, people first ("People", "Agents", …), each kind's values by count. */
export const ACTOR_GROUPS: Record<string, string> = { user: 'People', agent: 'Agents', token: 'API tokens', system: 'System', anonymous: 'Anonymous' }
const GROUP_RANK = Object.keys(ACTOR_GROUPS)

export const ACTIVITY_DEFAULT_RANGE: RangeKey = '7d'
export const ACTIVITY_RANGES = RANGES
export interface ActivityFilters {
  range: RangeKey | null; from?: string; to?: string; tz: string
  dims: Partial<Record<ActDim, DimFilter>>
  q?: string
  /** An archived month being searched (read-only). */
  archive?: string
}
/** URL parameters that are view state, not filters. */
export const ACT_VIEW_PARAMS = new Set(['page', 'pageSize', 'live'])

export function readActivityFilters(params: URLSearchParams): ActivityFilters {
  const r = params.get('range')
  const from = params.get('from') || undefined, to = params.get('to') || undefined
  const range = RANGES.some((x) => x.id === r) ? (r as RangeKey) : from ? null : ACTIVITY_DEFAULT_RANGE
  const dims = readDims(params, ACT_DIMS.map((d) => ({ id: d.id, exclude: true }))) as ActivityFilters['dims']
  const archive = params.get('archive')
  return { range, from: range ? undefined : from, to: range ? undefined : to, tz: params.get('tz') || browserTz, dims, q: params.get('q') || undefined, archive: archive && /^\d{4}-\d{2}$/.test(archive) ? archive : undefined }
}

/** The API parameters of the filters. An archived month replaces the period (the whole month is searched). */
export function activityQuery(f: ActivityFilters, scope: ActivityScope): ApiQuery {
  const out: ApiQuery = f.archive ? { archive: f.archive } : f.range ? { range: f.range } : { from: f.from, to: f.to }
  out.tz = f.tz
  for (const d of dimsFor(scope)) {
    const v = f.dims[d.id]
    if (v?.in.length) out[d.id] = v.in.join(',')
    if (v?.not.length) out[`not.${d.id}`] = v.not.join(',')
  }
  if (f.q) out.q = f.q
  return out
}
export const activeActivityFilters = (f: ActivityFilters) => Object.values(f.dims).reduce((n, v) => n + (v?.in.length ?? 0) + (v?.not.length ?? 0), 0) + (f.q ? 1 : 0)

// ------------------------------------------------------------------------------------------------ API
const qs = (q: ApiQuery) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  return p.toString()
}
const LIMITS = { retentionDays: [7, 3650] as [number, number], archiveMonths: [0, 1200] as [number, number] }
function settingsOf(v: unknown, def: ActivitySettings): ActivitySettings {
  const o = obj(v) ?? {}
  const arch = obj(o.archive)
  const enabled = typeof o.archiveEnabled === 'boolean' ? o.archiveEnabled : def.archiveEnabled
  const cats = Array.isArray(o.categories) ? o.categories.map(String) : def.categories
  return { retentionDays: num(o.retentionDays) ?? def.retentionDays, archiveMonths: num(o.archiveMonths ?? arch?.months) ?? def.archiveMonths, archiveEnabled: enabled, categories: cats,
    ...(typeof o.agentReads === 'boolean' ? { agentReads: o.agentReads } : {}) }
}
export const ALL_CATEGORIES = Object.keys(CATEGORY_LABEL)
function toSettings(raw: Record<string, unknown>): ActivitySettingsInfo {
  const defaults = settingsOf(raw.defaults, { retentionDays: 90, archiveMonths: 60, archiveEnabled: true, categories: Object.keys(CATEGORY_LABEL) })
  const targets = Array.isArray(raw.backupTargets) ? raw.backupTargets.map((t) => { const o = obj(t) ?? {}; return { id: str(o.id) ?? '', name: str(o.name) ?? '', kind: str(o.kind) ?? '' } }).filter((t) => t.id) : undefined
  const l = obj(raw.limits) ?? {}
  const instanceLimits: InstanceLimits = { maxRetentionDays: num(l.maxRetentionDays) ?? LIMITS.retentionDays[1], requiredCategories: Array.isArray(l.requiredCategories) ? l.requiredCategories.map(String) : ['security', 'access'],
    agentReads: l.agentReads !== false, exports: l.exports !== false }
  const level = (str(raw.level) ?? 'project') as ActivityScope
  const ipMode = str(obj(raw.ip)?.mode)
  return { settings: settingsOf(raw.settings ?? raw, defaults), defaults, limits: { ...LIMITS, retentionDays: [LIMITS.retentionDays[0], Math.min(LIMITS.retentionDays[1], instanceLimits.maxRetentionDays)] }, instanceLimits, level,
    ip: ipMode === 'hashed' || ipMode === 'none' ? ipMode : 'truncated',
    canManage: raw.canManage !== false, ...(targets ? { backupTargets: targets } : {}) }
}
function toArchive(raw: Record<string, unknown>): ArchiveInfo {
  const list = arr(raw.archives ?? raw.months ?? raw.items)
  const st = obj(raw.settings)
  return {
    months: list.map((m) => {
      const o = obj(m) ?? {}
      return { month: str(o.month) ?? '', events: num(o.events ?? o.count) ?? 0, bytes: num(o.bytes ?? o.size) ?? 0, createdAt: str(o.createdAt), targets: arr(o.targets).map((t) => (typeof t === 'string' ? t : str(obj(t)?.name ?? obj(t)?.label ?? obj(t)?.id) ?? '')).filter(Boolean), scope: str(o.scope), download: str(o.download) }
    }).filter((m) => m.month).sort((a, b) => b.month.localeCompare(a.month) || String(a.scope).localeCompare(String(b.scope))),
    retentionDays: num(st?.retentionDays), archiveMonths: num(st?.archiveMonths), archiveEnabled: st?.archiveEnabled !== false, filtered: raw.filtered === true,
  }
}

const toPage = (q: { page?: number; pageSize?: number }) => (r: Record<string, unknown>): ActivityPage => {
  const raw = Array.isArray(r.items) ? r : { ...r, items: r.events ?? r.entries ?? [] }
  const p = toPaged<Record<string, unknown>>(raw, 'items', q)
  const items = p.items.map(normalize)
  for (const e of items) { remember(e.actor.id, e.actor.label); remember(e.actor.onBehalfOf?.id, e.actor.onBehalfOf?.name) }
  return { ...p, items, cursor: str(r.cursor) }
}

/** The activity client for a base path: a project's, an organization's or the instance's. */
export function activityApi(base: string) {
  const get = <T,>(sub: string, q?: ApiQuery) => api<T>(`${base}${sub}`, q ? { query: q } : {})
  return {
    base,
    list: (q: ApiQuery & { page?: number; pageSize?: number }) => get<Record<string, unknown>>('', q).then(toPage(q)),
    /** Events changed since a cursor, oldest first (live polling): `{ events, cursor }`. */
    tail: (q: ApiQuery & { after: string }) => get<Record<string, unknown>>('', q).then((r) => ({ events: arr(r.events ?? r.items).map((e) => normalize(e as Record<string, unknown>)), cursor: str(r.cursor) })),
    /** One document's events, for anyone who can read it (the History sheet). Only for a project base. */
    document: (id: string, q: ApiQuery & { dataset: string; page?: number; pageSize?: number }) => get<Record<string, unknown>>(`/documents/${encodeURIComponent(id)}`, q).then(toPage(q)),
    event: (id: string) => get<Record<string, unknown>>(`/${encodeURIComponent(id)}`).then((r) => { const raw = (obj(r.event) ?? r) as Record<string, unknown>; return { ...normalize(raw), raw } }),
    facets: (dim: string, q: ApiQuery, limit = 50) => get<Record<string, unknown>>('/facets', { ...q, dim, limit }).then((r) => {
      const f = obj(r.facets)
      const values = arr(f ? f[dim] : r.items ?? r.values).map((x) => {
        const o = obj(x) ?? {}
        const value = o.value == null ? '(none)' : String(o.value), label = str(o.label) ?? undefined, count = num(o.count) ?? 0
        if (dim !== 'actor') return { value, label, count }
        // TES-716: people first, then agents and tokens; a person's count includes what agents did for them.
        remember(value, label)
        const kind = str(o.kind) ?? 'system', behalf = num(o.onBehalf) ?? 0
        return { value, label, count, group: ACTOR_GROUPS[kind] ?? 'Other', rank: GROUP_RANK.indexOf(kind) < 0 ? GROUP_RANK.length : GROUP_RANK.indexOf(kind),
          note: behalf ? (behalf === count ? 'Only agents acted for them' : `${behalf.toLocaleString('en')} by agents for them`) : undefined }
      })
      return dim === 'actor' ? values.sort((a, b) => ((a as { rank: number }).rank - (b as { rank: number }).rank) || b.count - a.count) : values
    }),
    /** Server-Sent Events: `activity` events (one event each); same filters, `after` to resume. */
    liveUrl: (q: ApiQuery) => `${base}/live?${qs(q)}`,
    exportUrl: (format: string, q: ApiQuery) => `${base}/export?${qs({ ...q, format, page: undefined, pageSize: undefined })}`,
    archive: () => get<Record<string, unknown>>('/archives').then(toArchive),
    archiveUrl: (m: Pick<ArchiveMonth, 'month' | 'download'>) => m.download ?? `${base}/archives/${encodeURIComponent(m.month)}`,
    settings: () => get<Record<string, unknown>>('/settings').then(toSettings),
    /** PATCH …/settings with every setting (`null` values fall back to the defaults). */
    saveSettings: (s: ActivitySettings, level: ActivityScope = 'project') => {
      // TES-485: every category is null (all, including ones added later); agentReads is a project setting.
      const { agentReads, categories, ...rest } = s
      const body = { ...rest, categories: Object.keys(CATEGORY_LABEL).every((c) => categories.includes(c)) ? null : categories, ...(level === 'project' ? { agentReads: !!agentReads } : {}) }
      return api<Record<string, unknown>>(`${base}/settings`, { method: 'PATCH', body }).then(toSettings)
    },
  }
}
export type ActivityApi = ReturnType<typeof activityApi>

/** TES-485: the instance's logging limits (instance admins). */
export interface LoggingInfo { limits: LoggingLimits; stored: Partial<LoggingLimits>; defaults: LoggingLimits
  /** What the request logs of all projects take. deletesFrom: an upgraded server over the default limit keeps them until then. */
  requestLog?: { bytes: number; limitBytes: number; completeSince?: string; limitedBy?: 'size'; deletesFrom?: string } | null
}
export const loggingApi = {
  get: () => api<LoggingInfo>('/v1/instance/logging'),
  save: (limits: LoggingLimits | null) => api<LoggingInfo>('/v1/instance/logging', { method: 'PUT', body: limits }),
}

// ------------------------------------------------------------------------------------------------ saved filters (TES-485)
export interface SavedFilter { id: string; kind: 'activity' | 'analytics'; scope: string; name: string; query: Record<string, string>; createdAt: string; updatedAt: string }
/** Saved filters are saved views of the kinds activity and analytics (TES-517; admin/src/lib/saved-views.ts). */
const filtersOf = (kind: SavedFilter['kind'], scope: string) => savedViewsApi<SavedFilter>(kind, { scope })
export const savedFiltersApi = {
  list: (kind: SavedFilter['kind'], scope: string) => filtersOf(kind, scope).list(),
  save: (kind: SavedFilter['kind'], scope: string, name: string, query: Record<string, string>) => filtersOf(kind, scope).save({ name, query }).then((r) => r.view),
  remove: (f: SavedFilter) => filtersOf(f.kind, f.scope).remove(f.id),
}

export const activityKeys = {
  all: (scope: string) => ['activity', scope] as const,
  of: (scope: string, kind: string, q?: unknown) => ['activity', scope, kind, q] as const,
}
