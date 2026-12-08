import type { SepareClient, SepareQueries, TypedQuery, Perspective, QueryParams, ResolvedRoute, MissingRoute, RouteResult, RoutingBundle, PublicRoutingConfig, Profile, ProfileContent } from '../index.js'
import type { DictionaryMessage, Redirect, Translator, MissingKeyReporter } from '../i18n.js'

export type DraftModeFn = () => Promise<{ isEnabled: boolean; enable(): void; disable(): void }>

/**
 * WS-I 0.15: a route handler that browser code's missing-key reporter posts to (`endpoint`); it adds the
 * `dictionary:register` token on the server. Answers 404 unless `enabled`.
 */
export declare function createMissingKeysHandler(options: {
  client: SepareClient; token?: string; enabled?: boolean; lang?: string
  /** 0.59: requests a minute per client address (`perClient`, default 20) and in all (`total`, default 200), in memory per server instance; `false` turns it off. Over the limit: 429 with Retry-After. */
  rateLimit?: { perClient?: number; total?: number } | false
}): (request: Request) => Promise<Response>

export interface SepareFetchOptions {
  query: string
  params?: QueryParams
  /** Extra cache tags, e.g. `post:${slug}`. */
  tags?: string[]
  perspective?: Perspective
  revalidate?: number | false
  /**
   * TES-361: the request tag (`?tag=`, next-sanity's `requestTag`), after the client's `requestTagPrefix`: with
   * `requestTagPrefix: 'website'`, `requestTag: 'blog.post'` is recorded as `website.blog.post` in Analytics.
   */
  requestTag?: string
}

/** TES-483: options of the profile helpers. */
export interface ProfileHelperOptions { revalidate?: number | false; /** TES-361: request tag */ requestTag?: string }

/** TES-247: `getDictionary(locale)` result. */
export interface Dictionary<K extends string = string> {
  locale: string
  /** BCP-47 tag (`sk-SK`), used for plural rules and number formatting. */
  tag: string
  dir: 'ltr' | 'rtl'
  messages: Record<string, DictionaryMessage>
  /** Keys without text in any language of the fallback chain. */
  missing: string[]
  /** `t('nav.contact')`, `t('cart.items', { count: 3 })`; a missing key returns the key. */
  t: Translator<K>
}

/** What `defineLive()` (`separe/next/live`) returns besides `SepareLive`. */
export interface SepareFetchHelpers extends RouteHelpers {
  /** TES-019: typed by `separe typegen` when `query` comes from `defineQuery()`. */
  separeFetch<Q extends TypedQuery>(options: SepareFetchOptions & { query: Q }): Promise<SepareQueries[Q]>
  separeFetch<R = any>(options: SepareFetchOptions): Promise<R>
  /** TES-247: the UI dictionary in one language, cached under `separe:<projectId>:dictionary` (fallbacks applied by the server). */
  getDictionary<K extends string = string>(locale: string, options?: { prefix?: string; revalidate?: number | false; /** TES-361: request tag */ requestTag?: string }): Promise<Dictionary<K>>
  /**
   * TES-483: one public profile by user id or slug (the `profiles` module), or null. Cached under
   * `separe:<projectId>:profiles` and revalidated by live events and after `revalidate` seconds (default 60).
   */
  getProfile<Fields = Record<string, unknown>>(idOrSlug: string, options?: ProfileHelperOptions): Promise<Profile<Fields> | null>
  /** TES-483: every public profile of the project. */
  getProfiles<Fields = Record<string, unknown>>(options?: ProfileHelperOptions): Promise<Profile<Fields>[]>
  /** TES-483: the author archive of a public profile ({ profile, linked, documents, total }), or null. */
  getProfileContent<Fields = Record<string, unknown>>(idOrSlug: string, options?: ProfileHelperOptions & { type?: string | string[]; page?: number; pageSize?: number }): Promise<ProfileContent<Fields> | null>
  /** True inside a request with Next draft mode enabled. */
  isDraftMode(): Promise<boolean>
}

// ---------------------------------------------------------------- WS-K: routing
export interface RouteParams { lang: string; path?: string[] | string; site?: string }
export interface RouteHelpers {
  /** Resolve `app/[lang]/[[...path]]` params; calls `notFound()` / `permanentRedirect()` itself. `queries` maps a type to a GROQ query using `$id`, `$lang`, `$site`. */
  resolveRoute<D = any>(params: RouteParams, options?: {
    queries?: Record<string, string>; host?: string; navigation?: { notFound(): never; permanentRedirect(url: string): never; redirect(url: string): never }
    /**
     * TES-361: the request tag of this page (`?tag=`, after the client's `requestTagPrefix`). A string tags the resolver
     * call and the document query; a function of the resolved route tags the document query only.
     */
    requestTag?: string | ((route: ResolvedRoute) => string | undefined)
  }): Promise<{ route: ResolvedRoute; doc: D | null }>
  /** `generateStaticParams()` input: `[{ lang, path }]` (plus `site` with `withSite`). */
  separeStaticParams(options?: { types?: string[]; langs?: string[]; site?: string; withSite?: boolean; /** TES-361 */ requestTag?: string }): Promise<{ lang: string; path: string[]; site?: string }[]>
  /**
   * `app/sitemap.ts`: one file of the sitemap as MetadataRoute.Sitemap entries with `alternates.languages` (hreflang +
   * x-default). `id` (generateSitemaps) or `page` picks the file, else the first; a file past the site's last is `[]`.
   * `host`: only the URLs on that host (domain per language).
   */
  separeSitemap(options?: { site?: string; host?: string; origin?: string; page?: number | string; id?: number | string; /** TES-361 */ requestTag?: string }): Promise<{ url: string; lastModified?: string; changeFrequency?: string; priority?: number; alternates: { languages: Record<string, string> }; images?: string[] }[]>
  /** 0.98: `generateSitemaps()`: one `{ id }` per file of the largest of these sites' sitemaps (public, no token). */
  separeSitemapPages(options?: { site?: string; sites?: string[]; requestTag?: string }): Promise<{ id: number }[]>
  /** 0.98: the sitemap XML for the route `/sitemap.xml` rewrites to: a `<urlset>`, or the index of its files on `base` (`/sitemap` → `/sitemap/1.xml`). */
  separeSitemapXml(options?: { site?: string; host?: string; origin?: string; base?: string; page?: number | string; requestTag?: string }): Promise<string>
  /**
   * 0.99 (TES-557): the Response of a feed route handler: the feed at the website `path` (`/blog/feed.xml`, the format from
   * its extension), or `format` with `type`, `term` or `author`. A path without a feed answers 404.
   */
  separeFeed(options: { path?: string; format?: 'rss' | 'atom' | 'json' | 'xml' | 'csv'; site?: string; host?: string; lang?: string; type?: string; term?: string; author?: string; /** 0.100: a custom feed by name. */ custom?: string; origin?: string; requestTag?: string }): Promise<Response>
  /** 0.99 (TES-557): `alternates` for `generateMetadata`: the feeds of the page at `path`, by media type (`{}` while the feeds module is off). */
  separeFeedAlternates(options?: { path?: string; site?: string; host?: string; formats?: ('rss' | 'atom' | 'json')[]; requestTag?: string }): Promise<{ types?: Record<string, { url: string; title: string }[]> }>
}
export interface ProxyOptions {
  /** Static snapshot: `separe routes pull > separe.routing.json`, or `await client.routes.config()`. */
  config: RoutingBundle | PublicRoutingConfig
  /** Internal rewrite target; `[lang]` and `[site]` are replaced. Default `/[lang]`. */
  rewriteTo?: string
  /** Language cookie read by detection on `/` (strategy "prefix" + detectLanguage). Default `NEXT_LOCALE`. */
  cookieName?: string
  /** Query parameter that selects a site (remembered in `siteCookie`), for local testing of multi-site setups. */
  siteParam?: string
  siteCookie?: string
  /** Extra paths to leave alone (besides `/_next`, `/api/` and files). */
  skip?: (path: string) => boolean
  /** TES-248: managed redirects to apply instead of the snapshot's `redirects` (a list, or a function of the site id). */
  redirects?: Redirect[] | ((site: string) => Redirect[] | undefined)
  /** TES-248: refresh the managed redirects without a new snapshot, e.g. `(site) => client.routes.redirects({ site })`. */
  loadRedirects?: (site: string) => Promise<Redirect[]>
  /** Seconds a loaded redirect list is reused (default 60). */
  redirectsTtl?: number
  /**
   * TES-494: read the site's host from `X-Forwarded-Host` (its last entry, set by the nearest proxy) instead of `Host`.
   * Default `false`: visitors can send the header themselves. Turn it on only behind a proxy you run that overwrites or
   * appends it (nginx, Caddy, a load balancer that rewrites `Host`).
   */
  trustForwardedHost?: boolean
}
export interface ProxyDecision { action: 'rewrite' | 'redirect' | 'next'; url?: string; status?: number; lang?: string; tag?: string; dir?: string; site?: string; setSiteCookie?: string; vary?: string; /** TES-248: app-defined route (pathnames key) */ route?: string; /** TES-248: the managed redirect that matched */ redirectId?: string }
export declare function createSepareProxy(options: ProxyOptions): (request: Request) => Promise<Response>
export declare function routeRequest(request: Request, options: ProxyOptions): ProxyDecision
export declare function detectLanguage(config: PublicRoutingConfig, input?: { cookie?: string; acceptLanguage?: string | null }): PublicRoutingConfig['languages'][number]
export declare function buildAlternates(route: RouteResult | null | undefined): { canonical?: string; languages?: Record<string, string> }
export declare function htmlLang(route: Pick<ResolvedRoute, 'tag' | 'dir'> | Pick<MissingRoute, 'tag' | 'dir'> | null | undefined): { lang: string; dir: 'ltr' | 'rtl' }
/**
 * Public path (or absolute URL for a language domain) of a language-relative path. App-defined routes are localized
 * (`/contact` → `/sk/kontakt` with `pathnames`), and strategy "query" adds `?lang=sk`.
 */
export declare function localePath(config: RoutingBundle | PublicRoutingConfig, lang: string, path?: string, site?: string): string
export declare function createRouteHelpers(options: { client: SepareClient; separeFetch?: (o: SepareFetchOptions) => Promise<any>; isDraftMode?: () => Promise<boolean>; /** content:read token for draft mode (server only). */ serverToken?: string; tagPrefix?: string }): RouteHelpers

/** Document types a GROQ-lite query filters on (`_type == "x"`, `_type in [...]`, and `_type == $type` / `_type in $types` resolved from `params`). */
export declare function inferTypes(query: string, params?: Record<string, unknown>): string[]
/** True when the result depends only on the types `inferTypes` returns: each `*[...]` has a top-level `&&` test of `_type` (or one in every `||` branch), no `->`. Else `separeFetch` adds `<prefix>:untyped`. */
export declare function isTypedQuery(query: string, params?: Record<string, unknown>): boolean

type RouteHandlers = { GET(request: Request): Promise<Response>; POST(request: Request): Promise<Response> }

/** TES-009: the preview perspective the Studio chose (cookie `separe-preview-perspective`), default `drafts`; a bare release id becomes `release:<id>`. */
export declare function previewPerspective(): Promise<import('../preview.js').PreviewPerspective>

export interface DefineEnableDraftModeOptions {
  /** The project's preview secret (Settings › Websites › Draft preview). A missing secret refuses every request. */
  secret: string | undefined
  /** The site's client: its `projectId` and `dataset` scope the Studio tokens, unless set below. */
  client?: SepareClient
  /** Only accept Studio tokens of this project (default: the client's). */
  projectId?: string
  /** Only accept Studio tokens for this dataset (default: the client's), so a token for `staging` cannot open production drafts. */
  dataset?: string
  /** Where to go without a valid `redirect`. Default `/`. */
  redirectTo?: string
  /** Override for `draftMode` from `next/headers` (tests). */
  draftMode?: DraftModeFn
}
/**
 * Like next-sanity's: `export const { GET, POST } = defineEnableDraftMode({ client, secret: process.env.SEPARE_PREVIEW_SECRET })`.
 * Accepts the Studio's short-lived token (POST body `secret`, or `?secret=`) or the preview secret, enables draft mode,
 * sets the perspective cookie and redirects (303 after POST, else 307). 401 `{ error: { code: 'invalid_secret' } }` otherwise.
 */
export declare function defineEnableDraftMode(options: DefineEnableDraftModeOptions): RouteHandlers
/** `export const { GET, POST } = defineDisableDraftMode()`: disables draft mode, clears the perspective cookie, redirects. */
export declare function defineDisableDraftMode(options?: { redirectTo?: string; draftMode?: DraftModeFn }): RouteHandlers

// ---------------------------------------------------------------- WS-W (TES-264): website firewall
import type { FirewallDecision, FirewallProgram, FirewallRule, FirewallMode } from '../firewall.js'
/** `GET /v1/projects/:pid/firewall/snapshot`: the project's website rules, presets expanded and lists inlined. */
export interface FirewallSnapshot { version?: string; generatedAt?: string; mode: FirewallMode; listsVersion?: string; rules: FirewallRule[]; report?: { path: string; intervalSeconds: number } }
export interface SiteFirewallDecision extends FirewallDecision { monitor: boolean }
export interface FirewallHelperOptions {
  /** A static snapshot instead of fetching one (then apiUrl/projectId/token are only needed for reports). */
  snapshot?: FirewallSnapshot
  /**
   * A bundled snapshot (`separe firewall pull --out separe.firewall.json`) used from the first request until the CMS
   * answers, and whenever it is unreachable. The helper still pulls fresh rules with apiUrl/projectId/token.
   */
  fallbackSnapshot?: FirewallSnapshot
  /** CMS base URL, e.g. https://cms.example.com */
  apiUrl?: string
  projectId?: string
  /** A read token of the project (server-side only; proxy.ts never runs in the browser). */
  token?: string
  /** Seconds before the snapshot is revalidated in the background (default 60). */
  revalidate?: number
  /** Wait this long for the first snapshot (default 1500 ms); until one loads, requests pass (fail open). */
  timeoutMs?: number
  /** Send aggregated counters to the CMS (default true when apiUrl/projectId/token are set). */
  report?: boolean
  /** Seconds between reports (default 30). */
  reportInterval?: number
  getIp?: (request: Request) => string
  getCountry?: (request: Request) => string
  /** Paths to leave alone (besides /_next/static/). */
  skip?: (pathname: string) => boolean
  onDecision?: (decision: SiteFirewallDecision, request: Request) => void
  /** Custom response for blocks and rate limits (default: plain-text 403 / 429 with Retry-After). */
  blockedResponse?: (decision: SiteFirewallDecision, request: Request) => Response
  fetch?: typeof fetch
}
type ProxyFn = (request: Request, event?: { waitUntil(p: Promise<unknown>): void }) => Response | Promise<Response> | undefined | Promise<Response | undefined>
/** Wrap a proxy/middleware (or pass options alone): website rules are evaluated locally before `handler` runs. */
export declare function withSepareFirewall(handler: ProxyFn, options: FirewallHelperOptions): (request: Request, event?: { waitUntil(p: Promise<unknown>): void }) => Promise<Response>
export declare function withSepareFirewall(options: FirewallHelperOptions): (request: Request, event?: { waitUntil(p: Promise<unknown>): void }) => Promise<Response>
