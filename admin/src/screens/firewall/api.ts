// WS-W (TES-266): firewall API client for the Studio (project: /v1/projects/:pid/firewall, instance: /v1/instance/firewall).
import { api } from '@/lib/api'

export type Mode = 'off' | 'monitor' | 'enforce'
export type Action = 'allow' | 'block' | 'rate_limit' | 'log'
export type Layer = 'cms' | 'site' | 'both'

export interface Match {
  ip?: string[]
  country?: string[]
  userAgent?: string[]
  userAgentList?: string[]
  emptyUserAgent?: boolean
  path?: string[]
  routeGroup?: string[]
  method?: string[]
  principal?: string[]
  tokenId?: string[]
  missingHeaders?: string[]
  not?: Omit<Match, 'not'>
}
export interface Rule {
  id: string
  description?: string
  enabled?: boolean
  action: Action
  layer?: Layer
  match: Match
  rateLimit?: { requests: number; windowSeconds: number; by?: 'ip' | 'principal' | 'global' }
  /** TES-764: block rules on the CMS layer ban an anonymous client after `hits` matches within `windowSeconds`. */
  ban?: { hits: number; windowSeconds: number; banSeconds: number }
}
export interface AutoBan { enabled: boolean; statuses: number[]; threshold: number; windowSeconds: number; banSeconds: number; persist: boolean }
export interface Settings { mode: Mode; presets: string[]; rules: Rule[]; autoBan: AutoBan; updatedAt?: string; updatedBy?: string }
/** `tradeoff`: what turning the preset on costs, one line (TES-331: the AI presets); `warning` when it costs visibility. */
export interface Preset { id: string; title: string; description: string; tradeoff?: string; tradeoffLevel?: 'info' | 'warning'; rules: Rule[] }
/** The curated user-agent lists in use (TES-269): built-in, or a newer lists document from a file, the API or a URL. */
export interface ListsInfo {
  version: string; source: 'builtin' | 'file' | 'url' | 'api'; builtinVersion: string; url?: string; updatedAt?: string; updatedBy?: string
  replaced: string[]; urlConfigured: boolean; names: Record<string, number>
  /** WS-R: entries per list from public sources, and the selected sources. */
  added?: Record<string, number>; sources?: { selected: string[]; appliedAt?: string; appliedBy?: string }
}
/** WS-R: public list sources (ai.robots.txt, crawler-user-agents). */
export interface ListSource { id: string; title: string; description: string; url: string; homepage: string; licence: string; licenceUrl: string; attribution: string; lists: string[]; enabled: boolean }
export interface SourceVersion { url: string; etag?: string; sha256: string; bytes: number; fetchedAt: string }
export interface SourceCheck {
  id: string; title: string; status: 'ok' | 'error'; version: SourceVersion | null; total?: number; entries?: number; merged: number
  skipped: Record<string, number>; error?: { code: string; message: string }; kept?: number
}
export interface DiffEntry { pattern: string; source: string; category?: string; token?: string }
export type Counts = Record<string, { added: number; removed: number }>
export interface ListsCheck {
  id: string; checkedAt: string; expiresAt: string; upToDate: boolean; selected: string[]; sources: SourceCheck[]
  custom?: { url: string; status: 'ok' | 'unchanged' | 'outdated' | 'error'; version?: string; error?: { code: string; message: string } }
  counts: Counts; diff: Record<string, { added: DiffEntry[]; removed: DiffEntry[] }>
  skipped: { source: string; name: string; reason: string; detail?: string }[]; skippedTotal: number; skipReasons: Record<string, string>
}
export interface LastCheck {
  id: string; checkedAt: string; checkedBy: string | null; upToDate: boolean; selected: string[]; counts: Counts; skippedTotal: number; appliedAt?: string
  sources: { id: string; status: 'ok' | 'error'; version: SourceVersion | null; error?: { code: string; message: string }; merged: number }[]
}
export interface ListSourcesInfo {
  sources: ListSource[]; selected: string[]; custom: { configured: boolean; url?: string }; lastCheck: LastCheck | null
  applied: { appliedAt: string; appliedBy?: string; checkId: string; selected: string[]; versions: Record<string, SourceVersion>; added: Record<string, number> } | null
  pending: { checkId: string; checkedAt: string; expiresAt: string; counts: Counts } | null
  lists: ListsInfo
}
export interface ListsApply { changed: boolean; upToDate?: boolean; checkId: string; lists: ListsInfo; counts: Counts; note?: string }
export interface ListsHistoryEntry { id: string; at: string; action: string; actor: { kind: string; id: string | null; label: string | null }; details: Record<string, any> }
export interface ListsUpdate { dryRun?: boolean; changed: boolean; lists: ListsInfo; previous?: ListsInfo; diff: Record<string, { added: string[]; removed: string[] }>; note?: string }
export interface Catalog { presets: Preset[]; lists: ListsInfo; routeGroups: string[]; principals: string[]; geoip: boolean; layers: Layer[] }
export interface SharedInfo { backend: 'memory' | 'sqlite'; intervalMs?: number; syncs?: number; skipped?: number; errors?: number; lastSyncAt?: string | null; lastSyncMs?: number }
export interface Status { mode: Mode; enforcing: boolean; bans: number; shared?: SharedInfo }
export interface FirewallInfo { firewall: Settings; status: Status; catalog: Catalog; canWrite: boolean }

export interface FwEvent {
  id: number; at: string; scope: string; layer: 'cms' | 'site'; action: 'block' | 'rate_limit' | 'log' | 'allow' | 'ban'; ruleId: string; reason?: string; monitor?: boolean
  ip?: string; method?: string; path?: string; userAgent?: string; country?: string; count?: number
}
export interface Ban { scope: string; ip: string; reason: string; auto: boolean; createdAt: number; until: number }

export interface TraceEntry { ruleId: string; source: string; presetId?: string; action?: Action; description?: string; result: 'match' | 'no_match' | 'not_reached'; detail?: string }
export interface ScopeResult {
  scope: 'instance' | 'project'; mode: Mode; enforced: boolean
  decision: { action: Action; ruleId: string; reason?: string; note?: string; banned?: boolean } | null
  logs: string[]; rateLimits: { ruleId: string; note: string }[]; trace: TraceEntry[]
}
export interface TestResult { request: { ip: string; path: string; method: string; group: string; projectId: string | null; country: string | null; layer: 'cms' | 'site' }; outcome: string; scopes: ScopeResult[] }
export interface TestInput { ip?: string; userAgent?: string | null; path?: string; method?: string; principal?: string; layer?: 'cms' | 'site'; country?: string; settings?: Partial<Settings> }

export function firewallApi(base: string) {
  return {
    base,
    get: () => api<FirewallInfo>(base),
    save: (patch: Partial<Settings> & { dryRun?: boolean }) => api<{ firewall: Settings; status: Status }>(base, { method: 'PATCH', body: patch }),
    test: (input: TestInput) => api<TestResult>(`${base}/test`, { body: input }),
    events: (q: { limit?: number; action?: string } = {}) => api<{ events: FwEvent[]; counters: Record<string, Record<string, number>> }>(`${base}/events`, { query: q }),
    bans: () => api<{ bans: Ban[] }>(`${base}/bans`).then((r) => r.bans),
    ban: (body: { ip: string; seconds: number; reason?: string }) => api<{ ban: Ban }>(`${base}/bans`, { body }),
    unban: (ip: string) => api<{ removed: boolean }>(`${base}/bans`, { method: 'DELETE', query: { ip } }),
    /** Instance only: download SEPARE_FIREWALL_LISTS_URL ({}), or go back to the built-in lists ({ reset: true }). */
    updateLists: (body: { reset?: boolean; dryRun?: boolean; force?: boolean }) => api<ListsUpdate>(`${base}/lists`, { body }),
    /** Instance only (WS-R): public list sources, the dry-run check, apply and the activity log. */
    listSources: () => api<ListSourcesInfo>(`${base}/lists/sources`),
    setListSources: (sources: string[]) => api<ListSourcesInfo>(`${base}/lists/sources`, { method: 'PUT', body: { sources } }),
    checkLists: () => api<ListsCheck>(`${base}/lists/check`, { body: {} }),
    applyLists: (checkId: string) => api<ListsApply>(`${base}/lists/apply`, { body: { checkId } }),
    listsHistory: (limit = 20) => api<{ entries: ListsHistoryEntry[] }>(`${base}/lists/history`, { query: { limit } }).then((r) => r.entries),
  }
}
export type FirewallApi = ReturnType<typeof firewallApi>

export const ACTION_LABEL: Record<string, string> = { allow: 'Allow', block: 'Block', rate_limit: 'Rate limit', log: 'Log', ban: 'Ban' }
export const LAYER_LABEL: Record<Layer, string> = { cms: 'CMS API', site: 'Website', both: 'CMS + website' }
export const GROUP_LABEL: Record<string, string> = {
  delivery: 'Delivery reads', query: 'GROQ queries', mutate: 'Mutations', assets: 'Images & files', forms: 'Form posts', auth: 'Sign-in & OAuth',
  mcp: 'MCP', studio: 'Studio', management: 'Management API', other: 'Other',
}
export const PRINCIPAL_LABEL: Record<string, string> = { anonymous: 'Anonymous', user: 'Signed-in users', token: 'API tokens', agent: 'Agents (MCP)' }

/** Tailwind classes for an action badge. */
export function actionTone(a: string, monitor?: boolean): string {
  if (monitor) return 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
  switch (a) {
    case 'allow': return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
    case 'block': case 'ban': return 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
    case 'rate_limit': return 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
    default: return 'border-border bg-muted text-muted-foreground'
  }
}

export const LISTS_SOURCE_LABEL: Record<ListsInfo['source'], string> = { builtin: 'built into this release', file: 'updated from a file', url: 'updated from the lists URL', api: 'updated over the API' }

export const duration = (s: number) => (s >= 86400 ? `${Math.round(s / 8640) / 10} d` : s >= 3600 ? `${Math.round(s / 360) / 10} h` : s >= 60 ? `${Math.round(s / 6) / 10} min` : `${s} s`)

/** One-line summary chips of a rule's conditions. */
export function matchSummary(m: Match): string[] {
  const out: string[] = []
  const list = (xs: string[] | undefined, n = 2) => (xs ? xs.slice(0, n).join(', ') + (xs.length > n ? ` +${xs.length - n}` : '') : '')
  if (m.ip) out.push(`IP ${list(m.ip)}`)
  if (m.country) out.push(`Country ${list(m.country, 4)}`)
  if (m.userAgentList) out.push(`UA list: ${m.userAgentList.join(', ')}`)
  if (m.userAgent) out.push(`UA ${list(m.userAgent)}`)
  if (m.emptyUserAgent === true) out.push('No user agent')
  if (m.emptyUserAgent === false) out.push('Has user agent')
  if (m.path) out.push(`Path ${list(m.path)}`)
  if (m.routeGroup) out.push(m.routeGroup.map((g) => GROUP_LABEL[g] ?? g).join(', '))
  if (m.method) out.push(m.method.join(', '))
  if (m.principal) out.push(m.principal.map((p) => PRINCIPAL_LABEL[p] ?? p).join(', '))
  if (m.tokenId) out.push(`Token ${list(m.tokenId)}`)
  if (m.missingHeaders) out.push(`Missing ${m.missingHeaders.join(', ')}`)
  if (m.not) out.push(`except ${matchSummary(m.not).join(' · ')}`)
  return out
}
