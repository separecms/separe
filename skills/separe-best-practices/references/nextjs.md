# Next.js with Separe

Next.js (App Router) is the one framework with dedicated Separe helpers, named and shaped like `next-sanity`'s: `separe/next`, `separe/next/live`, `separe/next/revalidate` and `separe/next/visual-editing`. Every other stack uses the framework-neutral entry points. The complete, tested site is `examples/next-site` in the Separe repository, the demo project's website; the long-form guide is [Next.js](../../../docs/guides/frameworks/nextjs.md). For a server with the demo project, `npx separe-server demo website --project <id>`, run where the server is installed, downloads it at the server's version, creates its tokens, writes `.env.local` and starts it on `http://localhost:3000`, where Preview shows it ([`separe demo website`](../../../docs/reference/cli/server.md#demo-website)). It is a reference to read, not a starter for a new site.

`separe/next`, `separe/next/live` and `separe/next/revalidate` are server-only: they hold the helpers that read tokens and secrets. Import them in Server Components, Route Handlers, Server Actions and `proxy.ts` (or in `lib/separe.ts`, which only those import), never in a `'use client'` module. The package exports them under the `react-server` condition; elsewhere each helper throws `SepareServerOnlyError` (with the fix) when it is called or rendered, and a browser logs a console error in development. Pass plain data to client components as props. Scripts outside Next.js run `node --conditions=react-server`.

Jump to:

- [Choose the setup](#choose-the-setup)
- [Install and environment](#install-and-environment)
- [The data module](#the-data-module)
- [Fetching in server components](#fetching-in-server-components)
- [Cache tags and revalidation](#cache-tags-and-revalidation)
- [Draft mode](#draft-mode)
- [Visual editing](#visual-editing)
- [Live content](#live-content)
- [Images and Portable Text](#images-and-portable-text)
- [Metadata and sitemap](#metadata-and-sitemap)
- [Languages, sites and URLs](#languages-sites-and-urls)
- [Firewall](#firewall)
- [Types](#types)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## Choose the setup

| Site | Setup |
|---|---|
| Content changes a few times a day, no previews | Server components with `separeFetch` and a revalidation webhook |
| Editors preview drafts and click to edit | Add draft mode, stega and `<VisualEditing />` |
| Pages must update while open | Add `<SepareLive />` in the root layout and a CORS origin |
| The CMS owns URLs (translated slugs, redirects, several languages or sites) | `createSepareProxy` in `proxy.ts` and one catch-all route |

Prefer server components for every Separe read. A browser should only ever read published content of a public dataset, without a token.

## Install and environment

```bash
npm install separe @portabletext/react
```

The `separe` package is plain JavaScript with types and no runtime dependencies, so `transpilePackages` is not needed. A website does not need `@separecms/server`. Before the package is on npm, install the tarball a Separe checkout builds (see [get-started](get-started.md)).

```bash
# .env.local: server-only, no NEXT_PUBLIC_ prefix on any of these
SEPARE_URL=https://cms.example.com
SEPARE_PROJECT_ID=7cr5wa0e
SEPARE_DATASET=production
SEPARE_READ_TOKEN=tsk_...        # viewer role (content:read), for draft mode
SEPARE_BROWSER_TOKEN=tsk_...     # optional second viewer token, for live draft updates
SEPARE_WEBHOOK_SECRET=...        # the revalidation webhook's secret
SEPARE_PREVIEW_SECRET=...        # Settings > Websites > Draft preview
```

A person creates the tokens in the Studio (**Settings › API › Tokens**) and pastes them into the env file. `npx separe doctor` checks that the server answers, that the package and server versions match and that a query runs.

## The data module

One server-only module holds every piece of Separe wiring. Pages never call `fetch` or build image URLs themselves.

```ts
// lib/separe.ts
import { createClient } from 'separe'
import { defineLive } from 'separe/next/live'
import { createImageUrlBuilder } from 'separe/image'

export const client = createClient({
  apiHost: process.env.SEPARE_URL!,
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: process.env.SEPARE_DATASET ?? 'production',
  apiVersion: '2026-11-01',
  useCdn: true,
  stega: { enabled: true, studioUrl: process.env.SEPARE_URL }, // applied in draft mode only
  mediaUrl: process.env.SEPARE_MEDIA_URL,                       // optional media CDN host
  requestTagPrefix: 'website',                                   // request tags in Analytics: website.<page>
})

export const { separeFetch, SepareLive, getDictionary, resolveRoute, separeStaticParams, separeSitemap } = defineLive({
  client,
  serverToken: process.env.SEPARE_READ_TOKEN,     // server only: drafts in draft mode, published queries otherwise
  browserToken: process.env.SEPARE_BROWSER_TOKEN, // optional; reaches the browser in draft mode only
})

export const urlFor = createImageUrlBuilder(client).image
```

`defineLive` is the counterpart of next-sanity's: `separeFetch` caches published reads with Next's data cache and tags, and in draft mode switches to the Studio's perspective, the server token and `cache: 'no-store'`. Options: [SDK reference: defineLive](../../../docs/reference/sdk/frameworks.md#definelive).

## Fetching in server components

```tsx
// app/blog/[slug]/page.tsx
import { notFound } from 'next/navigation'
import { defineQuery } from 'separe'
import { separeFetch } from '@/lib/separe'

const POST_QUERY = defineQuery(`*[_type == "post" && _lang == $lang && slug.current == $slug][0]{
  _id, _type, title, publishedAt, mainImage, "lqip": mainImage.asset->metadata.lqip, body, "author": author->{ name }
}`)
const SLUGS_QUERY = defineQuery(`*[_type == "post" && _lang == $lang && defined(slug.current)].slug.current`)

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const post = await separeFetch({ query: POST_QUERY, params: { slug, lang: 'en' }, tags: [`post:${slug}`] })
  if (!post) notFound()
  return <h1>{post.title}</h1>
}

export async function generateStaticParams() {
  const slugs = await separeFetch({ query: SLUGS_QUERY, params: { lang: 'en' } })
  return slugs.map((slug) => ({ slug }))
}
```

- One query per page, with a `_type` filter and a projection of exactly the fields the page renders. Query patterns: [groq](groq.md).
- `generateStaticParams` and `generateMetadata` reuse the same queries; Next deduplicates identical fetches in one render.
- Pass values as params (`$slug`), never by string interpolation.

## Request tags

Tag every read with the page it serves, so Analytics shows which page makes which requests (Sanity's `requestTagPrefix` and `?tag=`). `requestTag` labels the request; `tags` are Next cache tags.

```tsx
// Incorrect: no tag, every request of the site looks the same in Analytics; an id in a tag floods the tag list
const post = await separeFetch({ query: POST_QUERY, params: { slug, lang } })
const post = await separeFetch({ query: POST_QUERY, params: { slug, lang }, requestTag: `blog.post.${slug}` })

// Correct: one tag per kind of page (website.blog.post with requestTagPrefix: 'website')
const post = await separeFetch({ query: POST_QUERY, params: { slug, lang }, tags: [`post:${slug}`], requestTag: 'blog.post' })
const { route, doc } = await resolveRoute(params, { queries, requestTag: (r) => (r.kind === 'archive' ? `${r.type}.list` : r.type) })
```

- Letters, digits, `.`, `_` and `-`, at most 75 characters with the prefix; an invalid tag throws before the request.
- Shared parts get their own tag (`layout.header`, `layout.dictionary`, `sitemap`); writes too (`client.forms.submit('contact', data, { tag: 'contact.submit' })`).
- Details: [Next.js guide: Request tags](../../../docs/guides/frameworks/nextjs.md#request-tags).

## Cache tags and revalidation

Outside draft mode every `separeFetch` result is cached under the project's root tag `separe:<projectId>`, the query's own cache tags (`separe:<projectId>:type:post`, `…:doc:<id>`, `…:untyped`) and the `tags` you pass. A signed webhook revalidates them:

```ts
// app/api/revalidate/route.ts
import { createRevalidateHandler } from 'separe/next/revalidate'

export const POST = createRevalidateHandler({
  secret: process.env.SEPARE_WEBHOOK_SECRET!,
  projectId: process.env.SEPARE_PROJECT_ID, // pins the project in the built-in tags
  tags: (body) => (body._type === 'post' && body.slug ? [`post:${body.slug}`] : []),
})
```

- The webhook is created by a person in the Studio (**Settings › API › Webhooks › New webhook**): URL `https://<site>/api/revalidate`, events `published`, `unpublished`, `deleted`, projection `{_id, _type, "slug": slug.current}`, its secret in `SEPARE_WEBHOOK_SECRET`. **Send test** must return 200. Details and the HTTP route: [live-and-revalidation](live-and-revalidation.md).
- Your own Separe tags start with the project too (`` `separe:${projectId}:routes` ``); a leftover `separe:type:post` without the project never matches.
- Type tags are enough for small sites. Add per-document tags (`post:${slug}`) when revalidating a whole type gets expensive.
- On-demand revalidation applies to production builds (`next build && next start`); `next dev` renders every request anyway.
- Pages that depend on the clock (`publishedAt <= now()`, scheduled sections) also need a `revalidate` interval, on `defineLive` or per call.

## Draft mode

Draft previews and visual editing need the preview URL and secret in **Settings › Websites › Draft preview**; the Presentation tool shows once a preview URL is set.

```ts
// app/api/draft-mode/enable/route.ts
import { defineEnableDraftMode } from 'separe/next'
import { client } from '@/lib/separe'
export const { GET, POST } = defineEnableDraftMode({ client, secret: process.env.SEPARE_PREVIEW_SECRET })
```

```ts
// app/api/draft-mode/disable/route.ts
import { defineDisableDraftMode } from 'separe/next'
export const { GET, POST } = defineDisableDraftMode()
```

- Export `POST` as well as `GET`: the Studio POSTs a short-lived signed token, so the secret never appears in a URL.
- The preview URL (**Settings › Websites › Draft preview**, per site) is `https://<site>/api/draft-mode/enable?redirect={path}`; the person copies the preview secret into `SEPARE_PREVIEW_SECRET`. Never put `secret=` into the URL template.
- **Test preview URL** in the same settings must answer `ok` for every site; `invalid_secret` means the site's secret differs from the project's.
- Show editors a banner with a link to `/api/draft-mode/disable` when `(await draftMode()).isEnabled`.

## Visual editing

```tsx
// app/layout.tsx
import { draftMode } from 'next/headers'
import { VisualEditing } from 'separe/next/visual-editing'
import { SepareLive } from '@/lib/separe'

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const draft = (await draftMode()).isEnabled
  return (
    <html lang="en">
      <body>
        {children}
        <SepareLive />
        {draft && <VisualEditing studioUrl={process.env.SEPARE_URL} refresh={false} />}
      </body>
    </html>
  )
}
```

`<VisualEditing />` calls `router.refresh()` after an edit; pass `refresh={false}` when `<SepareLive />` already refreshes draft pages. `stegaClean()` every value used outside text (metadata, comparisons, URLs, `className`), and mark images with `createDataAttribute`. Details: [visual-editing](visual-editing.md).

## Live content

`<SepareLive />` (from `defineLive`) refreshes open pages on published changes, and on draft edits in draft mode: it waits 150 ms for a burst, calls the `revalidateSepareTags` server action with the event's tags, then `router.refresh()`.

- The browser connects to Separe directly: the site's origin must be a CORS origin (`npx separe cors add https://www.example.com` with an admin token, which waits for a person's approval in the project's Inbox, or **Settings › API › CORS origins** in the Studio).
- `browserToken` is a second viewer token with `content:read` only; without it, draft mode refreshes on published changes only.
- The server action is public. With `SEPARE_PREVIEW_SECRET` (or `SEPARE_LIVE_SECRET`) set on the site, it only expires tags of signed live events ([Verified revalidation](../../../docs/guides/live-content.md#verified-revalidation)).
- Keep the webhook: it revalidates pages nobody has open.

## Images and Portable Text

`loader` is a function, so the image wrapper is a client component:

```tsx
// components/SepareImage.tsx
'use client'
import Image, { type ImageProps } from 'next/image'
import { separeImageLoader } from 'separe/image'

export function SepareImage(props: Omit<ImageProps, 'loader'>) {
  return <Image {...props} loader={separeImageLoader} />
}
```

Pass `src={urlFor(image).width(1200).height(630).fit('crop').url()}`, `width`, `height`, `sizes`, and `placeholder="blur"` with the LQIP. No `images.remotePatterns` entry is needed with a custom loader. Hotspots, `srcset` and the media host: [images](images.md). Rich text renders with `@portabletext/react` and a `components` map for custom blocks: [portable-text](portable-text.md).

## Metadata and sitemap

```tsx
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const seo = await separeFetch({ query: SEO_QUERY, params: { slug }, tags: [`post:${slug}`] })
  if (!seo) return {}
  return stegaClean({ title: seo.title, description: seo.description })
}
```

```ts
// app/sitemap.ts
import { separeSitemap } from '@/lib/separe'
export default () => separeSitemap({ site: 'main' })
```

`separeSitemap` adds hreflang alternates, images and the SEO plugin's sitemap settings. It returns one file of the sitemap (the first without `id`). Over 10,000 URLs, add `export const generateSitemaps = () => separeSitemapPages({ sites: ['main'] })`, pass `id: await id` and the request `host` to `separeSitemap`, and serve the index with `separeSitemapXml({ site, host, base: '/sitemap' })` from a route such as `app/api/sitemap/route.ts` that `next.config.ts` rewrites `/sitemap.xml` to (a route at `app/sitemap.xml` clashes with the metadata route) ([Next.js: Sitemap](../../../docs/guides/frameworks/nextjs.md#sitemap)). JSON-LD, robots and the `llms.txt` and Markdown routes (`separe/next/seo`): [seo-geo](seo-geo.md).

Feeds (the `feeds` module, RSS, Atom and JSON Feed): rewrite `/feed.:ext(xml|atom|json)` and `/:path+/feed.:ext(xml|atom|json)` to one route handler (`/api/feed`), and answer with `separeFeed({ path: url.pathname + url.search, site, host })` from `routes()` (a rewritten request keeps its own URL); it finds the feed that lives at that website path and answers `404` for a path without one. In `generateMetadata`, spread `separeFeedAlternates({ path: route.path, site })` into `alternates` for the `<link rel="alternate">` autodiscovery tags (a page's `alternates` replaces the layout's, so add them on the page). Which types have a feed is a setting (Settings › Feeds) or `options.feed` in the schema ([Next.js: Feeds](../../../docs/guides/frameworks/nextjs.md#feeds)). Custom feeds (`/feeds/<name>.xml`, `.json`, `.csv`) go through the same handler: add rewrites for `/feeds/:name.:ext(xml|json|csv)` and `/:lang/feeds/:name.:ext(xml|json|csv)`; `client.feeds.custom(name, { site, lang })` reads one as JSON ([Custom feeds](../../../docs/guides/feeds.md#custom-feeds)).

## Languages, sites and URLs

- Put the language in the route (`app/[lang]/…`) and pass `$lang` to every query.
- To let the CMS own URLs: `createSepareProxy()` in `proxy.ts` (Next.js 16; `middleware.ts` before), one `app/[lang]/[[...path]]/page.tsx` that calls `resolveRoute()`, `buildAlternates()` for hreflang and `separeSitemap()`. The proxy reads a routing snapshot; refresh it after language, URL or redirect changes with `npx separe pull routes --out separe.routing.json`.
- UI strings: `const { t } = await getDictionary(lang)`, then `t('key', params, 'Default text')`.
- Several sites from one project: map the host to a site id in the proxy and filter with `$site in _sites`. The proxy reads the `Host` header; pass `trustForwardedHost: true` only behind a reverse proxy you run that sets `X-Forwarded-Host` ([the host behind a proxy](../../../docs/guides/urls-and-routing.md#the-host-behind-a-proxy)).

Details: [localization](localization.md), [URLs and routing: Next.js](../../../docs/guides/urls-and-routing.md#9-nextjs).

## Author pages and profiles

With the `profiles` module on, a `user` field dereferences to the person's public profile. Link the author document to its person and read both in one query:

```ts
export const AUTHOR = defineQuery(`*[_type == "author" && slug.current == $slug][0]{
  name, role, avatar,
  "profile": profile->{ name, title, bio, avatar, links, "expertise": fields.expertise },
  "posts": *[_type == "post" && references(^._id)] | order(publishedAt desc){ title, "slug": slug.current }
}`)
```

- `profile` is `null` for a guest author, a profile that is not public, or a server without the module. Always fall back to the author document.
- Only public fields come back, and never an email. Do not look for another way to read the rest for a website.
- `profile.avatar.url` is a ready URL (a 512 px WebP). It is not an image asset: do not pass it to the image URL builder.
- Custom fields are under `fields`; a localized one needs `separe::locale(profile->fields.tagline, $lang)`.
- Without author documents: `getProfile(slug)`, `getProfiles()` and `getProfileContent(slug, { type: 'post' })` from `defineLive()`. They revalidate after 60 seconds, and at once with `<SepareLive />`.

Guide: [User profiles and author pages](../../../docs/guides/profiles.md#author-pages).

## Firewall

`withSepareFirewall` from `separe/next` runs the project's website rules in `proxy.ts` (Edge or Node), and can wrap the routing proxy:

```ts
// proxy.ts
import { withSepareFirewall, createSepareProxy } from 'separe/next'
import routing from './separe.routing.json'

export const proxy = withSepareFirewall(createSepareProxy({ config: routing }), {
  apiUrl: process.env.SEPARE_URL!,
  projectId: process.env.SEPARE_PROJECT_ID!,
  token: process.env.SEPARE_READ_TOKEN!, // proxy.ts runs on the server only
})
```

For edge or static deployments, bundle a snapshot at build time: `npx separe pull firewall --out separe.firewall.json` and pass it as `fallbackSnapshot`. Changing the rules is a server task. See [Firewall: on your website](../../../docs/self-hosting/firewall.md#on-your-website-nextjs).

## Types

Mark every query with `defineQuery()` and generate types from the schema deployed on the server (deploy first):

```bash
npx separe typegen --queries 'app/**/*.tsx' --queries 'lib/**/*.ts' --out lib/separe.types.ts
```

`separeFetch({ query })` and `client.fetch(query)` then return the generated result type; never hand-write result types for marked queries. Re-run after every schema or query change: [typegen](typegen.md).

## Common mistakes

Token in the browser:

```ts
// Incorrect: NEXT_PUBLIC_ variables are bundled into client code
const client = createClient({ ...config, token: process.env.NEXT_PUBLIC_SEPARE_TOKEN })

// Correct: the token stays in lib/separe.ts (server only) and reaches only defineLive
export const { separeFetch } = defineLive({ client, serverToken: process.env.SEPARE_READ_TOKEN })
```

Draft-mode route without `POST`:

```ts
// Incorrect: the Studio's signed token arrives as a POST and gets a 405
export const { GET } = defineEnableDraftMode({ client, secret })

// Correct
export const { GET, POST } = defineEnableDraftMode({ client, secret })
```

Stega in metadata:

```tsx
// Incorrect: invisible markers end up in <title> and in comparisons
return { title: post.title }
if (post.layout === 'wide') { /* never true in draft mode */ }

// Correct
return stegaClean({ title: post.title })
if (stegaClean(post.layout) === 'wide') { /* ... */ }
```

Tags without the project:

```ts
// Incorrect: never revalidated, the webhook sends separe:<projectId>:… tags
tags: ['separe:type:post']

// Correct: the type tag is automatic; add only what the query cannot know
tags: [`post:${slug}`, `separe:${process.env.SEPARE_PROJECT_ID}:type:author`]
```

## Checklist

- [ ] `SEPARE_URL` is the public HTTPS URL of the CMS; no Separe variable has a `NEXT_PUBLIC_` prefix.
- [ ] `SEPARE_READ_TOKEN` (and `SEPARE_BROWSER_TOKEN`) have the viewer role only.
- [ ] The revalidation webhook's test delivery returns 200; time-dependent pages have a `revalidate` interval.
- [ ] The preview check answers `ok` for every site; draft routes export `GET` and `POST`.
- [ ] `stegaClean()` on metadata and logic; images have `alt`, `sizes` and the loader.
- [ ] With `<SepareLive />`: the origin is a CORS origin and `SEPARE_PREVIEW_SECRET` (or `SEPARE_LIVE_SECRET`) is set.
- [ ] `separe` matches the server's minor version (`npx separe doctor`), and types are regenerated after schema changes.
- [ ] The client has a `requestTagPrefix` and each page passes a `requestTag` (no ids or slugs in tags).
- [ ] The long checklist: [Checklist for production](../../../docs/guides/frameworks/nextjs.md#checklist-for-production).
