// TES-767: Server admin › Security › Sign-ins (core) and Live traffic (the firewall module): the API, the shapes it
// answers with, and the words and tones of results, methods and hit types. The routes are src/server/routes/security.ts.
import { Ban as BanIcon, Bot, Sparkles, TriangleAlert, User, type LucideIcon } from 'lucide-react'
import { api } from './api'
import { RANGES, type ApiQuery } from './analytics-filters'
import type { FilterDimDef } from '@/components/app/filter-bar'
import type { UrlFilterSpec } from './url-filters'
import type { Tone } from './tone'

export type SecurityScreen = 'sign-ins' | 'traffic'

export interface UaReading {
  browser: string; version: string | null; os: string | null; device: string; class: UaClass; label: string
  bot: { name: string; list: string; category: string } | null
}
export type UaClass = 'browser' | 'bot' | 'ai' | 'tool' | 'unknown'
export type Hit = 'person' | 'bot' | 'agent' | 'warning' | 'blocked'

export interface SecurityEvent {
  id: string; time: string; lastTime: string; count: number
  kind: 'sign_in' | 'firewall' | 'probe' | 'denied' | 'ban' | 'request'; action: string; hit: Hit
  result: string | null; method: string | null; factor: string | null
  userId: string | null; userName?: string | null; account: string | null
  ip: string | null; network: string | null; hostName?: string | null; country: string | null
  userAgent: string | null; uaClass: UaClass | null; ua: UaReading
  httpMethod: string | null; path: string | null; status: number | null; rule: string | null; scope: string | null
  requestId: string | null; sessionId: string | null; auditId: string | null
  details: Record<string, unknown> | null
  label: string; sentence: string
}
export interface RangeOut { from: string; to: string; interval?: number }
export interface EventPage {
  events: SecurityEvent[]; page: number; pageSize: number; total: number; pages: number
  range: RangeOut; filters: Record<string, unknown>
  /** All traffic (the analytics request log): the filters it cannot apply. */
  all?: boolean; ignoredFilters?: string[]; note?: string
}
export interface TopValue { value: string | null; label?: string | null; count: number; class?: UaClass }
export interface Summary {
  range: RangeOut; totals: Record<string, number>
  timeline: ({ time: string } & Record<string, number | string>)[]
  top: Record<string, TopValue[]>
}
export interface ClientBan { scope: string | null; target: string; reason: string; auto: boolean; since: string; until: string; hits: number }
export interface ClientDetail {
  ip: string; network: string | null; hostName: string | null; reverseDns: 'looked_up' | 'off'
  country: string | null; city: string | null; region: string | null; asn: string | null
  counts: { lastHour: number; last24h: number; failed24h: number; failedLastHour: number; signIns24h: number; total: number; byKind: Record<string, number> }
  firstSeen: string | null; lastSeen: string | null
  network24h: { last24h: number; failed24h: number; accounts: number } | null
  accounts: { account: string; userId: string | null; count: number; lastSeen: string }[]; accountsTotal: number
  account?: { address: string; ips: { ip: string; country: string | null; count: number; failed: number; lastSeen: string }[]; ipsTotal: number }
  userAgents: (UaReading & { userAgent: string; count: number })[]
  lastDecision: { time: string; action: string; rule: string | null; scope: string | null } | null
  firewall: { bans: ClientBan[]; rules: { scope: string | null; ruleId: string; action: string; entry: string }[]; key: string; instanceMode: string }
  retentionDays: number
}
export interface Rdap { network: string | null; name: string | null; handle: string | null; country: string | null; owner: string | null; abuse: string | null; range: string | null; registry: string | null; source: string; cached: boolean }
export type Duration = '1h' | '24h' | '7d' | 'permanent'
export interface BlockBody { target: string; scope?: string; duration?: Duration; reason?: string; mode?: 'monitor' | 'enforce'; dryRun?: boolean }
export interface BlockResult {
  dryRun: boolean
  plan: { target: string; scope: string; duration: Duration; reason: string; until: string | null; kind: 'ban' | 'rule'; ruleId?: string; modeChange?: { from: string; to: string } }
  preview: { since: string; securityEvents: number; requests: number | null; note: string }
  mode: string; effective: boolean; warning?: string
}
export interface UnblockResult { dryRun: boolean; plan: { target: string; scope: string; ban: boolean; rule: boolean } }
export interface Ban { scope: string; target: string; reason: string; auto: boolean; since: string; until: string; hits: number }
export interface SecuritySettings {
  retentionDays: number; reverseDns: boolean; traffic: boolean
  /** The alert about a spike of failed sign-ins: failures in `alertMinutes`, on the whole server or against one account. */
  alerts: boolean; alertMinutes: number; alertServerFailures: number; alertAccountFailures: number
}
/** A sign-in or a failed attempt of a member, as an organization's administrators see it (src/security/organization.ts). */
export interface MemberSignIn {
  time: string; lastTime: string; count: number; user: { id: string; name: string; email: string }
  result: string | null; label: string; method: string | null; factor: string | null
  client: { browser: string | null; os: string | null }; address: string | null; country: string | null
}
export interface MemberSignInPage { signIns: MemberSignIn[]; page: number; pageSize: number; total: number; pages: number; range: RangeOut; retentionDays: number }

const S = '/v1/instance/security'
const F = '/v1/instance/firewall'
const base = (screen: SecurityScreen) => (screen === 'sign-ins' ? `${S}/sign-ins` : `${F}/traffic`)
const qs = (q: ApiQuery) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  return p.toString()
}
const enc = encodeURIComponent

export const securityApi = {
  list: (screen: SecurityScreen, q: ApiQuery) => api<EventPage>(base(screen), { query: q }),
  summary: (screen: SecurityScreen, q: ApiQuery) => api<Summary>(`${base(screen)}/summary`, { query: q }),
  facets: (screen: SecurityScreen, dim: string, q: ApiQuery) => api<{ values: { value: string; count: number }[] }>(`${base(screen)}/facets`, { query: { ...q, dim, page: undefined, pageSize: undefined } }).then((r) => r.values),
  exportUrl: (screen: SecurityScreen, format: string, q: ApiQuery) => `${base(screen)}/export?${qs({ ...q, format, page: undefined, pageSize: undefined })}`,
  liveUrl: (screen: SecurityScreen, q: ApiQuery) => `${base(screen)}/live?${qs(q)}`,
  client: (ip: string, account?: string | null) => api<{ client: ClientDetail }>(`${S}/clients/${enc(ip)}`, { query: { account: account ?? undefined } }).then((r) => r.client),
  rdap: (ip: string) => api<{ ip: string; rdap: Rdap }>(`${S}/clients/${enc(ip)}/rdap`).then((r) => r.rdap),
  block: (body: BlockBody) => api<BlockResult>(`${F}/block`, { method: 'POST', body }),
  unblock: (body: { target: string; scope?: string; dryRun?: boolean }) => api<UnblockResult>(`${F}/unblock`, { method: 'POST', body }),
  allow: (body: { target: string; scope?: string; reason?: string }) => api(`${F}/allow`, { method: 'POST', body }),
  bans: () => api<{ bans: Ban[] }>(`${F}/bans/all`).then((r) => r.bans),
  memberSignIns: (oid: string, q: ApiQuery) => api<MemberSignInPage>(`/v1/organizations/${enc(oid)}/sign-ins`, { query: q }),
  settings: () => api<{ settings: SecuritySettings }>(`${S}/settings`).then((r) => r.settings),
  saveSettings: (patch: Partial<SecuritySettings>) => api<{ settings: SecuritySettings; changed: string[] }>(`${S}/settings`, { method: 'PATCH', body: patch }),
  revokeSession: (userId: string, sessionId: string) => api(`/v1/instance/users/${enc(userId)}/sessions/${enc(sessionId)}`, { method: 'DELETE' }),
}

export const securityKeys = {
  all: ['security'] as const,
  of: (...parts: unknown[]) => ['security', ...parts] as const,
}

// ------------------------------------------------------------------------------------------------ words and tones
export const RESULTS: { value: string; label: string; tone: Tone }[] = [
  { value: 'success', label: 'Signed in', tone: 'ok' },
  { value: 'password', label: 'Wrong password', tone: 'warn' },
  { value: 'unknown_account', label: 'Unknown account', tone: 'warn' },
  { value: 'account_disabled', label: 'Account disabled', tone: 'muted' },
  { value: 'account_inactive', label: 'Not activated', tone: 'muted' },
  { value: 'two_factor', label: 'Two-factor failed', tone: 'warn' },
  { value: 'locked', label: 'Locked out', tone: 'bad' },
  { value: 'rate_limited', label: 'Too many attempts', tone: 'bad' },
  { value: 'link_expired', label: 'Link expired', tone: 'warn' },
  { value: 'link_used', label: 'Link reused', tone: 'warn' },
  { value: 'link_invalid', label: 'Link invalid', tone: 'warn' },
  { value: 'other_browser', label: 'Link in another browser', tone: 'warn' },
  { value: 'address_not_allowed', label: 'Address not allowed', tone: 'bad' },
  { value: 'sso_refused', label: 'Single sign-on refused', tone: 'warn' },
]
export const RESULT = Object.fromEntries(RESULTS.map((r) => [r.value, r])) as Record<string, (typeof RESULTS)[number]>

export const METHODS: { value: string; label: string }[] = [
  { value: 'password', label: 'Password' }, { value: 'magic_link', label: 'Sign-in link' }, { value: 'sso', label: 'Single sign-on' }, { value: 'password_reset', label: 'Password reset' },
  { value: 'invitation', label: 'Invitation' }, { value: 'setup', label: 'Server setup' }, { value: 'link', label: 'Email link' }, { value: 'site_address_handoff', label: 'Address change' },
]
export const FACTORS: { value: string; label: string }[] = [{ value: 'totp', label: 'Authenticator code' }, { value: 'recovery_code', label: 'Recovery code' }, { value: '(none)', label: 'No second factor' }]
export const KINDS: { value: string; label: string }[] = [
  { value: 'sign_in', label: 'Sign-in' }, { value: 'firewall', label: 'Firewall decision' }, { value: 'probe', label: 'Probe' }, { value: 'denied', label: 'Refused' }, { value: 'ban', label: 'Ban' },
]
export const UA_CLASSES: { value: UaClass; label: string }[] = [
  { value: 'browser', label: 'Browser' }, { value: 'bot', label: 'Bot or crawler' }, { value: 'ai', label: 'AI bot' }, { value: 'tool', label: 'Tool or script' }, { value: 'unknown', label: 'No user agent' },
]
/** A hit in Live traffic: icon and word, never colour alone. */
export const HITS: Record<Hit, { label: string; icon: LucideIcon; tone: Tone; hint: string }> = {
  person: { label: 'Person', icon: User, tone: 'none', hint: 'A browser' },
  bot: { label: 'Bot', icon: Bot, tone: 'info', hint: 'A crawler, a monitor or a script' },
  agent: { label: 'Agent', icon: Sparkles, tone: 'violet', hint: 'An AI agent or assistant' },
  warning: { label: 'Warning', icon: TriangleAlert, tone: 'warn', hint: 'Refused, probed a secret path, or matched a monitor rule' },
  blocked: { label: 'Blocked', icon: BanIcon, tone: 'bad', hint: 'Blocked or rate limited by the firewall' },
}
export const HIT_ORDER: Hit[] = ['person', 'bot', 'agent', 'warning', 'blocked']

export const methodLabel = (m: string | null | undefined) => (m ? METHODS.find((x) => x.value === m)?.label ?? m.replace(/_/g, ' ') : '–')
export const factorLabel = (f: string | null | undefined) => (f ? FACTORS.find((x) => x.value === f)?.label ?? f : null)

// ------------------------------------------------------------------------------------------------ filters
export const SECURITY_DIM_IDS = ['kind', 'hit', 'result', 'method', 'factor', 'action', 'user', 'account', 'ip', 'country', 'uaClass', 'userAgent', 'status', 'httpMethod', 'path', 'rule', 'scope'] as const
export type SecurityDim = (typeof SECURITY_DIM_IDS)[number]

const DEFS: (FilterDimDef & { id: SecurityDim; screens: SecurityScreen[] })[] = [
  { id: 'result', label: 'Result', hint: 'How the sign-in ended', values: RESULTS.map(({ value, label }) => ({ value, label })), screens: ['sign-ins', 'traffic'] },
  { id: 'method', label: 'Method', hint: 'Password, sign-in link, …', values: METHODS, screens: ['sign-ins'] },
  { id: 'factor', label: 'Second factor', hint: 'Authenticator code, recovery code', values: FACTORS, screens: ['sign-ins'] },
  { id: 'account', label: 'Account', hint: 'An account\'s address, or one someone typed (ana@*: a prefix)', prefix: true, screens: ['sign-ins', 'traffic'] },
  { id: 'user', label: 'User', hint: 'One user (their id)', mono: true, screens: ['sign-ins'] },
  { id: 'ip', label: 'Address', hint: 'An IP address, a range (203.0.113.0/24) or a prefix (203.0.113.*)', mono: true, prefix: true, screens: ['sign-ins', 'traffic'] },
  { id: 'country', label: 'Country', hint: 'Two letters: DE, US, …', mono: true, screens: ['sign-ins', 'traffic'] },
  { id: 'uaClass', label: 'Client type', hint: 'Browser, bot, AI bot, tool, no user agent', values: UA_CLASSES, screens: ['sign-ins', 'traffic'] },
  { id: 'userAgent', label: 'User agent', hint: 'The whole User-Agent header (a prefix with *)', mono: true, prefix: true, screens: ['sign-ins', 'traffic'] },
  { id: 'hit', label: 'Type', hint: 'Person, bot, agent, warning, blocked', values: HIT_ORDER.map((h) => ({ value: h, label: HITS[h].label })), screens: ['traffic'] },
  { id: 'kind', label: 'Event', hint: 'Sign-in, firewall decision, probe, refused, ban', values: KINDS, screens: ['traffic'] },
  { id: 'status', label: 'Status', hint: '401, 4xx, 5xx, error', mono: true, screens: ['traffic'] },
  { id: 'httpMethod', label: 'HTTP method', hint: 'GET, POST, …', values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => ({ value: m, label: m })), screens: ['traffic'] },
  { id: 'path', label: 'Path', hint: 'A path, or a prefix ending in * (/v1/auth/*)', mono: true, prefix: true, screens: ['traffic'] },
  { id: 'rule', label: 'Firewall rule', hint: 'The rule that decided (auto-ban, protect-sign-in/…)', mono: true, prefix: true, screens: ['traffic'] },
  { id: 'scope', label: 'Project', hint: 'The project of a firewall decision (- for the server)', mono: true, screens: ['traffic'] },
  { id: 'action', label: 'Action', hint: 'The event: auth.login_failed, firewall.block, … (auth.* for all sign-in events)', mono: true, prefix: true, screens: ['sign-ins', 'traffic'] },
]
export const securityDims = (screen: SecurityScreen) => DEFS.filter((d) => d.screens.includes(screen))
export const SECURITY_DIM = Object.fromEntries(DEFS.map((d) => [d.id, d])) as unknown as Record<SecurityDim, FilterDimDef>
export const securityValueLabel = (dim: string, v: string) => (dim === 'action' && v === 'auth.login_failed' ? 'failed sign-in' : SECURITY_DIM[dim as SecurityDim]?.values?.find((x) => x.value === v)?.label ?? (v === '' ? '(none)' : v))

/** The periods the log keeps (at most 90 days). */
export const SECURITY_RANGES = RANGES.filter((r) => r.id !== '1y')
const VIEW = new Set(['page', 'pageSize', 'sel', 'live', 'all', 'client', 'account', 'bans'])
export const SECURITY_FILTER_SPEC: UrlFilterSpec<SecurityDim> = { dims: SECURITY_DIM_IDS, ranges: SECURITY_RANGES, defaultRange: '24h', viewParams: VIEW }

// ------------------------------------------------------------------------------------------------ addresses
const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
/** The groups of an IPv6 address (8, expanded), or null. */
function v6Groups(ip: string): string[] | null {
  if (!ip.includes(':') || !/^[0-9a-f:]+$/i.test(ip)) return null
  const parts = ip.split('::')
  if (parts.length > 2) return null
  const h = parts[0] ? parts[0].split(':') : [], t = parts.length === 2 && parts[1] ? parts[1].split(':') : []
  const g = parts.length === 2 ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h
  return g.length === 8 && g.every((x) => /^[0-9a-f]{1,4}$/i.test(x)) ? g : null
}
/** Is this a whole IP address (not a truncated or hashed one)? */
export const isIpAddress = (ip: string) => (V4.test(ip) && ip.split('.').every((x) => Number(x) <= 255)) || !!v6Groups(ip)
/**
 * The network a truncated address stands for, or null for a whole address. Analytics and Activity keep addresses
 * truncated by default (src/lib/ip-privacy.ts): IPv4 `203.0.113.0` is its /24, IPv6 `2001:db8:1::` its /48. A real
 * address can end in .0 too; blocking its /24 is then the cautious reading.
 */
export function truncatedNetwork(ip: string): string | null {
  if (V4.test(ip) && ip.endsWith('.0')) return `${ip}/24`
  if (/^[0-9a-f]{1,4}(:[0-9a-f]{1,4}){0,2}::$/i.test(ip)) return `${ip}/48`
  return null
}
/** The network of an address, as the server groups it: IPv4 /24, IPv6 /64. */
export function networkOf(ip: string): string | null {
  const m = V4.exec(ip)
  if (m) return `${m[1]}.${m[2]}.${m[3]}.0/24`
  const g = v6Groups(ip)
  return g ? `${g.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64` : null
}
