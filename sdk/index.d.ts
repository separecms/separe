import type { DictionaryMessage, Redirect } from './i18n.js'
export * from './i18n.js'
export * from './stega.js' // TES-009
export type { PreviewTokenPayload, PreviewPerspective, DraftState } from './preview.js' // TES-294
import type { StegaConfig } from './stega.js'
/**
 * `release:<id>` shows a release over published; a stack (`['<id>', 'drafts']` or `'<id>,drafts'`, first release on
 * top) lays releases over drafts over published (TES-010, TES-294).
 */
export type Perspective = 'published' | 'drafts' | 'raw' | `release:${string}` | `${string},${string}` | string[]

export interface ClientConfig {
  /**
   * e.g. `https://cms.example.com` (no trailing slash needed): requests go to `<apiHost>/p/<projectId>/v<version>/…`.
   * With `useProjectHostname`, the base domain of project hosts instead, e.g. `https://api.example.com`.
   */
  apiHost: string
  /**
   * TES-417 (like @sanity/client): send requests to the project host `https://<projectId>.<apiHost's host>/v<version>/…`
   * instead of `<apiHost>/p/<projectId>/…`. Needs a server with a base domain (Server admin › Site
   * address) and a project id that is a valid host name label. Default false.
   */
  useProjectHostname?: boolean
  projectId: string
  dataset: string
  /** `YYYY-MM-DD`; sent as the `vYYYY-MM-DD` path segment. Default `2026-11-01`. */
  apiVersion?: string
  token?: string
  /** Allow HTTP caching of GET queries. Ignored when a token is set or the perspective is not `published`. */
  useCdn?: boolean
  /**
   * H (0.15): the media host the server builds asset URLs on (its SEPARE_MEDIA_URL), e.g. `https://cdn.example.com`.
   * `createImageUrlBuilder(client)` builds image URLs on it (like @sanity/image-url's `baseUrl`). Default: the asset's
   * own `url`, else `apiHost`.
   */
  mediaUrl?: string
  perspective?: Perspective
  /**
   * TES-009: encode content source maps into result strings (stega) for visual editing. Off by default; applies only
   * outside the published perspective (draft mode). `true` or `{ enabled, studioUrl, filter }`.
   */
  stega?: boolean | StegaConfig
  /** Injectable fetch implementation (tests, custom agents). Defaults to `globalThis.fetch`. */
  fetch?: (input: string, init?: RequestInit & { next?: NextFetchOptions }) => Promise<Response>
  /**
   * TES-704: how often a read (GET, HEAD) is sent again after it failed on the way: no connection, a reset, or the
   * answer 502, 503, 504 (429 with a `Retry-After` of at most 5 seconds). Default 3; 0 turns it off. Writes are never
   * sent twice. The live stream reconnects on its own.
   */
  maxRetries?: number
  /** The wait before retry `attempt` (1, 2, …) in milliseconds. Default: 250 ms doubling up to 4 s, with jitter. */
  retryDelay?: (attempt: number) => number
  /**
   * TES-361: like @sanity/client, every request's `?tag=` starts with this (`website` + `tag: 'blog.post'` sends
   * `website.blog.post`; without a per-call tag the prefix alone). Letters, digits, `.`, `_` and `-`, at most 75
   * characters in all; an invalid one throws. Shown in Analytics (filter `tag=website.blog*`).
   */
  requestTagPrefix?: string
  /**
   * TES-361: the `X-Separe-Client` header, `<name>/<version>`. Default `separe-js/<version>`; `separe/next` sends
   * `separe-next/<version>`. In a browser it is sent only on requests that need a CORS preflight anyway (a token, a
   * JSON body), so anonymous reads stay simple requests.
   */
  clientName?: string
}

/**
 * TES-361: a request tag (`?tag=`), Sanity's rule: letters, digits, `.`, `_` and `-`, at most 75 characters with the
 * client's `requestTagPrefix` (`<prefix>.<tag>`). `null` sends no tag even with a prefix. An invalid tag rejects the
 * call before anything is sent.
 */
export interface RequestTagOptions {
  tag?: string | null
}

export interface NextFetchOptions {
  revalidate?: number | false
  tags?: string[]
}

export interface QueryOptions extends RequestTagOptions {
  perspective?: Perspective
  token?: string
  signal?: AbortSignal
  cache?: RequestCache
  /** Passed through to `fetch` init for Next.js' data cache. */
  next?: NextFetchOptions
  /** `true` (default) returns `result`; `false` returns the whole response body. */
  filterResponse?: boolean
  /** TES-009: per-call stega override (`false` off, `true` on, or parts of the config). */
  stega?: boolean | StegaConfig
  /** TES-009: ask for `resultSourceMap` in the response (see it with `filterResponse: false`). */
  resultSourceMap?: boolean
  /**
   * TES-601: `'public'` reads what an anonymous caller reads (the public view of the published perspective), whatever
   * the token may read; the token only identifies the caller (no anonymous query budget). For public pages.
   */
  visibility?: 'public'
}

export interface RawQueryResponse<R = any> {
  query?: string
  result: R
  ms: number
  cacheTags: string[]
  /** TES-009: present when asked for (`resultSourceMap: true`, or stega on). */
  resultSourceMap?: import('./stega.js').ResultSourceMap | null
}

export type QueryParams = Record<string, unknown>

/**
 * TES-019: result types of the queries marked with `defineQuery()`, keyed by the query text. Empty here;
 * `separe typegen --queries "<glob>"` fills it through module augmentation (`declare module 'separe'`),
 * so `client.fetch(POSTS_QUERY)` returns the inferred type instead of `any`.
 */
export interface SepareQueries {}

/** A query string `client.fetch()` knows the result type of (a key of `SepareQueries`). */
export type TypedQuery = keyof SepareQueries & string

/** TES-019: marks a query for `separe typegen` and keeps its literal type. Returns the query unchanged. */
export declare function defineQuery<const Q extends string>(query: Q): Q

export interface SanityDocumentLike {
  _id: string
  _type: string
  _rev?: string
  _createdAt?: string
  _updatedAt?: string
  [key: string]: unknown
}

/** A patch: the selection (`id`, or `query` + `params`) and its operations. */
export interface PatchOperations {
  set?: Record<string, unknown>
  setIfMissing?: Record<string, unknown>
  /** Paths to remove. */
  unset?: string[]
  inc?: Record<string, number>
  dec?: Record<string, number>
  /** One of `before`, `after` or `replace` (a path ending in `[index]` or `[_key=="…"]`) plus `items`. */
  insert?: { before?: string; after?: string; replace?: string; items: unknown[] }
  /** Only apply when the document still has this revision (409 `revision_mismatch` otherwise). */
  ifRevisionID?: string
}
/** Documents to patch or delete: one id, several ids, or a GROQ-lite query. */
export type MutationSelection = string | string[] | { id: string | string[] } | { query: string; params?: QueryParams }
type DocumentStub = { _type: string; _id?: string; [key: string]: unknown }
type IdentifiedDocumentStub = { _id: string; _type: string; [key: string]: unknown }
export type Mutation =
  | { create: DocumentStub }
  | { createOrReplace: IdentifiedDocumentStub }
  | { createIfNotExists: IdentifiedDocumentStub }
  | { patch: PatchOperations & ({ id: string } | { query: string; params?: QueryParams }) }
  | { delete: { id: string } | { query: string; params?: QueryParams } }
export interface MutateOptions extends RequestTagOptions {
  dryRun?: boolean
  strict?: boolean
  transactionId?: string
  /** Also return the written documents in `documents` (always on for dry runs; never for write-only tokens). */
  returnDocuments?: boolean
  /** Override the client token for this call. */
  token?: string
  signal?: AbortSignal
}
export interface ValidationIssue { path: string; keyedPath?: string; code: string; level: 'error' | 'warning'; message: string; hint?: string; received?: unknown; [key: string]: unknown }
export interface MutationResult {
  transactionId: string
  dryRun: boolean
  /** One entry per touched document id, always present. */
  results: Array<{ id: string; operation: 'create' | 'update' | 'delete' | 'none' }>
  validation: Array<{ id: string; valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }>
  /** The written documents, with `returnDocuments` or `dryRun`. */
  documents?: SanityDocumentLike[]
}
/** @sanity/client's `SingleMutationResult`, plus Separe's validation report. */
export interface SingleMutationResult extends MutationResult { documentId: string }
/** @sanity/client's `MultipleMutationResult`, plus Separe's validation report. */
export interface MultipleMutationResult extends MutationResult { documentIds: string[] }

/** Options of the write helpers (`create`, `patch().commit()`, `transaction().commit()`, `delete`), as in @sanity/client. */
export type WriteOptions = Omit<MutateOptions, 'returnDocuments'>
export type FirstDocumentOptions = WriteOptions & { returnFirst?: true; returnDocuments?: true }
export type FirstDocumentIdOptions = WriteOptions & { returnFirst?: true; returnDocuments: false }

/** `client.patch(selection)`: chain operations, then `commit()`. */
export declare class Patch {
  constructor(selection: MutationSelection, operations?: PatchOperations, commit?: unknown)
  selection: MutationSelection
  operations: PatchOperations
  set(attrs: Record<string, unknown>): this
  setIfMissing(attrs: Record<string, unknown>): this
  unset(paths: string[]): this
  inc(attrs: Record<string, number>): this
  dec(attrs: Record<string, number>): this
  /** One insert per patch (a later one replaces it). `selector` ends in `[index]` or `[_key=="…"]`. */
  insert(at: 'before' | 'after' | 'replace', selector: string, items: unknown[]): this
  /** `insert('after', selector + '[-1]', items)` */
  append(selector: string, items: unknown[]): this
  /** `insert('before', selector + '[0]', items)` */
  prepend(selector: string, items: unknown[]): this
  ifRevisionId(rev: string): this
  serialize(): PatchOperations & ({ id: string } | { query: string; params?: QueryParams })
  toJSON(): PatchOperations & ({ id: string } | { query: string; params?: QueryParams })
  reset(): this
  clone(): Patch
  /** Default: the patched document (`returnFirst` is true for a single id, false for ids or a query), like @sanity/client. */
  commit(options: WriteOptions & { returnDocuments: false; returnFirst: false }): Promise<MultipleMutationResult>
  commit(options: WriteOptions & { returnDocuments: false; returnFirst?: true }): Promise<SingleMutationResult>
  commit<R extends SanityDocumentLike = SanityDocumentLike>(options: WriteOptions & { returnDocuments?: true; returnFirst: false }): Promise<R[]>
  commit<R extends SanityDocumentLike = SanityDocumentLike>(options?: WriteOptions & { returnDocuments?: true; returnFirst?: true }): Promise<R>
}

/** `client.transaction()`: mutations that commit together or not at all. */
export declare class Transaction {
  constructor(operations?: Mutation[], commit?: unknown, transactionId?: string)
  create(doc: DocumentStub): this
  createOrReplace(doc: IdentifiedDocumentStub): this
  createIfNotExists(doc: IdentifiedDocumentStub): this
  delete(documentId: string): this
  patch(patch: Patch): this
  patch(selection: MutationSelection, build: (patch: Patch) => Patch): this
  patch(selection: MutationSelection, operations: PatchOperations): this
  transactionId(): string | undefined
  transactionId(id: string): this
  serialize(): Mutation[]
  toJSON(): Mutation[]
  reset(): this
  /** Default: `{ transactionId, results, documentIds, … }`; `{ returnDocuments: true }` gives the documents. */
  commit<R extends SanityDocumentLike = SanityDocumentLike>(options: WriteOptions & { returnDocuments: true; returnFirst: true }): Promise<R>
  commit<R extends SanityDocumentLike = SanityDocumentLike>(options: WriteOptions & { returnDocuments: true; returnFirst?: false }): Promise<R[]>
  commit(options: WriteOptions & { returnDocuments?: false; returnFirst: true }): Promise<SingleMutationResult>
  commit(options?: WriteOptions & { returnDocuments?: false; returnFirst?: false }): Promise<MultipleMutationResult>
}

// ---------------------------------------------------------------- actions (0.17: Sanity's action names)
type ActionDoc = { _type: string; _id?: string; [key: string]: unknown }
/** The actions `client.action()` sends to POST /data/actions/:dataset: Sanity's names, plus Separe's `separe.action.*`. */
export type Action =
  | { actionType: 'sanity.action.document.create'; attributes: ActionDoc; publishedId?: string; ifExists?: 'fail' | 'ignore'; /** Separe: the site of a per-site singleton. */ site?: string }
  | { actionType: 'sanity.action.document.edit'; publishedId: string; draftId?: string; /** `versions.<release>.<id>`: edit that release version. */ versionId?: string; patch: PatchOperations }
  | { actionType: 'sanity.action.document.publish'; publishedId: string; draftId?: string; ifDraftRevisionId?: string; ifPublishedRevisionId?: string }
  | { actionType: 'sanity.action.document.unpublish'; publishedId: string; draftId?: string }
  | { actionType: 'sanity.action.document.discard'; draftId: string }
  | { actionType: 'sanity.action.document.delete'; publishedId: string; includeDrafts?: boolean | string[]; /** Separe: delete even when other documents reference it. */ force?: boolean }
  | { actionType: 'sanity.action.document.version.create'; publishedId: string; versionId: string; baseId?: string; ifBaseRevisionId?: string; document?: ActionDoc }
  | { actionType: 'sanity.action.document.version.discard'; versionId: string; purge?: boolean }
  | { actionType: 'sanity.action.document.version.replace'; document: IdentifiedDocumentStub }
  | { actionType: 'sanity.action.document.version.unpublish'; publishedId: string; versionId: string }
  | { actionType: 'sanity.action.release.create'; releaseId?: string; metadata: ReleaseMetadata }
  | { actionType: 'sanity.action.release.edit'; releaseId: string; patch: PatchOperations }
  | { actionType: 'sanity.action.release.publish' | 'sanity.action.release.archive' | 'sanity.action.release.unarchive' | 'sanity.action.release.unschedule' | 'sanity.action.release.delete'; releaseId: string }
  | { actionType: 'sanity.action.release.schedule'; releaseId: string; publishAt: string }
  | { actionType: 'separe.action.document.duplicate'; publishedId: string; newId?: string; attributes?: Record<string, unknown> }
  | { actionType: 'separe.action.document.restore'; publishedId: string; revision: string }
  | { actionType: 'separe.action.document.translate'; publishedId: string; lang: string; translationId?: string; attributes?: Record<string, unknown>; copyTranslatable?: boolean }
  /** Make a document public or private (types with perDocumentVisibility); null: the type's default. */
  | { actionType: 'separe.action.document.visibility'; publishedId: string; visibility: 'public' | 'private' | null }
  /** TES-567: a note at the top of the document's corrections log (types with options.corrections), in its draft. */
  | { actionType: 'separe.action.document.correction'; publishedId: string; kind?: 'correction' | 'update' | 'clarification'; text: string; date?: string }
  | { actionType: 'separe.action.release.revert'; releaseId: string }
export interface ActionOptions extends RequestTagOptions {
  /** Validate and report without writing. */
  dryRun?: boolean
  strict?: boolean
  /** Also return the written documents. */
  returnDocuments?: boolean
  transactionId?: string
  /** Override the client token for this call. */
  token?: string
  signal?: AbortSignal
}
/** What POST /data/actions answers. */
export interface ActionResult extends MutationResult {
  /** One entry per publish: `created` for a first publish, else `fields`, the top-level fields where the live version changes. */
  published?: Array<{ id: string; created: boolean; fields: string[] }>
}

export interface UploadOptions extends RequestTagOptions {
  filename?: string
  contentType?: string
  altText?: string
  title?: string
  signal?: AbortSignal
}

// ---------------------------------------------------------------- WS-K: routes
export interface RouteRequestOptions extends RequestTagOptions {
  site?: string
  perspective?: 'published' | 'drafts'
  token?: string
  signal?: AbortSignal
  cache?: RequestCache
  next?: NextFetchOptions
}
export interface RouteSwitcherEntry { lang: string; tag: string; nativeName: string; flag?: string; dir: 'ltr' | 'rtl'; url: string; current: boolean; available: boolean; fallback?: boolean }
export interface RouteAlternate { lang: string; tag: string; url: string }
export interface ResolvedRoute {
  status: 200
  /** `app`: an app-defined route from `pathnames` (TES-248); see `route` and `params`. */
  kind: 'document' | 'archive' | 'root' | 'app'
  site: string
  lang: string
  tag: string
  dir: 'ltr' | 'rtl'
  type: string | null
  id: string | null
  groupId: string | null
  path: string
  url: string
  canonical: string
  fallback: boolean
  sourceLang?: string
  segments: string[]
  alternates: RouteAlternate[]
  xDefault: string | null
  switcher: RouteSwitcherEntry[]
  /** kind "app": the internal path (pathnames key), e.g. `/shop/{category}`. */
  route?: string
  params?: Record<string, string>
}
/** 301/302/307 only come from managed redirects (`reason: "redirect"`). */
export interface RedirectRoute { status: 301 | 302 | 307 | 308; redirect: string; site: string; lang?: string; reason: string; redirectId?: string }
export interface MissingRoute { status: 404; site: string; lang: string; tag: string; dir: 'ltr' | 'rtl'; switcher: RouteSwitcherEntry[] }
export type RouteResult = ResolvedRoute | RedirectRoute | MissingRoute
export interface DocUrl { url: string; path: string; fallback?: boolean; sourceLang?: string }
export interface ListedRoute { lang: string; path: string; url: string; segments: string[]; type: string; id: string | null; kind: 'current' | 'fallback' | 'archive' }
export interface SitemapEntry { url: string; lastModified?: string; changeFrequency?: string; priority?: number; alternates: { languages: Record<string, string> }; /** 0.18: absolute image URLs (image sitemap) */ images?: string[] }
/** 0.98: `GET …/routes/<dataset>/sitemap/pages`. */
export interface SitemapPages {
  site: string
  /** The `?host=` the files are for (a host of the site), or null: every host of the site. */
  host: string | null
  /** Who serves the sitemap (SEO › Sitemap › Served from): the website, or Separe (cross-submit). */
  servedFrom: 'website' | 'separe'
  /** The sitemap URL to submit to search engines. */
  url: string
  total: number
  pageSize: number
  pages: number
  /** More than one file: sitemap.xml is a `<sitemapindex>`. */
  index: boolean
  files: { page: number; url: string; urls: number; lastModified?: string }[]
}
export interface PublicRoutingConfig {
  site: string
  strategy: 'prefix' | 'prefix-except-default' | 'none' | 'query'
  trailingSlash: 'never' | 'always'
  detectLanguage: boolean
  defaultLanguage: string
  primaryOrigin: string
  xDefault: 'default-language' | 'none'
  languages: { id: string; tag: string; nativeName: string; title: string; prefix: string; dir: 'ltr' | 'rtl'; flag?: string; origin: string; isDefault: boolean; root: string }[]
  archives: Record<string, Record<string, string>>
  patterns: Record<string, Record<string, string>>
  /** Strategy "query": the language parameter (default `lang`). */
  queryParam?: string
  /** App-defined routes: internal path → language → public path (TES-248). */
  pathnames?: Record<string, Record<string, string>>
  /** Managed redirects of the site (TES-248), applied first by the Next proxy. */
  redirects?: Redirect[]
}
/** `GET …/routes/<dataset>/config` and `separe routes pull`. */
export interface RoutingBundle { version: 1; defaultSite: string; sites: PublicRoutingConfig[] }

export interface RoutesApi {
  /** What is at this path? With `lang`, `path` is language-relative (the part after `/[lang]`). */
  resolve(path: string, options?: RouteRequestOptions & { host?: string; lang?: string }): Promise<RouteResult>
  /** A document's URL in every language (any member of a translation group). */
  urls(id: string, options?: RouteRequestOptions): Promise<{ id: string; groupId: string | null; type: string | null; site: string; urls: Record<string, DocUrl> }>
  /** Batch form for menus: each id's URL in `lang`. */
  urlsFor(ids: string[], options?: RouteRequestOptions & { lang?: string }): Promise<Record<string, DocUrl | null>>
  list(options?: RouteRequestOptions & { lang?: string; type?: string }): Promise<ListedRoute[]>
  /**
   * One file of the sitemap: `page` (1, 2, …), else the first (0.98: never more than one file; `sitemapPages()` says how
   * many there are). `host`: only the URLs on that host (domain per language).
   */
  sitemap(options?: RouteRequestOptions & { host?: string; origin?: string; page?: number | string }): Promise<SitemapEntry[]>
  /** 0.98: the files of the sitemap, public like the sitemap (no token): for `generateSitemaps()` and sitemap indexes. */
  sitemapPages(options?: RouteRequestOptions & { host?: string; origin?: string; base?: string }): Promise<SitemapPages>
  /**
   * 0.98: the sitemap as XML: one `<urlset>`, or a `<sitemapindex>` when it has several files. The index points at the
   * website (`<site URL>/sitemap.xml?page=n`, or `base`: `/sitemap` → `/sitemap/1.xml`), or at Separe when Separe serves it.
   */
  sitemapXml(options?: RouteRequestOptions & { host?: string; origin?: string; base?: string; page?: number | string }): Promise<string>
  config(options?: RouteRequestOptions): Promise<RoutingBundle>
  /** TES-248: the managed redirects of a site (enabled ones, in matching order). */
  redirects(options?: RouteRequestOptions): Promise<Redirect[]>
}

// ---------------------------------------------------------------- 0.99 (TES-557): feeds
export type FeedFormat = 'rss' | 'atom' | 'json'
export interface FeedUrl { /** The self link: the website URL, or Separe's when Separe serves the site's feeds. */ url: string; website: string | null; separe: string; /** The media type: application/rss+xml, application/atom+xml or application/feed+json. */ type: string }
export interface ListedFeed {
  key: string
  scope: 'site' | 'type' | 'term' | 'author'
  site: string
  lang: string
  /** BCP 47 tag of the language. */
  tag: string
  /** A type feed: its type; a term or author feed: the term's or author's type. */
  type?: string
  /** A term or author feed: the document id. */
  ref?: string
  title: string
  homeUrl: string
  limit: number
  fullContent: boolean
  itemTypes: string[]
  urls: Partial<Record<FeedFormat, FeedUrl>>
}
/** 0.100 (TES-656): the formats of a custom feed. */
export type CustomFeedFormat = 'xml' | 'json' | 'csv'
/** 0.100 (TES-656): a custom feed of a site in one language (`/feeds/<name>.<xml|json|csv>`). */
export interface ListedCustomFeed {
  key: string
  name: string
  site: string
  lang: string
  tag: string
  /** The document type it exports. */
  type: string
  title: string
  description?: string
  limit: number
  /** Per format: the self link, the website and Separe URLs, and the media type (application/xml, application/json, text/csv). */
  urls: Partial<Record<CustomFeedFormat, FeedUrl>>
}
export interface FeedList { site: string; servedFrom: 'website' | 'separe'; formats: FeedFormat[]; hub: string | null; total: number; offset: number; limit: number; next: number | null; feeds: ListedFeed[]; /** 0.100: the site's custom feeds (left out when `path` is given). */ custom?: ListedCustomFeed[] }
export interface FeedRequestOptions extends RequestTagOptions { site?: string; token?: string | null; signal?: AbortSignal; cache?: RequestCache; next?: NextFetchOptions; /** The origin item links use when the site has no URL. */ origin?: string }
export interface FeedResponse { status: number; body: string; contentType: string | null; etag: string | null; lastModified: string | null }
export interface FeedsApi {
  /** The feeds of a site. `path` (and `host`): the feeds to advertise on that page (autodiscovery). */
  list(options?: FeedRequestOptions & { lang?: string; scope?: ListedFeed['scope']; path?: string; host?: string; offset?: number; limit?: number }): Promise<FeedList>
  /**
   * One feed as the server sends it. `path`: the feed's website path (`/blog/feed.xml`; the format from the extension),
   * else `format` with `type`, `term` or `author` (else the site-wide feed) and `lang`. `custom`: the custom feed of that
   * name, in `format` xml, json (the default) or csv (0.100).
   */
  fetch(options: FeedRequestOptions & { path?: string; host?: string; format?: FeedFormat | CustomFeedFormat; lang?: string; type?: string; term?: string; author?: string; custom?: string; ifNoneMatch?: string; ifModifiedSince?: string }): Promise<FeedResponse>
  /** One feed's body (XML, the JSON Feed or a custom feed's JSON as text, CSV). */
  get(options: FeedRequestOptions & { path?: string; host?: string; format?: FeedFormat | CustomFeedFormat; lang?: string; type?: string; term?: string; author?: string; custom?: string }): Promise<string>
  /** 0.100 (TES-656): the items of a custom feed as JSON (the array of objects its fields describe). */
  custom<T = Record<string, unknown>>(name: string, options?: FeedRequestOptions & { lang?: string }): Promise<T[]>
}

/**
 * TES-483: a public profile (the `profiles` module), as a website reads it: from `client.profiles`, or from `->` on a
 * user field in GROQ. Fields the person did not make public are absent. `Fields` are the project's custom profile
 * fields (the schema's object type with `profile: true`; `separe typegen` emits its interface).
 */
export interface Profile<Fields = Record<string, unknown>> {
  _type: 'separe.profile'
  /** The user id (`usr_…`): what a `user` field stores. */
  _id: string
  name: string | null
  avatar?: { url: string } | null
  title?: string
  bio?: string
  pronouns?: string
  links?: { label: string; url: string }[]
  /** The profile's URL key in this project. */
  slug: string | null
  fields: Partial<Fields>
  updatedAt: string | null
}
/** A document in an author archive. */
export interface ProfileDocument { _id: string; _type: string; _createdAt: string; _updatedAt: string; title: string; slug?: string }
/** `client.profiles.content()`: `linked` name the person in a user field (an author document); `documents` name the person or reference a linked document. */
export interface ProfileContent<Fields = Record<string, unknown>> { profile: Profile<Fields>; linked: ProfileDocument[]; documents: ProfileDocument[]; total: number }
type ProfileRequestOptions = Omit<RouteRequestOptions, 'site' | 'perspective'>
export interface ProfilesApi {
  /** Public profiles of the project, by name: one page (`page` from 1, `pageSize` default 100, max 500). */
  list<Fields = Record<string, unknown>>(options?: ProfileRequestOptions & { page?: number; pageSize?: number }): Promise<Profile<Fields>[]>
  /** One public profile by user id or slug; null when there is none. */
  get<Fields = Record<string, unknown>>(idOrSlug: string, options?: ProfileRequestOptions): Promise<Profile<Fields> | null>
  /** The author archive of a public profile; null when there is none. */
  content<Fields = Record<string, unknown>>(idOrSlug: string, options?: ProfileRequestOptions & { type?: string | string[]; page?: number; pageSize?: number }): Promise<ProfileContent<Fields> | null>
}

/** TES-247: `client.dictionary(locale)`. */
export interface DictionaryResponse { locale: string; tag: string; dir: 'ltr' | 'rtl'; chain: string[]; messages: Record<string, DictionaryMessage>; fallbacks: Record<string, string>; missing: string[] }
export interface DictionaryBundle { languages: string[]; defaultLanguage: string; entries: Record<string, Record<string, DictionaryMessage>> }
/** WS-I 0.15: one missing key for `client.registerDictionaryKeys()`. */
export interface MissingDictionaryKey { key: string; defaultValue?: DictionaryMessage; description?: string; params?: string[] }
/** WS-I 0.15: result of registering missing keys: names only (created now, already existing), never texts. */
export interface RegisterDictionaryKeysResult { dryRun: boolean; lang: string; created: string[]; existing: string[] }

/**
 * 0.15 (WS-G): the values each form accepts, by form (type) name. `separe typegen` fills it in through module
 * augmentation (`declare module 'separe' { interface SepareForms { contact: ContactSubmission } }`).
 */
export interface SepareForms {}
/** A form name `client.forms.submit()` knows the values of (a key of `SepareForms`). */
export type TypedForm = keyof SepareForms & string

export interface FormsApi {
  /** Submit a form defined in code (POST /forms/:dataset/:name). Typed values when typegen output is in the project. */
  submit<K extends string>(name: K, values: (K extends TypedForm ? SepareForms[K] : Record<string, unknown>) | FormData, options?: SubmitFormOptions): Promise<SubmitFormResult>
}

export interface SubmitFormOptions extends RequestTagOptions {
  /** Path or URL of the page the form was on. Sent as `_page`. */
  page?: string
  /** The heading the visitor saw above the form. Sent as `_formTitle`. */
  formTitle?: string
  /** Captcha widget token (Turnstile / hCaptcha / reCAPTCHA). Sent as `_captcha`. */
  captchaToken?: string
  /**
   * The visitor's screen size, sent as `_screen` ("1440x900"): `true` reads `window.screen` in the browser; in a server
   * action pass the value the page sent (a string or `{ width, height }`). Kept only while the server's client details
   * module records forms; anything but whole numbers from 1 to 16384 throws a TypeError before sending.
   */
  screen?: boolean | string | { width: number; height: number }
  /** Files by field name; switches the request to multipart/form-data. */
  files?: Record<string, Blob | Blob[]>
  /** Retries with the same key return the first result instead of creating a duplicate. */
  idempotencyKey?: string
  /** Server-side only: the visitor's IP, so per-visitor rate limits apply (honoured only with a token). */
  clientIp?: string
  /** Server-side only: the visitor's user agent, for the server's client details module (honoured only with a token). */
  clientUserAgent?: string
  /** Override the client token. Use a write-only (`content:create`) token, never a read token. */
  token?: string
  signal?: AbortSignal
}

export interface SubmitFormResult {
  ok: true
  id: string
  replayed?: boolean
}

export type ReleaseType = 'asap' | 'scheduled' | 'undecided'
export type ReleaseState = 'active' | 'scheduled' | 'published' | 'archived'
export interface Release {
  id: string
  title: string
  description: string
  releaseType: ReleaseType
  state: ReleaseState
  publishAt: string | null
  timezone: string | null
  reverts: string | null
  publishedAt: string | null
  publishedBy: string | null
  transactionId: string | null
  archivedAt: string | null
  error: { code: string; message: string; at: string; details?: unknown } | null
  /** `release:<id>`: pass it as `perspective` to query the release. */
  perspective: string
  documentCount?: number
  createdBy: string
  createdAt: string
  updatedAt: string
}
export interface ReleaseDocument { id: string; type: string; action: 'upsert' | 'unpublish'; rev: string; status: 'new' | 'changed' | 'unpublish'; outdated: boolean; title: string; updatedAt: string }
export interface ReleaseValidation { valid: boolean; documents: { id: string; type: string; action: string; valid: boolean; errors: unknown[]; warnings: unknown[] }[]; error?: { code: string; message: string } }
export interface DocumentSchedule { id: string; documentId: string; action: 'publish' | 'unpublish'; runAt: string; timezone: string | null; state: 'scheduled' | 'done' | 'failed' | 'cancelled'; error: { code: string; message: string } | null }
type ReqOpts = { token?: string; signal?: AbortSignal } & RequestTagOptions
/** The metadata of a release (`sanity.action.release.create` / `edit`). */
export interface ReleaseMetadata { title?: string; description?: string; releaseType?: ReleaseType; intendedPublishAt?: string; [key: string]: unknown }
/** `client.releases`, like @sanity/client's. Reads use the release routes; writes are release actions (POST /data/actions). */
export interface ReleasesApi {
  getAll(options?: ReqOpts & { state?: ReleaseState | ReleaseState[] }): Promise<Release[]>
  /** The release and its documents; `undefined` when there is none with this id. */
  get(args: { releaseId: string }, options?: ReqOpts): Promise<(Release & { documents: ReleaseDocument[] }) | undefined>
  /** One entry per version in the release. */
  getDocuments(args: { releaseId: string }, options?: ReqOpts): Promise<ReleaseDocument[]>
  /** `releaseId` is generated when missing (`r` + 8 characters); `metadata.releaseType` defaults to `undecided`. */
  create(release?: { releaseId?: string; metadata?: ReleaseMetadata }, options?: ActionOptions): Promise<ActionResult & { releaseId: string; metadata: ReleaseMetadata }>
  /** `patch` applies to the release document, e.g. `{ set: { metadata: { title: 'New title' } } }`. */
  edit(args: { releaseId: string; patch: PatchOperations }, options?: ActionOptions): Promise<ActionResult>
  /** Publishes every version atomically; `{ dryRun: true }` only validates. */
  publish(args: { releaseId: string }, options?: ActionOptions): Promise<ActionResult>
  schedule(args: { releaseId: string; publishAt: string | Date }, options?: ActionOptions): Promise<ActionResult>
  unschedule(args: { releaseId: string }, options?: ActionOptions): Promise<ActionResult>
  archive(args: { releaseId: string }, options?: ActionOptions): Promise<ActionResult>
  unarchive(args: { releaseId: string }, options?: ActionOptions): Promise<ActionResult>
  delete(args: { releaseId: string }, options?: ActionOptions): Promise<ActionResult>
  /** Separe: a new release that restores the revisions from before this release was published. */
  revert(args: { releaseId: string }, options?: ActionOptions): Promise<ActionResult>
}
/** Document schedules: publish or unpublish one document at a time, without a release. */
export interface SchedulesApi {
  list(options?: ReqOpts & { documentId?: string; state?: DocumentSchedule['state'] | DocumentSchedule['state'][] }): Promise<DocumentSchedule[]>
  create(args: { documentId: string; at: string | Date; action?: 'publish' | 'unpublish'; timezone?: string }, options?: ReqOpts): Promise<DocumentSchedule>
  cancel(args: { scheduleId: string }, options?: ReqOpts): Promise<DocumentSchedule>
}
// ---------------------------------------------------------------- TES-008: live content API
/** A content change (SSE `message`). Never contains document content: refetch what the tags or ids name. */
export interface LiveChangeEvent {
  type: 'change'
  /** Event id `<boot>-<seq>` (Last-Event-ID). */
  id: string
  /** Cache tags to revalidate, all in the project's namespace: `separe:<project>:ds:<dataset>`, `separe:<project>:untyped`, `separe:<project>:type:<type>`, `separe:<project>:doc:<id>`, `separe:<project>:routes`; a dataset-wide change also carries the root tag `separe:<project>`. */
  tags: string[]
  /** Changed ids as stored (drafts keep `drafts.`); empty when `scope` is `dataset`. */
  documentIds: string[]
  /** `published` when published content changed, `drafts` when only drafts did. */
  perspective: 'published' | 'drafts'
  at: string
  /** `dataset`: many documents changed at once (import, restore, files edited on disk); refetch everything. */
  scope?: 'dataset'
  /** Only for principals with content:read. */
  transactionId?: string
  /** Only for principals with content:read. */
  author?: { id: string; name: string; kind: 'user' | 'token' | 'agent' | 'system' }
  /** TES-283: HMAC signature for a website's revalidation action; set when the project has a preview secret. */
  sig?: string
}
export interface LiveWelcomeEvent { type: 'welcome'; projectId: string; dataset: string; perspective: Perspective; lastEventId: string; at: string; pingSeconds: number }
/** The server could not replay what was missed (server restarted, or too long offline): refetch everything. */
export interface LiveRestartEvent { type: 'restart'; reason: 'server_restarted' | 'history_too_old' | 'invalid_event_id'; lastEventId: string; at: string; /** The project's root tag, `["separe:<project>"]` (everything). */ tags: string[]; /** TES-283: see LiveChangeEvent.sig */ sig?: string }
/** The credentials stopped being valid; the stream ends and is not retried. */
export interface LiveGoawayEvent { type: 'goaway'; reason: string; at: string }
export type LiveMessage = LiveChangeEvent | LiveWelcomeEvent | LiveRestartEvent | LiveGoawayEvent
export interface LiveEventsOptions {
  /** Also report draft changes (perspective `drafts`; needs a token with content:read). */
  includeDrafts?: boolean
  perspective?: Perspective
  /** Request tag (`?tag=`, after the client's `requestTagPrefix`). Default `live` (`next-live` from separe/next). */
  tag?: string
  /** Only yield change events that carry one of these cache tags. */
  tags?: string[]
  /** Continue after this event id (e.g. a stored `lastEventId`). */
  lastEventId?: string
  token?: string
  signal?: AbortSignal
}
export interface LiveEventStream extends AsyncIterableIterator<LiveMessage> {
  /** Stop listening. */
  close(): void
  /** The last change id seen. */
  readonly lastEventId: string | null
}
/** Parse an SSE byte stream (used by `client.live.events`). */
export declare function parseServerSentEvents(body: ReadableStream<Uint8Array>, onBytes?: () => void): AsyncGenerator<{ event: string; id?: string; data: string; retry?: number }>

/** How a document points at another one (`getBacklinks`). */
export interface BacklinkVia {
  kind: 'field' | 'mention' | 'link' | 'extra' | 'parent'
  /** The top-level field that holds it (`extraProperties` for a note's own property). */
  field: string
  /** field, parent: the field's title; extra: the property's name. */
  title?: string
  /** mention, link: the `_key` of the block it is in, the keyed path of the mention or annotation, and up to 160 characters of text around it. */
  block?: string
  path?: string
  snippet?: string
  /** mention, link: the block of the target it points at, when it names one. */
  targetBlock?: string
}
export interface Backlink { id: string; type: string; title: string; icon: string | null; status: 'draft' | 'changed' | 'published'; updatedAt: string | null; via: BacklinkVia[] }
export interface Backlinks { id: string; total: number; next: string | null; backlinks: Backlink[] }
export interface BacklinksOptions extends RequestTagOptions {
  /** `drafts` (the default with a token that reads content) or `published`. */
  perspective?: 'drafts' | 'published'
  /** Only backlinks from these document types. */
  types?: string[]
  /** 1 to 200, default 50. */
  limit?: number
  /** The `next` of the previous answer. */
  cursor?: string
  /** Also list child pages of a page tree (`kind: "parent"`). */
  includeTree?: boolean
  token?: string
  signal?: AbortSignal
}

/** TES-432: a search request (`client.search(q, options)`). */
export interface SearchOptions extends RequestTagOptions {
  /** Only these document types. */
  types?: string[]
  /** Only documents in these languages (field-level translations match in their language). */
  languages?: string[]
  /** One language (the same as `languages: [language]`). */
  language?: string
  /** Only documents of this site; documents that are not site scoped belong to every site. */
  site?: string
  /** Only documents that reference every one of these taxonomy term ids. */
  terms?: string[]
  /** `published` (the default) or `drafts` (needs a token with content:read). */
  perspective?: 'published' | 'drafts'
  /** `public`: public documents only, whatever the token may read (a website that searches with a server-side read token). */
  visibility?: 'public'
  /** Counts per value (at most two without a token); facets are disjunctive (a facet counts as if its own filter were not set). */
  facets?: ('type' | 'language' | 'site' | 'terms')[]
  /** A GROQ-lite filter each match must pass (with `params`); it looks at the best 1000 matches. */
  filter?: string
  /** A GROQ-lite projection of each hit's document, e.g. `{_id, title, "slug": slug.current}`. */
  projection?: string
  params?: QueryParams
  /** false: no typo corrections. */
  typos?: boolean
  /** From 1. */
  page?: number
  /** 1 to 100, default 20. */
  pageSize?: number
  sort?: 'relevance' | 'updatedAt' | 'title'
  order?: 'asc' | 'desc'
  token?: string
  signal?: AbortSignal
  cache?: RequestCache
  /** Passed through to `fetch` init for Next.js' data cache. */
  next?: NextFetchOptions
}
export interface SearchHighlight { path: string; /** HTML escaped, the matched words in `<mark>…</mark>`. */ snippet: string }
export interface SearchHit<D = unknown> { id: string; type: string; lang: string; title: string; score: number; updatedAt: string | null; highlights: SearchHighlight[]; /** With `projection`. */ document?: D }
export interface SearchFacetValue { value: string; count: number; title?: string }
export interface SearchResult<D = unknown> {
  query: string
  perspective: 'published' | 'drafts'
  /** words; typos (corrected, see `corrections`); substring (words inside words); none. */
  matched: 'words' | 'typos' | 'substring' | 'none'
  corrections?: { word: string; matches: string[] }[]
  /**
   * `total` is a lower bound (show it as "1000+"): without a token totals stop at 1000, and a `filter` (or a search
   * while the index is being built) looks at the best 1000 matches only.
   */
  capped?: boolean
  hits: SearchHit<D>[]
  page: number
  pageSize: number
  total: number
  pages: number
  sort: string
  order: 'asc' | 'desc'
  facets?: Partial<Record<'type' | 'language' | 'site' | 'terms', SearchFacetValue[]>>
  /** The index is being built or caught up: results may be incomplete for a moment (`{ done, total }` for callers who read everything, else `true`). */
  indexing?: { done: number; total: number } | true
  ms: number
}

export interface SepareClient {
  routes: RoutesApi
  /** 0.99 (TES-557): RSS, Atom and JSON feeds of the site (the `feeds` module). */
  feeds: FeedsApi
  /** TES-010: content releases, like @sanity/client's `client.releases`. */
  releases: ReleasesApi
  /** Document schedules (publish or unpublish one document later, without a release). */
  schedules: SchedulesApi
  /** TES-483: public profiles and author archives (the `profiles` module). */
  profiles: ProfilesApi
  /** TES-247: the UI dictionary, resolved for `locale` (fallback chain applied), or every language without one. */
  dictionary(locale: string, options?: Omit<RouteRequestOptions, 'site' | 'perspective'> & { prefix?: string }): Promise<DictionaryResponse>
  dictionary(locale?: undefined | '', options?: Omit<RouteRequestOptions, 'site' | 'perspective'> & { prefix?: string }): Promise<DictionaryBundle>
  /** WS-I 0.15: register missing dictionary keys (new keys only, marked "new"); token with `dictionary:register`. */
  registerDictionaryKeys(keys: (string | MissingDictionaryKey)[], options?: { token?: string; source?: 'auto' | 'extract'; lang?: string; dryRun?: boolean; signal?: AbortSignal } & RequestTagOptions): Promise<RegisterDictionaryKeysResult>
  /** TES-019: a query from `defineQuery()` that `separe typegen` has seen returns its generated result type. */
  fetch<Q extends TypedQuery>(query: Q, params?: QueryParams, options?: QueryOptions & { filterResponse?: true }): Promise<SepareQueries[Q]>
  fetch<Q extends TypedQuery>(query: Q, params: QueryParams | undefined, options: QueryOptions & { filterResponse: false }): Promise<RawQueryResponse<SepareQueries[Q]>>
  fetch<R = any>(query: string, params?: QueryParams, options?: QueryOptions & { filterResponse?: true }): Promise<R>
  fetch<R = any>(query: string, params: QueryParams | undefined, options: QueryOptions & { filterResponse: false }): Promise<RawQueryResponse<R>>
  getDocument<T extends SanityDocumentLike = SanityDocumentLike>(id: string, options?: { token?: string; signal?: AbortSignal } & RequestTagOptions): Promise<T | undefined>
  /** Returns one entry per requested id, `null` where missing. */
  getDocuments<T extends SanityDocumentLike = SanityDocumentLike>(ids: string[], options?: { token?: string; signal?: AbortSignal } & RequestTagOptions): Promise<Array<T | null>>
  /**
   * The documents that point at a document, and how: a reference field, a mention or a link in rich text, a relation
   * page property. Read with the caller's access, like a query: without a token, the published, public documents of a
   * public dataset. A document the caller may not read rejects with 404.
   */
  getBacklinks(id: string, options?: BacklinksOptions): Promise<Backlinks>
  /**
   * TES-432: full-text search over the dataset: ranked hits with highlights, paging and facets. Without a token: the
   * published, public documents of a public dataset. Helpers for search pages: `separe/search`.
   */
  search<D = unknown>(q: string, options?: SearchOptions): Promise<SearchResult<D>>
  /** Raw mutations, a `Patch` or a `Transaction`; resolves to the full result. */
  mutate(mutations: Mutation | Mutation[] | Patch | Transaction, options?: MutateOptions): Promise<MutationResult>
  /** 0.17: like @sanity/client. Default: the created document; `{ returnDocuments: false }` gives the ids result. */
  create<R extends SanityDocumentLike = SanityDocumentLike>(doc: DocumentStub, options?: FirstDocumentOptions): Promise<R>
  create(doc: DocumentStub, options: FirstDocumentIdOptions): Promise<SingleMutationResult>
  createOrReplace<R extends SanityDocumentLike = SanityDocumentLike>(doc: IdentifiedDocumentStub, options?: FirstDocumentOptions): Promise<R>
  createOrReplace(doc: IdentifiedDocumentStub, options: FirstDocumentIdOptions): Promise<SingleMutationResult>
  createIfNotExists<R extends SanityDocumentLike = SanityDocumentLike>(doc: IdentifiedDocumentStub, options?: FirstDocumentOptions): Promise<R>
  createIfNotExists(doc: IdentifiedDocumentStub, options: FirstDocumentIdOptions): Promise<SingleMutationResult>
  /** `delete(id)` or `delete({ query, params })`. Default: `{ transactionId, results, documentIds }`. */
  delete(selection: MutationSelection, options?: WriteOptions): Promise<MultipleMutationResult>
  /** `client.patch('post-1').set({ title }).inc({ views: 1 }).commit()` */
  patch(selection: MutationSelection, operations?: PatchOperations): Patch
  /** `client.transaction().create({…}).patch(id, (p) => p.set({…})).commit()` */
  transaction(mutations?: Mutation[]): Transaction
  /** Document, version and release actions with Sanity's names (`sanity.action.*`) and Separe's (`separe.action.*`). */
  action(actions: Action | Action[], options?: ActionOptions): Promise<ActionResult>
  /** A draft (no `releaseId`) or release version of a document, from `document` or from `baseId`. */
  createVersion(args: { document: { _type: string; [key: string]: unknown }; publishedId: string; releaseId?: string } | { document: IdentifiedDocumentStub; publishedId?: string; releaseId?: string } | { baseId: string; publishedId: string; releaseId?: string; ifBaseRevisionId?: string }, options?: ActionOptions): Promise<ActionResult>
  /** Discard the draft (no `releaseId`) or the release version. */
  discardVersion(args: { publishedId: string; releaseId?: string }, purge?: boolean, options?: ActionOptions): Promise<ActionResult>
  /** Replace the draft or release version with `document`. */
  replaceVersion(args: { document: { _type: string; [key: string]: unknown }; publishedId: string; releaseId?: string } | { document: IdentifiedDocumentStub; publishedId?: string; releaseId?: string }, options?: ActionOptions): Promise<ActionResult>
  /** Mark the document to be unpublished when the release is published. */
  unpublishVersion(args: { publishedId: string; releaseId: string }, options?: ActionOptions): Promise<ActionResult>
  assets: {
    upload(kind: 'image' | 'file', body: Blob | ArrayBuffer | Uint8Array, options?: UploadOptions): Promise<SanityDocumentLike & { url: string }>
  }
  /** 0.15 (WS-G): forms defined in code: `client.forms.submit('contact', values)` (typed with typegen output). */
  forms: FormsApi
  /** TES-008: live content API. `for await (const e of client.live.events({ includeDrafts: true })) …` */
  live: { events(options?: LiveEventsOptions): LiveEventStream }
  withConfig(partial: Partial<ClientConfig>): SepareClient
  config(): Required<Pick<ClientConfig, 'apiHost' | 'projectId' | 'dataset' | 'apiVersion' | 'perspective' | 'useCdn'>> & ClientConfig
}

/** TES-417: the base URL of the project API for a client config: `<apiHost>/p/<projectId>/v<version>`, or the project host with `useProjectHostname`. */
export declare function projectApiBase(config: Pick<ClientConfig, 'apiHost' | 'projectId' | 'apiVersion' | 'useProjectHostname'>): string

export declare class SepareClientError extends Error {
  constructor(status: number, body: unknown, fallbackMessage?: string)
  status: number
  code: string
  details?: unknown
  hint?: string
  responseBody: unknown
}

export declare function createClient(config: ClientConfig): SepareClient

