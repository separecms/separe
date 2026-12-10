// WS-W (TES-260): types for the firewall rule engine (sdk/firewall.js), shared by the CMS and the website helper.

export type FirewallMode = 'off' | 'monitor' | 'enforce'
export type FirewallAction = 'allow' | 'block' | 'rate_limit' | 'log'
/** `cms`: the Separe API. `site`: the website (withSepareFirewall). `both`: either. */
export type FirewallLayer = 'cms' | 'site' | 'both'
export type FirewallPrincipalKind = 'anonymous' | 'user' | 'token' | 'agent'
export type FirewallRouteGroup = 'delivery' | 'query' | 'mutate' | 'assets' | 'forms' | 'auth' | 'mcp' | 'studio' | 'management' | 'other'
export type UaListName = 'ai-training' | 'ai-search' | 'ai-assistants' | 'scrapers' | 'tools'

/** Conditions of a rule: all given conditions must hold; entries inside one condition are alternatives. */
export interface FirewallMatch {
  /** Addresses and CIDRs (IPv4 and IPv6). */
  ip?: string[]
  /** Two-letter ISO codes. CMS: needs SEPARE_GEOIP_DB. Website: the platform country header. */
  country?: string[]
  /** Case-insensitive substrings, or `/regex/`. */
  userAgent?: string[]
  /** Curated lists (sdk/firewall-presets.js), combined with `userAgent`. */
  userAgentList?: UaListName[]
  /** true: no (or a blank) User-Agent header; false: any user agent. */
  emptyUserAgent?: boolean
  /** Path prefixes; `*` matches any characters, a trailing `$` anchors the end. */
  path?: string[]
  /** CMS only: route groups. */
  routeGroup?: FirewallRouteGroup[]
  method?: string[]
  /** Who is calling (website visitors are always `anonymous`). */
  principal?: FirewallPrincipalKind[]
  /** CMS only: API token ids. */
  tokenId?: string[]
  /** Matches when any of these request headers is missing. */
  missingHeaders?: string[]
  /** Matches when these conditions do not all hold (one level). */
  not?: Omit<FirewallMatch, 'not'>
}

export interface FirewallRule {
  /** 1-64 characters: a-z, 0-9, - and _. */
  id: string
  description?: string
  /** Default true. */
  enabled?: boolean
  action: FirewallAction
  /** Default `cms`. */
  layer?: FirewallLayer
  match: FirewallMatch
  /** rate_limit rules: a token bucket of `requests` per `windowSeconds` per `by` (default ip). */
  rateLimit?: { requests: number; windowSeconds: number; by?: 'ip' | 'principal' | 'global' }
  /** block rules on the CMS layer: ban the client for `banSeconds` once the rule matched `hits` times within `windowSeconds`. */
  ban?: FirewallBan
}
/** A rule's ban of repeat offenders (anonymous clients, by IPv4 address or IPv6 /64). */
export interface FirewallBan { hits: number; windowSeconds: number; banSeconds: number }

export interface FirewallConfig { mode?: FirewallMode; presets?: string[]; rules?: FirewallRule[] }

export interface FirewallRequest {
  ip: string
  ua?: string | null
  path: string
  method: string
  group?: string
  principal?: FirewallPrincipalKind
  /** Bucket key for `by: "principal"` (token id, user id). */
  principalId?: string
  tokenId?: string
  /** A country code, or a function computing it on first use. */
  country?: string | (() => string | undefined)
  /** Request headers (anything with `get`), or a `header(name)` function. */
  headers?: { get(name: string): string | null }
  header?: (name: string) => string | null | undefined
  /** Parsed address cache (set by the engine). */
  _ip?: ParsedIp | null
}

export interface FirewallDecision {
  action: FirewallAction
  ruleId: string
  reason?: string
  retryAfter?: number
  limit?: number
  windowSeconds?: number
  banned?: boolean
  logs?: string[] | null
  /** The matching block rule bans repeat offenders (the caller counts the matches). */
  ban?: FirewallBan
}

export interface CompiledStep { kind: 'rule' | 'ban'; id: string; action?: FirewallAction; source?: 'rule' | 'preset'; presetId?: string; description?: string }
export interface FirewallProgram { mode: FirewallMode; steps: CompiledStep[]; rules: number; usesCountry: boolean }

export interface EvaluateState {
  buckets?: TokenBuckets
  /** Prefix for bucket keys (scope). */
  prefix?: string
  now?: number
  banned?: (req: FirewallRequest) => { until: number; reason: string } | null | undefined
}

export interface TraceEntry { ruleId: string; source: string; presetId?: string; action?: FirewallAction; description?: string; result: 'match' | 'no_match' | 'not_reached'; detail?: string }
export interface Explanation {
  decision: (FirewallDecision & { note?: string; by?: string }) | null
  logs: string[]
  rateLimits: (FirewallDecision & { note: string; by?: string })[]
  trace: TraceEntry[]
}

export type ParsedIp = { v: 4; n: number } | { v: 6; n: bigint }

export declare const FIREWALL_MODES: FirewallMode[]
export declare const FIREWALL_ACTIONS: FirewallAction[]
export declare const FIREWALL_LAYERS: FirewallLayer[]
export declare const PRINCIPAL_KINDS: FirewallPrincipalKind[]
export declare const ROUTE_GROUPS: FirewallRouteGroup[]
export declare const RATE_LIMIT_BY: ('ip' | 'principal' | 'global')[]
export { UA_LISTS, PRESETS, LISTS_VERSION, CATEGORY_LIST, PROBE_PATHS, PROBE_MATCH, entryCategory, catalogueCategory } from './firewall-presets.js'
export type { EntryCategory, FirewallPreset } from './firewall-presets.js'

export declare function parseIp(input: string | null | undefined): ParsedIp | null
export declare function formatIp(p: ParsedIp): string
/** IPv4 address, or the IPv6 /64, as a string (bans and rate-limit buckets group clients by it). */
export declare function ipKey(p: ParsedIp | null | undefined): string
export declare function parseCidr(input: unknown): string | { v: 4; start: number; end: number } | { v: 6; start: bigint; end: bigint }
export declare function compileIpSet(list: string[]): { size: number; has(p: ParsedIp | null | undefined): boolean }
export declare function checkTextPattern(p: unknown): string | null
export declare function compileText(list: string[]): RegExp | null
export declare function checkPathPattern(p: unknown): string | null
export declare function compilePaths(list: string[]): RegExp | null
export declare function uaPatterns(match: FirewallMatch, lists?: Record<string, string[]>): string[]
export declare function effectiveRules(config: FirewallConfig, layer?: 'cms' | 'site', scope?: 'instance' | 'project'): (FirewallRule & { source: 'rule' | 'preset'; presetId?: string })[]
export declare function compileFirewall(config: FirewallConfig | null | undefined, options?: { layer?: 'cms' | 'site'; scope?: 'instance' | 'project'; lists?: Record<string, string[]>; withBans?: boolean }): FirewallProgram
export declare function evaluateFirewall(program: FirewallProgram, req: FirewallRequest, state?: EvaluateState): FirewallDecision | null
export declare function explainFirewall(program: FirewallProgram, req: FirewallRequest, state?: EvaluateState): Explanation
export declare function validateRule(rule: unknown, at?: string, options?: { country?: boolean }): { path: string; message: string }[]

export interface TokenBucket { t: number; at: number; cap: number; rate: number }
export declare class TokenBuckets {
  constructor(maxKeys?: number)
  /** Buckets by key: tokens left, last update (ms), capacity, refill per ms. */
  readonly map: Map<string, TokenBucket>
  readonly maxKeys: number
  take(key: string, capacity: number, windowMs: number, now?: number): { ok: boolean; limit: number; remaining: number; retryAfter: number }
  sweep(now?: number, force?: boolean): void
  clear(): void
  readonly size: number
}
