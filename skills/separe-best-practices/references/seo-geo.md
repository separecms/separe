# SEO and AI visibility on a website

Two built-in plugins, on by default in every project, do the CMS side: **SEO** (the `seo` field, content analysis, metadata, sitemap rules, robots, JSON-LD presets) and **AI visibility** (`llms.txt`, Markdown twins of pages, AI crawler rules, FAQ, how-to and entity data). The website asks the CMS for the finished values and renders them; it never recomputes titles, canonicals or hreflang itself.

**Jump to:** [Model](#model) · [What the CMS serves](#what-the-cms-serves) · [Next.js: metadata, robots, sitemap](#nextjs-metadata-robots-sitemap) · [Next.js: llms.txt and Markdown pages](#nextjs-llmstxt-and-markdown-pages) · [Other frameworks](#other-frameworks) · [Rules](#rules) · [Checklist](#checklist)

Docs: [SEO](../../../docs/guides/seo.md), [AI visibility (GEO)](../../../docs/guides/geo.md), [URLs and routing: sitemaps and hreflang](../../../docs/guides/urls-and-routing.md#8-sitemaps-and-hreflang).

## Model

Add the plugin's `seo` object to every document type that has a page, in its own group:

```ts
defineType({
  name: 'post',
  type: 'document',
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'content' }),
    defineField({ name: 'slug', type: 'slug', group: 'content' }),
    defineField({ name: 'seo', type: 'seo', group: 'seo' }),
  ],
})

// The site defaults: one settings document per site (`separe init` starts every project with a siteSettings singleton)
defineType({
  name: 'siteSettings',
  type: 'document',
  singleton: 'perSite',
  groups: [{ name: 'seo', title: 'SEO' }],
  fields: [
    defineField({ name: 'siteName', type: 'string', localized: true }),
    defineField({ name: 'seo', type: 'seoSite', group: 'seo' }),
  ],
})
```

- `seo`, `seoSite` (and `geoFaq`, `geoHowTo`, `geoEntity`) are plugin types: reference them by name; they are never pulled into your schema file. A project with its own `seo` object type keeps it (yours wins).
- Empty `seo` fields fall back to the document, the per-type defaults and the site defaults in `seoSite` (site name, title template, description, share image, X handle), so editors fill only what they change. The share image comes from `seo.ogImage`, then the generated card of Share images when it is on for the type (`options.og` on the type; [Share images](../../../docs/guides/share-images.md)), then the type's featured image (`featuredImage: true` or `featuredImage: 'mainImage'` on the type), then an image named `mainImage`, `image`, `cover` or `heroImage`. App routes without a document (`/contact`, `/search`) get their title, description and noindex from `seoSite.pages[]`. The homepage title is the front page's meta title, else "site name – tagline"; the site description is a fallback only on the homepage and in social cards.
- The type needs a permalink (**Settings › Languages & URLs**) so its pages have URLs.
- Which types get SEO (and share images) is one list each: public types with a URL by default, never private types. Decide in code with `options.seo` on the type (`false`, `true` or `{ sitemap: false | { priority, changefreq } }`; `options.og` for cards); an admin switches the others in **Settings › Modules & plugins › SEO › Configure › Content types**. To keep SEO but leave a type out of the sitemap: turn off **In the sitemap** under the type's **Options** in **Settings › Languages & URLs** (`permalinks.<type>.sitemap: { include: false }` in the project's `i18n` settings). The plugin options are `appliesTo` and, for cards, `cardTypes`: `{ on, off }`. For a type SEO does not apply to, the `meta` endpoint still answers its public pages with `applies: false` ([Which types get SEO](../../../docs/guides/seo.md#which-types-get-seo)).
- Site name, title template, description and share image are content (Site settings › SEO, translated per language). Verification codes, sitemap rules and the AI crawler policy are plugin settings, per project: **Settings › Modules & plugins › SEO › Configure**, set by an admin (a server's defaults go in the plugin's `separe.config.*` entry). In the Studio, **SEO** is one sidebar entry with the tabs Audit, Search insights, AI visibility and Share images; llms.txt and the look and templates of the share cards are edited in their tabs. A card that shows a field, such as a price, needs no code: an admin makes a template of blocks in **SEO › Share images** ([Share images](../../../docs/guides/share-images.md#make-a-template-in-the-studio)).

## What the CMS serves

- **Everything for the `<head>` of any page** (documents, the homepage, archives, app routes): title, description, canonical, robots, hreflang, Open Graph, X, JSON-LD. `?id=` instead of `path` works too; `&explain=1` adds the sources.

  ```http
  GET /plugins/seo/<project>/meta?path=/blog/hello&site=main
  ```

- **The root layout**: title template, site name, description, sharing defaults, verification codes, WebSite and Organization.

  ```http
  GET /plugins/seo/<project>/site?site=main&lang=en
  ```

- **`robots.txt` rules** (with the rules for AI crawlers): `GET /plugins/seo/<project>/robots` (`…/robots.txt` for text).
- **Sitemap** with hreflang, `lastmod` and images (`…/sitemap` for JSON):

  ```http
  GET /p/<project>/v1/routes/<dataset>/sitemap.xml?site=
  ```

- **`llms.txt`, `llms-full.txt`**:

  ```http
  GET /plugins/seo/<project>/llms.txt?origin=https://example.com
  ```

- **Markdown twin of a page**:

  ```http
  GET /plugins/seo/<project>/md?path=/<page>&origin=…
  ```

- **Article** (publisher: the SEO site identity), FAQPage, HowTo and author **JSON-LD**: `GET /plugins/seo/<project>/jsonld`.

Published content of public datasets is public; drafts and private datasets need a `content:read` token on the server.

## Next.js: metadata, robots, sitemap

`separe/next/seo` ([Metadata and Next.js](../../../docs/guides/seo/nextjs.md#metadata-and-nextjs)):

```ts
// lib/seo.ts
import { createSeo } from 'separe/next/seo'
import { client } from './separe'
export const seo = createSeo(client, { site: 'main' })
```

```tsx
// app/[lang]/layout.tsx: metadataBase, title template, description, sharing defaults, verification codes
export async function generateMetadata({ params }) {
  const { lang } = await params
  return seo.siteMetadata({ lang })
}

// app/[lang]/[[...path]]/page.tsx: documents, the homepage, archives (absolute titles)
export async function generateMetadata({ params }) {
  const { lang, path = [] } = await params
  return seo.metadata({ path: `/${lang}/${path.join('/')}` })   // the page's public path
}
```

```ts
// app/robots.ts
export default () => seo.robots()
// app/sitemap.ts
export default () => seo.sitemap()
```

JSON-LD: `<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: seo.jsonLd(meta) }} />`, rendered inside an element such as `<main>` and never directly in `<body>` (React keeps body-level scripts when it renders the body again in the browser, which duplicates them) (with AI visibility on, `meta.jsonLd` already holds its Article, FAQ and HowTo data); `seo.jsonLd` escapes `<`, `>` and `&` so content cannot close the script tag. Without the SEO helper, `separeSitemap()` from `defineLive` serves the same sitemap.

## Next.js: llms.txt and Markdown pages

The same helper has the route handlers ([Next.js setup](../../../docs/guides/geo.md#nextjs-setup)):

```ts
// lib/seo.ts: one deployment for several sites picks the site per request, e.g. with
// routeRequest(request, proxyOptions).site of 'separe/next' (examples/next-site/lib/i18n.ts)
export const seo = createSeo(client, { site: (request) => (request ? siteOfRequest(request) : undefined) })
```

```ts
// app/llms.txt/route.ts
import { seo } from '@/lib/seo'
export const GET = seo.llmsTxt
```

```ts
// app/page-md/route.ts (the proxy rewrites /page.md here)
import { seo } from '@/lib/seo'
export const GET = seo.markdown
```

```ts
// proxy.ts: your own access checks, then the Markdown, then fall through to createSepareProxy if you use it; a matcher that skips
// files with an extension must let .md through: '/((?!_next/|api/|.*\\.(?!md$)[a-zA-Z0-9]+$).*)'
import { NextResponse, type NextRequest } from 'next/server'
import { markdownRewrite } from 'separe/next/seo'
import { seo } from '@/lib/seo'
export async function proxy(request: NextRequest) {
  const twin = markdownRewrite(request)                // /blog/hello.md
  if (twin) return NextResponse.rewrite(twin)
  const md = await seo.negotiateMarkdown(request)      // Accept: text/markdown; null: carry on with the HTML
  if (md) return md
  seo.reportHit(request)                   // optional: counts AI crawler visits
  return NextResponse.next()
}
```

Markdown pages and llms.txt hold only what an anonymous visitor may read, whatever the website's token reads; a public rich text field is in them even when the templates never show it: make it private or set the option `markdownFields` ([What Markdown never shows](../../../docs/guides/geo.md#what-markdown-never-shows)).

`seo.robots()` includes the rules for AI crawlers. `jsonLdScript(data)` from `separe/next/seo` escapes your own structured data for a script tag.

## Other frameworks

There is no SEO helper outside Next.js. Fetch the endpoints above in a server route or the page's loader:

- AI disclosure: query `_ai` with the document and show `aiDisclosure(doc._ai)?.text` from `separe/ai-disclosure` under the title (a label for text an AI agent wrote or changed, with the review date). The SEO plugin's JSON-LD already carries `digitalSourceType` for such documents ([AI disclosure](../../../docs/guides/ai-disclosure.md#show-the-disclosure-on-the-website)).
- `<head>`: render the `meta` response (title, description, canonical, robots, `alternates.languages`, `openGraph`, `twitter`); escape JSON-LD before putting it in a script tag.
- `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/<page>.md`: proxy the endpoints; send `Authorization: Bearer <read token>` for a private dataset and the visitor's user agent as `x-geo-user-agent` if AI crawler hits should be counted.

## Rules

- One source of truth: titles, canonicals, hreflang and robots come from the `meta` endpoint (or the helpers), not from page code.
- `stegaClean()` every value that reaches `<head>` in draft mode ([visual-editing](visual-editing.md)).
- A canonical is only for duplicates and must be absolute; a page with a canonical elsewhere leaves the sitemap.
- Do not block AI search crawlers when the user only asked to block training: blocking search removes the site from AI citations. The crawler policy is a setting a person chooses.
- Every image has `alt` ([images](images.md)).

## Checklist

- [ ] Every routed type has the `seo` field and a permalink.
- [ ] The site settings singleton has a `seoSite` field, filled and published for every site and language (the SEO tool page's **Site defaults** checklist is green).
- [ ] The root layout uses `seo.siteMetadata()` (or the `site` endpoint).
- [ ] `generateMetadata` (or the `<head>` of every page) uses the `meta` endpoint.
- [ ] `robots.txt` and `sitemap.xml` come from the CMS; the sitemap URL is in `robots.txt`.
- [ ] JSON-LD is escaped.
- [ ] `/llms.txt` and Markdown twins answer when AI visibility is on.
