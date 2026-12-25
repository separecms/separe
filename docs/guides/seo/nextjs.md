---
updated: 2026-12-25
---

# SEO: Next.js helpers

Give every page of a Next.js website its metadata from the SEO plugin: the helpers for the root layout and `generateMetadata`, and the routes they read.

The guide, with the site defaults, the `seo` field and the content analysis, is [SEO](../seo.md).

## Metadata and Next.js

### Set up the helpers

The Next.js helpers are `separe/next/seo`: dependency-free and typed, the same file as [`plugins/seo/next.js`](../../../plugins/seo/next.js).

1. Create the helper:

   ```ts
   // lib/seo.ts
   import { createSeo } from 'separe/next/seo'
   import { client } from './separe'                 // createClient({ apiHost, projectId, dataset, token? })
   export const seo = createSeo(client, { site: 'main' })
   ```

2. Use it in the root layout and the pages:

   ```tsx
   // app/[lang]/layout.tsx: metadataBase, the title template, description, Open Graph and X defaults, verification
   export async function generateMetadata({ params }) {
     const { lang } = await params
     return seo.siteMetadata({ lang })
   }

   // app/[lang]/[[...path]]/page.tsx: documents, the homepage and archives (absolute titles)
   export async function generateMetadata({ params }) {
     const { lang, path = [] } = await params
     return seo.metadata({ path: `/${lang}/${path.join('/')}` })  // the public path of the page
   }

   export default async function Page({ params }) {
     const meta = await seo.meta({ path: '…' })
     return <main>
       {meta?.jsonLd.length ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: seo.jsonLd(meta) }} /> : null}
       {/* … */}
     </main>
   }
   ```

   Render the JSON-LD script inside an element such as `<main>`, not directly in `<body>`. When React renders the body again in the browser, for example after a hydration error, it keeps the script elements that are direct children of `<body>`. The page then has two copies of the JSON-LD.

3. Add robots.txt and the sitemap:

   ```ts
   // app/robots.ts: the rules, the sitemap lines and the rules for AI crawlers
   export default () => seo.robots()

   // app/sitemap.ts: SEO › Sitemap settings applied, one file per id at /sitemap/<id>.xml (no token needed)
   export const generateSitemaps = () => seo.sitemapPages()
   export default async ({ id }) => seo.sitemap({ id: await id })
   ```

   A sitemap call returns one file. When the sitemap has several, serve the index at `/sitemap.xml` too ([Next.js guide](../frameworks/nextjs.md#sitemap)). With a language on its own domain, pass the request's `host` to `seo.sitemap()` and `seo.robots()`.

   A news site adds the [Google News sitemap](sitemaps.md#google-news-sitemap) with `seo.newsSitemap()` in a route handler.

4. Add `/llms.txt` and the Markdown pages with the same helper: [AI visibility: Next.js setup](../geo.md#nextjs-setup).

[`examples/next-site`](../../../examples/next-site/lib/seo.ts) wires all of it.

How the helpers behave:

- **Absolute titles.** `metadata()` titles are absolute (Next's `title.absolute`), so the layout's template never wraps them twice.
- **App routes.** An app route that does not call `metadata()` still gets the site template, through the layout's `title.template`. One that does gets its [`pages[]`](../seo.md#app-routes) entry, else the route name through the template and the site description.
- **Unknown paths.** For a path that is neither routed nor listed, `seo.meta()` returns `null` and `seo.metadata()` returns `{}`, so the page keeps its own title.
- **Verification codes.** `google` and `yandex` go to Next's `verification`. Bing (`msvalidate.01`), Pinterest (`p:domain_verify`) and Facebook (`facebook-domain-verification`) go to `verification.other`. Rendering them on every page is harmless.
- **Complete objects.** Next replaces nested objects (`openGraph`, `robots`) between the layout and a page instead of merging them, so `metadata()` returns complete objects.
- **Caching.** Answers carry an ETag over the content version. The helper tags its fetches `separe:<projectId>`, so publishing the site settings refreshes every page's metadata. Reads are revalidated every 300 seconds unless you pass `cache` or `next`, per call or for every call with `createSeo(client, { cache: 'force-cache' })` ([Static exports](../frameworks/nextjs.md#static-exports)).
- **Escaping.** `seo.jsonLd()` escapes `<`, `>` and `&`, so content cannot close the script tag.
- **Core sitemap helpers.** `separeSitemap()`, `separeSitemapPages()` and `separeSitemapXml()` from `separe/next` read the same endpoints, so they also get the SEO settings.

### The meta route

```http
GET /plugins/seo/:pid/meta?path=/blog/hello&site=main
```

`?id=` works instead of `?path=`. The answer is what a page puts in `<head>`:

- `title` (absolute), `description`, `canonical` and `robots`;
- `alternates.languages` (hreflang) and `alternates.markdown` (the [Markdown page](../geo.md#markdown-pages), when there is one);
- `openGraph`, with `locale` and `alternateLocale`;
- `twitter`;
- `jsonLd`: WebSite and Organization on the homepage, the page's presets, and, with AI visibility on, the Article, FAQPage and HowTo for published documents;
- `kind` (`document`, `archive`, `app`, `root`) and `isHome`;
- `noPicture` (`{ code, message, hint }`) in a private dataset: why no share picture is named.

Every path the route index knows has metadata: documents, the homepage, archives such as `/blog`, app routes from `pathnames` such as `/contact`, and a language root without a front page. Redirects (old slugs, `/` → `/en`) are followed. Paths listed in the site defaults' [`pages[]`](../seo.md#app-routes), such as `/search`, have metadata too (`kind: "app"`).

- `?explain=1` adds `sources` (where each value came from: `level`, `field` and a `label`) and `siteSettings` (the settings document).
- Published content of public datasets is public. `perspective=drafts` and private datasets need a token with `content:read`.

### The site route

```http
GET /plugins/seo/:pid/site?site=main&lang=en
```

It returns what a root layout needs:

- `siteName` and `tagline`;
- `title.default` (the homepage title) and `title.template` (Next's `%s` form);
- `description`, and the `openGraph`, `twitter` and `robots` defaults;
- `verification` codes;
- `metadataBase`: the site's origin;
- `jsonLd`: WebSite and the identity, for apps that render the homepage themselves;
- `identity`: the Organization or Person node other plugins reference.

It is public like `/meta`. An unknown site answers `404 seo_unknown_site`.
