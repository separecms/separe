// SEO metadata from the CMS (the built-in SEO plugin, `separe/next/seo`). The CMS resolves every value once, from the
// page's own `seo` field through the per-type and site defaults of Site settings › SEO, so this site never builds
// titles, canonicals or hreflang itself:
//   app/[site]/[lang]/layout.tsx       seo.siteMetadata({ site, lang })   metadataBase, title template, sharing, verification
//   app/[site]/[lang]/[[...path]]      seo.metadata({ path, site })       documents, the homepage and archives (/blog)
//   app/[site]/[lang]/contact          seo.metadata({ path, site })       an app route
//   app/robots.ts                      seo.robots({ site })               robots.txt, with the rules for AI crawlers
//   app/llms.txt, app/llms-full.txt    seo.llmsTxt, seo.llmsFullTxt       the site's llms.txt (SEO › AI visibility in the Studio)
//   app/page-md                        seo.markdown                       Markdown pages: proxy.ts rewrites /blog/hello.md here
//   proxy.ts                           seo.negotiateMarkdown              the same Markdown for `Accept: text/markdown`
// One deployment serves both sites, so the route handlers read the site from the request (host, or ?site= locally).
// When the CMS does not answer, the helpers below return {} and Next keeps its defaults.
import type { Metadata, MetadataRoute } from 'next'
import { createSeo } from 'separe/next/seo'
import { siteOfRequest } from './i18n'
import { client } from './separe'

const seo = createSeo(client, { site: (request) => (request ? siteOfRequest(request) : undefined) })

/** The root layout's metadata for one site and language. */
export async function siteMetadata(site: string, lang: string): Promise<Metadata> {
  try { return (await seo.siteMetadata({ site, lang })) as Metadata } catch { return {} }
}

/** A page's metadata by its public path (`/blog/hello`, `/de/kontakt`, `/`). */
export async function pageMetadata(site: string, path: string): Promise<Metadata> {
  try { return (await seo.metadata({ path, site })) as Metadata } catch { return {} }
}

/** The page's JSON-LD (WebSite and Organization on the homepage, Article, FAQ and how-to markup) as a script body. */
export async function pageJsonLd(site: string, path: string): Promise<string> {
  try { return seo.jsonLd(await seo.meta({ path, site })) } catch { return '' }
}

/** robots.txt rules of one site (the sitemap URL and the rules for AI crawlers included). */
export async function robots(site: string): Promise<MetadataRoute.Robots> {
  return (await seo.robots({ site })) as MetadataRoute.Robots
}

/** The Google News sitemap XML of one site (SEO › Structured data › Google News); null when it lists no news types. */
export async function newsSitemap(site: string): Promise<string | null> {
  return seo.newsSitemap({ site })
}

/** Route handlers: the site's llms.txt, llms-full.txt (404 until it is on in the CMS) and the Markdown twin of a page; for proxy.ts, the twin at the page's own URL. */
export const { llmsTxt, llmsFullTxt, markdown, negotiateMarkdown } = seo
