// SPDX-License-Identifier: MIT
// Types for 'separe/next/geo' (plugins/geo/next.js).

/** The policy group: what blocking the bot costs (training: nothing for citations; search: AI search citations; user: always allowed). */
export type BotGroup = 'training' | 'search' | 'user'
/** The firewall category (TES-331), the same as the firewall lists and public list sources use. */
export type BotCategory = 'ai-training' | 'ai-search' | 'ai-data-provider' | 'ai-undocumented' | 'ai-unclassified' | 'ai-assistant' | 'ai-agent' | 'ai-coding-agent'
export interface AiBot { token: string; vendor: string; category: BotCategory; robotsOnly?: boolean; ua?: string[]; note?: string; docs?: string }
export function classifyUserAgent(ua: string | null | undefined): { token: string; vendor: string; category: BotCategory; group: BotGroup } | null

export interface RobotsRule { userAgent?: string | string[]; allow?: string | string[]; disallow?: string | string[]; crawlDelay?: number }
export function robotsTxt(robots: { rules: RobotsRule | RobotsRule[]; sitemap?: string | string[]; host?: string }): string
/** Serialize JSON-LD for a `<script type="application/ld+json">` tag (escapes `<`, `>`, `&`). */
export function jsonLdScript(data: unknown): string

export interface GeoOptions {
  /** A client from `createClient` (separe): its apiHost, projectId, dataset and token are used. */
  client: { config(): { apiHost: string; projectId: string; dataset: string; token?: string; /** Called with a URL string (a client's `fetch` option fits). */ fetch?: (input: string, init?: any) => Promise<Response> } }
  /** Read token (server-side only); needed for private datasets. Default: the client's token. */
  token?: string
  /**
   * Site id (multisite projects), or a function that picks it per request (by host or `?site=`): one deployment that
   * serves several sites. It gets the incoming request (`undefined` for `robotsRules()` and `jsonLd()` without `site`).
   */
  site?: string | ((request?: Request) => string | null | undefined)
  dataset?: string
  /** Seconds the website caches the plugin's answers (Next data cache and CDN). Default 300. */
  revalidate?: number
  /**
   * The fetch cache mode instead of `revalidate`, e.g. 'force-cache' for a static export (`output: 'export'`): the
   * answers are read once at build time, with the cache tags and no revalidation interval. Bot visits still go uncached.
   */
  cache?: 'default' | 'force-cache' | 'no-store' | 'no-cache' | 'reload' | 'only-if-cached'
  /** Forward AI crawler visits so the plugin counts them (default true). */
  countHits?: boolean
}

export interface Geo {
  llmsTxt(request: Request): Promise<Response>
  llmsFullTxt(request: Request): Promise<Response>
  markdown(request: Request): Promise<Response>
  robotsRules(options?: { site?: string }): Promise<RobotsRule[]>
  jsonLd(page: { path?: string; id?: string; lang?: string; site?: string }): Promise<Record<string, unknown>[]>
  reportHit(request: Request, kind?: 'html' | 'md' | 'llms' | 'other'): { token: string; vendor: string; category: BotCategory; group: BotGroup } | null
  flushHits(): Promise<void>
}

export function createGeo(options: GeoOptions): Geo
export function geoMarkdownRewrite(request: Request, options?: { route?: string }): URL | null
