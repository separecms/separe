// SPDX-License-Identifier: MIT
// Types for ./next.js (the SEO plugin's Next.js helpers; `separe/next/seo`).
export interface SeoImage { url: string; width?: number; height?: number; alt?: string; /** 0.44: og:image:type, set for generated share cards (image/jpeg). */ type?: string }
export interface SeoRobots { index: boolean; follow: boolean; noarchive?: boolean; noimageindex?: boolean; 'max-snippet'?: number; 'max-image-preview'?: string }
/** Where a value comes from (`explain`): the page, the per-type or site defaults of the site settings, or a built-in default. */
export interface SeoSource { level: 'document' | 'type' | 'page' | 'site' | 'settings' | 'schema' | 'route' | 'builtin' | 'options'; field: string; type?: string; /** `page` level: the app route of the `seoSite.pages[]` entry. */ route?: string; label?: string; from?: SeoSource }
export interface SeoMeta {
  id: string | null; type: string | null; locale: string; tag: string | null; url: string | null; site: string | null
  /** The route kind; `isHome` for the language root (front page document or none). */
  kind: 'document' | 'archive' | 'root' | 'app'; isHome: boolean
  title: string; description: string; canonical: string | null
  robots: SeoRobots
  alternates: { canonical: string | null; languages: Record<string, string> }
  openGraph: { title: string; description: string; url?: string; siteName?: string; type: 'article' | 'website'; /** language_TERRITORY; absent when the territory of the page's language is unknown */ locale?: string; alternateLocale?: string[]; images: SeoImage[]; publishedTime?: string; modifiedTime?: string; section?: string; /** TES-569: article:author, each author's page URL (else the name) */ authors?: string[] }
  twitter: { card: 'summary' | 'summary_large_image'; title: string; description: string; images: string[]; site?: string }
  jsonLd: Record<string, unknown>[]
  /** TES-569: the page's authors (role "author" of its byline, else its author field), in byline order. */
  authors?: { id: string; name: string; url?: string }[]
  /** App routes: the `seoSite.pages[]` entry that gave the title, description, image or noindex (TES-359). */
  page?: { route: string; index: number }
  /** With `explain`. */
  sources?: Record<string, SeoSource | null>
  siteSettings?: { type: string | null; field: string | null; document: string | null; found: boolean; problem?: string }
}
/** `GET /plugins/seo/:pid/site`: what a root layout needs. */
export interface SeoSite {
  site: string | null; lang: string; tag: string; metadataBase: string | null; siteName: string; tagline: string
  title: { default: string; template: string }
  description: string
  openGraph: { type: 'website'; siteName?: string; locale?: string; alternateLocale?: string[]; images: SeoImage[] }
  twitter: { card: 'summary' | 'summary_large_image'; site?: string; images: string[] }
  robots: SeoRobots
  verification: { google?: string; bing?: string; yandex?: string; pinterest?: string; facebook?: string }
  jsonLd: Record<string, unknown>[]
  identity: Record<string, unknown> | null
  siteSettings: { type: string | null; field: string | null; document: string | null; found: boolean }
}
export interface SeoSourceConfig { apiHost: string; projectId: string; dataset?: string; token?: string; apiVersion?: string; /** Called with a URL string (a client's `fetch` option fits). */ fetch?: (input: string, init?: any) => Promise<Response>; /** Retries of a read that failed on the way (default 3; 0: off), as in createClient. */ maxRetries?: number; retryDelay?: (attempt: number) => number }
/** A fetch cache mode (Next.js: 'force-cache' reads once at build time; 'no-store' reads on every request). */
export type SeoCacheMode = 'default' | 'force-cache' | 'no-store' | 'no-cache' | 'reload' | 'only-if-cached'
/**
 * `next` as given; else `cache` with the cache tags and no time-based revalidation (`cache: 'force-cache'` for a static
 * export, so `next build` shows no revalidation interval); else `{ revalidate: 300, tags }`.
 */
type FetchOpts = { next?: { revalidate?: number | false; tags?: string[] }; cache?: SeoCacheMode; token?: string }
export interface SitemapEntry { url: string; lastModified?: string; changeFrequency?: string; priority?: number; alternates: { languages: Record<string, string> }; images?: string[] }
export interface RobotsRules { rules: { userAgent: string | string[]; allow?: string | string[]; disallow?: string | string[]; crawlDelay?: number }[]; sitemap?: string[]; host?: string }
type PageOpts = { id?: string; path?: string; lang?: string; site?: string; url?: string; draft?: boolean; explain?: boolean } & FetchOpts

export function toNextMetadata(meta: SeoMeta | null): Record<string, unknown>
export function toNextSiteMetadata(site: SeoSite | null): Record<string, unknown>
export function toNextVerification(v?: SeoSite['verification']): { google?: string; yandex?: string; other?: Record<string, string> } | undefined
export function jsonLd(meta: { jsonLd?: Record<string, unknown>[] } | null): string
export function createSeo(source: SeoSourceConfig | { config(): SeoSourceConfig }, defaults?: { site?: string; /** The cache mode of every read without its own `next` or `cache`. */ cache?: SeoCacheMode }): {
  meta(o: PageOpts): Promise<SeoMeta | null>
  /** `generateMetadata` of a page: documents, the homepage, archives and app routes (absolute titles). */
  metadata(o: PageOpts): Promise<Record<string, unknown>>
  site(o?: { site?: string; lang?: string } & FetchOpts): Promise<SeoSite | null>
  /** `generateMetadata` of a root layout: metadataBase, title template, description, sharing defaults, verification. */
  siteMetadata(o?: { site?: string; lang?: string } & FetchOpts): Promise<Record<string, unknown>>
  jsonLd(meta: { jsonLd?: Record<string, unknown>[] } | null): string
  /** Robots rules, the GEO plugin's AI crawler rules included when it is on. */
  /** `host`: the request's host; with the sitemap served by Separe, the `Sitemap:` line lists that host's sitemap. */
  robots(o?: { site?: string; host?: string } & FetchOpts): Promise<RobotsRules>
  /** One file of the sitemap: `page` (or Next's `id`), else the first. `host`: only the URLs on that host (domain per language). */
  sitemap(o?: { site?: string; host?: string; origin?: string; page?: number | string; id?: number | string } & FetchOpts): Promise<SitemapEntry[]>
  /** `generateSitemaps()`: one `{ id }` per file (1, 2, …), from the public `…/sitemap/pages` route. */
  sitemapPages(o?: { site?: string; host?: string; origin?: string } & FetchOpts): Promise<{ id: number }[]>
  /**
   * TES-558: the Google News sitemap XML of a site (`app/news-sitemap.xml/route.ts`): the news types' pages of the last
   * two days. `lang`: one language. Null when the site lists no news types.
   */
  newsSitemap(o?: { site?: string; lang?: string } & FetchOpts): Promise<string | null>
}
