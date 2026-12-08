// TES-332: types for the framework-agnostic website firewall (sdk/firewall/site.js, `separe/firewall/site`).
import type { FirewallDecision, FirewallProgram, FirewallRule, FirewallMode, TokenBuckets } from '../firewall.js'

/** `GET /v1/projects/:pid/firewall/snapshot` (or `separe firewall pull`): the website rules, presets expanded, lists inlined. */
export interface SiteFirewallSnapshot { version?: string; generatedAt?: string; mode: FirewallMode; listsVersion?: string; rules: FirewallRule[]; report?: { path: string; intervalSeconds: number } }
export interface SiteFirewallDecisionResult extends FirewallDecision { monitor: boolean }

export interface SiteFirewallOptions {
  /** Static rules: no fetch from the CMS and no reports. */
  snapshot?: SiteFirewallSnapshot
  /** A bundled snapshot used from the first request until the CMS answers, and whenever it is unreachable. */
  fallbackSnapshot?: SiteFirewallSnapshot
  /** The CMS URL, e.g. https://cms.example.com. */
  apiUrl?: string
  projectId?: string
  /** A read token of the project (server-side only). */
  token?: string
  /** Seconds between snapshot revalidations (default 60). */
  revalidate?: number
  /** Milliseconds to wait for the first snapshot before letting requests pass (default 1500). */
  timeoutMs?: number
  /** Post aggregated counters to the CMS (default true when apiUrl, projectId and token are set). */
  report?: boolean
  /** Seconds between reports (default 30). */
  reportInterval?: number
  /** Client address of a request (overrides `check`'s `ip`). Default: `ip` from `check`, else x-real-ip / x-forwarded-for. */
  getIp?: (request: Request) => string
  /** Country of a request (overrides `check`'s `country`). Default: x-vercel-ip-country, cf-ipcountry or request.cf.country. */
  getCountry?: (request: Request) => string
  /** Return true for paths the firewall should not check. */
  skip?: (pathname: string) => boolean
  onDecision?: (decision: SiteFirewallDecisionResult, request: Request) => void
  /** The answer to a blocked request (default: plain-text 403, or 429 with Retry-After). */
  blockedResponse?: (decision: SiteFirewallDecisionResult, request: Request) => Response
  fetch?: typeof fetch
  /** Prefix of error messages. */
  name?: string
  /** Fetch the snapshot with `cache: 'no-store'` (Next.js sets it; some runtimes reject the option). */
  noStore?: boolean
}

export interface SiteFirewallContext {
  /** The client address the framework knows (Astro `clientAddress`, SvelteKit `getClientAddress()`, `cf-connecting-ip`). */
  ip?: string
  /** A two-letter country code, when the platform gives one. */
  country?: string
  /** The platform's `waitUntil`, so counter reports finish after the response (Cloudflare, Vercel). */
  waitUntil?: (promise: Promise<unknown>) => void
}

export interface SiteFirewall {
  /** A Response when the request is blocked or rate limited; null to let it through. */
  check(request: Request, context?: SiteFirewallContext): Promise<Response | null>
  /** The compiled rules in use (fetches or revalidates the snapshot when due); null before the first snapshot. */
  program(): Promise<FirewallProgram | null>
}

export declare function createSiteFirewall(options: SiteFirewallOptions): SiteFirewall
export declare function compileSnapshot(snapshot: SiteFirewallSnapshot): FirewallProgram
export declare function firewallDecision(request: Request, program: FirewallProgram | null, options?: { buckets?: TokenBuckets; getIp?: (r: Request) => string; getCountry?: (r: Request) => string; ip?: string; country?: string; now?: number }): SiteFirewallDecisionResult | null
export declare function blockedResponse(decision: SiteFirewallDecisionResult): Response
export declare function defaultClientIp(request: Request): string
export declare function defaultCountry(request: Request): string
