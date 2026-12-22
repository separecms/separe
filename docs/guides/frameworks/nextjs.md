---
updated: 2026-12-22
---

# Next.js

Take a Next.js App Router site to production on Separe: cache tags and revalidation, draft mode, visual editing, live content, images and Portable Text. Separe's ready-made helpers for Next.js are named and shaped like `next-sanity`'s. The concepts behind each step are explained once in [Connect any frontend](../frontend-integration.md).

Start from the [Quick start](../../getting-started/quick-start.md). It runs Separe, defines a `post` type in `separe.config.ts`, deploys it and queries it from `app/page.tsx` with `createClient` and `defineQuery`. Adding Separe to a site that already runs on this stack? Read [Add Separe to an existing website](../../getting-started/existing-website.md) too. It covers the schema in the site's repository, URLs and redirects, the content import and going live.

The complete site is [`examples/next-site`](../../../examples/next-site), the website of the [demo project](../../getting-started/demo.md). It uses every step of this guide on real content, plus forms, two languages and two sites. Run it next to `npm run demo` ([its README](../../../examples/next-site/README.md)) and open `/demo` for a list of each feature, where it appears and its Studio screen.

**On this page**

- [Setup](#setup)
- [The data module](#the-data-module)
- [Fetching in server components](#fetching-in-server-components)
- [Request tags](#request-tags)
- [Cache tags and revalidation](#cache-tags-and-revalidation)
- [Draft mode](#draft-mode)
- [Visual editing](#visual-editing)
- [Live content](#live-content)
- [Images](#images)
- [Portable Text](#portable-text)
- [Metadata and SEO](#metadata-and-seo)
- [Feeds](#feeds)
- [Languages and sites](#languages-and-sites)
- [TypeScript types](#typescript-types)
- [Client-side fetching](#client-side-fetching)
- [Static exports](#static-exports)
- [Checklist for production](#checklist-for-production)

## Setup

```bash
npm install separe @portabletext/react
```

Set the variables. None has the `NEXT_PUBLIC_` prefix, so nothing reaches the browser.

```bash
# .env.local (server-only: no NEXT_PUBLIC_ prefix, so nothing reaches the browser)
SEPARE_URL=https://cms.example.com
SEPARE_PROJECT_ID=7cr5wa0e
SEPARE_DATASET=production
SEPARE_READ_TOKEN=tsk_...          # content:read, for draft mode
SEPARE_BROWSER_TOKEN=tsk_...       # optional, content:read only, for live draft updates
SEPARE_WEBHOOK_SECRET=...          # the webhook's secret
SEPARE_PREVIEW_SECRET=...          # the project's preview secret (Settings › Websites › Draft preview)
```

Where each value comes from, and the steps in Separe: [Set up the project for a site](../frontend-integration.md#set-up-the-project-for-a-site).

## The data module

Keep all Separe wiring in one module ([why](../frontend-integration.md#the-data-module)):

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
  stega: { enabled: true, studioUrl: process.env.SEPARE_URL }, // visual editing; applied in draft mode only
  mediaUrl: process.env.SEPARE_MEDIA_URL,                      // optional: the media CDN host
  requestTagPrefix: 'website',                                 // request tags in Analytics: website.<page>
})

export const {
  separeFetch, SepareLive, getDictionary, resolveRoute, separeStaticParams,
  separeSitemap, separeSitemapPages, separeSitemapXml, separeFeed, separeFeedAlternates,
} = defineLive({
  client,
  // Server only: drafts in draft mode, published queries otherwise
  serverToken: process.env.SEPARE_READ_TOKEN,
  // Optional, content:read only: sent to the browser in draft mode only
  browserToken: process.env.SEPARE_BROWSER_TOKEN,
})
export const urlFor = createImageUrlBuilder(client).image
```

- **`createClient`**: the HTTP client for queries, mutations and uploads.
- **`defineLive`**: returns `separeFetch`, which wraps `client.fetch` for Next ([options](../../reference/sdk/frameworks.md#definelive)).
  - Outside draft mode it adds cache tags and reads the public view of the published perspective with `serverToken` (`visibility: 'public'`). Builds and rendering then do not spend the [anonymous query budget](../../reference/http-api/querying.md#querying) of the server's address, and nothing private the token may read reaches a page.
  - Inside draft mode it reads drafts with `serverToken`.
  - It also returns `getDictionary`, the route helpers (`resolveRoute`, `separeStaticParams`, the sitemap and feed helpers) and `<SepareLive/>`.
- **`createImageUrlBuilder`**: image URLs with crop and hotspot, on `mediaUrl` when it is set.

### Server-only entry points

Three entry points hold helpers that read tokens and secrets: `separe/next`, `separe/next/live` and `separe/next/revalidate`. They are server-only.

- Import them in Server Components, Route Handlers, Server Actions, `proxy.ts` and `instrumentation.ts`, or in a module only those import (such as `lib/separe.ts`).
- Never import them in a `'use client'` module or in code a client component imports.

The package exports the real modules under the `react-server` condition, which Next.js uses for server code. Any other import gets a stand-in module, so the real code never reaches a browser bundle.

- The stand-in loads without an error. Each helper in it throws when it is called or rendered.
- In development, a browser that loads it logs one console error: `[separe] separe/next/live was imported in the browser.`
- Calling a helper fails with `SepareServerOnlyError` (`code: 'server_only'`):

  ```text
  defineLive from separe/next/live is server-only: it can read tokens and secrets,
  so it must not run in the browser. …
  ```

To fix it, move the import to a server file and pass plain data to the client component as props. It needs no `server-only` package. TypeScript sees the real types everywhere.

The import itself never throws, because webpack reads parts of some server files without the `react-server` condition. It reads the `size`, `alt` and `contentType` of `opengraph-image.tsx`, `twitter-image.tsx` and `icon.tsx` that way (the default `next build` of Next 15, `next build --webpack` in 16). Such a file may import these entry points; the image itself renders with the real module.

Outside Next.js, plain Node gets the stand-ins too. A script or test that uses these entry points runs Node with the condition:

```bash
node --conditions=react-server scripts/check-routes.mjs
```

The client components are importable anywhere: `separe/next/visual-editing`, `separe/embed/react` and `separe/react`.

## Fetching in server components

```tsx
// app/blog/[slug]/page.tsx
import { notFound } from 'next/navigation'
import { defineQuery } from 'separe'
import { separeFetch } from '@/lib/separe'

const POST_QUERY = defineQuery(`*[_type == "post" && _lang == $lang && slug.current == $slug][0]{
  _id, title, publishedAt,
  "lqip": mainImage.asset->metadata.lqip,
  "authors": author[role == "author"].person->name,
  "mainImage": mainImage{..., "alt": separe::imageAlt(@, $lang)},
  "body": body[]{..., _type == "inlineImage" => { "alt": separe::imageAlt(@, $lang) }}
}`)
const SLUGS_QUERY = defineQuery(
  `*[_type == "post" && _lang == $lang && defined(slug.current)].slug.current`,
)

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const post = await separeFetch({
    query: POST_QUERY,
    params: { slug, lang: 'en' },
    tags: [`post:${slug}`],
  })
  if (!post) notFound()
  return <h1>{post.title}</h1>
}

export async function generateStaticParams() {
  const slugs = await separeFetch({ query: SLUGS_QUERY, params: { lang: 'en' } })
  return slugs.map((slug) => ({ slug }))
}
```

`separeFetch` returns the query `result`, typed once [typegen](#typescript-types) has seen the query. Its options:

```ts
separeFetch({ query, params?, tags?, perspective?, revalidate?, requestTag? })
```

### Cache Components

`create-next-app` turns on [Cache Components](https://nextjs.org/docs/app/getting-started/caching) (`cacheComponents: true` in `next.config.ts`). Then `next build` prerenders every route, and a page that reads `params`, cookies or uncached data outside `<Suspense>` fails:

```text
Error: Route "/blog/[slug]": Next.js encountered uncached or runtime data during prerendering.
```

Pick one fix per route:

- **`generateStaticParams`**, as in the page above. It must return at least one param; the other slugs render on their first visit.
- **`<Suspense>`** around the component that fetches, for a page that is never prerendered.
- **`"use cache"`** at the top of a function that calls `separeFetch` or `client.fetch`, for data that can be shared between requests. Draft mode reads cookies, so keep it outside the cached function.

A static page such as the [quick start's](../../getting-started/quick-start.md#7-query-from-nextjs) list builds as it is.

## Request tags

Request tags tell [Analytics](../../self-hosting/analytics.md) which page of your site made each request. Give each page its own tag, from general to specific:

```tsx
// app/blog/[slug]/page.tsx: ?tag=website.blog.post
const post = await separeFetch({
  query: POST_QUERY,
  params: { slug, lang },
  tags: [`post:${slug}`],
  requestTag: 'blog.post',
})

// app/blog/page.tsx: ?tag=website.blog.list
const posts = await separeFetch({ query: POSTS_QUERY, params: { lang }, requestTag: 'blog.list' })

// app/layout.tsx: shared parts get their own tag
const settings = await separeFetch({ query: SETTINGS_QUERY, requestTag: 'layout.header' })
const { t } = await getDictionary(lang, { requestTag: 'layout.dictionary' })
```

Request tags work like Sanity's. The tag is the client's `requestTagPrefix` plus the per-call tag, sent as `?tag=`, for example `website.blog.post`. They are not cache tags. `tags` revalidate Next's data cache, while `requestTag` only labels the request.

With the route helpers, one catch-all page tags each kind of page from the resolved route. A string tags the resolver call and the document query. A function tags the document query:

```tsx
// app/[lang]/[[...path]]/page.tsx: website.home, website.blog.list, website.blog.post, website.page, …
const pageTag = (route: ResolvedRoute) => {
  if (route.kind === 'root') return 'home'
  const area = route.type === 'post' ? 'blog' : route.type
  if (route.kind === 'archive') return `${area}.list`
  return route.type === 'post' ? 'blog.post' : route.type ?? 'page'
}

const { route, doc } = await resolveRoute(params, { queries: ROUTE_QUERIES, requestTag: pageTag })
```

Separate build-time and sitemap traffic from page views, and tag the writes of server actions the same way:

```ts
separeStaticParams({ requestTag: 'build.static-params' })
separeSitemap({ requestTag: 'sitemap' })
client.forms.submit('contact', data, { tag: 'contact.submit' })
```

- **Rules:** letters, digits, `.`, `_` and `-`, at most 75 characters with the prefix. An invalid tag throws before the request is sent.
- **Never put ids, slugs or user input in a tag.** Analytics keeps the 200 most used tags per project and hour, so `blog.post` beats `blog.post.my-first-post`. To see one post's requests, filter by the document type or open the request log.
- **In Analytics**, filter `tag=website.blog*` (a trailing `*` matches a prefix), or open **Sources › Tags**. The Next helpers name themselves `separe-next/<version>` in `X-Separe-Client`. **Sources › Clients** then separates your site's server from browsers and scripts.

The [Next.js example](../../../examples/next-site) uses this pattern. Reference: [Request tags](../../reference/sdk/client.md#request-tags).

## Cache tags and revalidation

1. Add a route handler. It verifies the webhook's signature and revalidates tags:

   ```ts
   // app/api/revalidate/route.ts
   import { createRevalidateHandler } from 'separe/next/revalidate'

   export const POST = createRevalidateHandler({
     secret: process.env.SEPARE_WEBHOOK_SECRET!,
     tags: (body) => (body._type === 'post' && body.slug ? [`post:${body.slug}`] : []),
   })
   ```

2. [Create the webhook](../frontend-integration.md#caching-and-revalidation) with the URL below, the same secret as `SEPARE_WEBHOOK_SECRET`, and a projection with whatever your `tags` callback needs.

   ```text
   https://www.example.com/api/revalidate      # production
   http://localhost:3000/api/revalidate        # development
   ```

Outside draft mode, every `separeFetch` is stored in Next's data cache until one of its tags is revalidated. Its tags are the project's root tag `separe:<projectId>`, the query's [cache tags](../frontend-integration.md#caching-and-revalidation) and your own `tags`. For time-based revalidation as well, pass `revalidate: 60` to `defineLive` or to one call.

For every delivery the handler revalidates these tags, plus the tags you return:

```text
separe:<projectId>:untyped
separe:<projectId>:type:<_type>
separe:<projectId>:doc:<_id>
```

Pass `projectId: process.env.SEPARE_PROJECT_ID` to pin the project instead of reading the delivery's header.

> [!TIP]
> **Choosing tags.** `separe:<projectId>:type:post` revalidates every page that lists or shows posts, which is simple and correct for small sites. Add per-page tags (`post:${slug}`) when type-wide revalidation becomes too expensive.

On-demand revalidation applies to production builds. `next dev` renders every request anyway. To test it, build and start the site:

```bash
npm run build
npm start
```

**Settings › API › Webhooks › Deliveries** shows each signed request and its response.

Pages that depend on time, such as scheduled sections or `publishedAt <= now()`, need a `revalidate` interval ([scheduled sections](../page-builder.md#scheduled-sections-and-caching-isr)).

## Draft mode

1. Add the enable route:

   ```ts
   // app/api/draft-mode/enable/route.ts
   import { defineEnableDraftMode } from 'separe/next'
   import { client } from '@/lib/separe'

   export const { GET, POST } = defineEnableDraftMode({
     client,
     secret: process.env.SEPARE_PREVIEW_SECRET,
   })
   ```

2. Add the disable route:

   ```ts
   // app/api/draft-mode/disable/route.ts
   import { defineDisableDraftMode } from 'separe/next'

   export const { GET, POST } = defineDisableDraftMode()
   ```

3. Set **Settings › Websites › Draft preview** to this URL, with the same secret:

   ```text
   https://www.example.com/api/draft-mode/enable?redirect={path}
   ```

   `{path}` is the document's URL from its type's [URL pattern](../urls-and-routing.md#3-permalinks). Give posts the pattern `/blog/{slug}` in **Settings › Languages & URLs**; without one, a post opens at `/<slug>`. The dashboard's **Connect your website** dialog saves this URL with a new secret.

Export `POST` as well as `GET`, because the Studio POSTs a short-lived token. `defineEnableDraftMode` accepts only tokens for the client's project and dataset. It stores the Studio's perspective and redirects ([how draft mode works](../frontend-integration.md#draft-mode-and-previews)). Next's draft-mode cookie then lasts for the browser session.

While draft mode is on, `separeFetch` uses that perspective, the `serverToken` and `cache: 'no-store'`. The token never reaches the browser.

Show editors that they are in draft mode:

```tsx
import { draftMode } from 'next/headers'

export async function DraftBanner() {
  if (!(await draftMode()).isEnabled) return null
  return <div className="draft-banner">Preview mode · <a href="/api/draft-mode/disable">Exit</a></div>
}
```

## Visual editing

Render the overlay in the root layout, in draft mode only. With `stega` on in the client ([the data module](#the-data-module)), draft-mode pages carry invisible field markers for it.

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

After an edit, the Studio asks `<VisualEditing/>` to refresh, which calls `router.refresh()`. Pass `refresh={false}` when `<SepareLive/>` already refreshes draft pages. The other props are `overlays` (default `true`) and `zIndex`.

Wrap strings that are not rendered as text in `stegaClean()`, and mark images with `createDataAttribute`. See [Visual editing](../frontend-integration.md#visual-editing).

## Live content

`<SepareLive/>` refreshes the page by itself when content changes. It comes from `defineLive` and is in the layout above. Visitors get published changes, and editors in draft mode get draft edits.

On a change it:

1. Waits 150 ms for more changes. A publish of several documents is one round.
2. Calls the `revalidateSepareTags` server action with the event's tags and the signed events they came from. The action expires those tags with `updateTag`.
3. Calls `router.refresh()`. The server components re-render with fresh data.

Static pages (`generateStaticParams`, ISR) are revalidated the same way. Keep the webhook for pages nobody has open and for CDNs.

- **CORS.** The browser connects to Separe directly. Add the site's origin under **Settings › API › CORS origins**.
- **Draft mode.** `<SepareLive/>` listens to the `drafts` perspective with `browserToken`, so every draft edit refreshes the preview. The token reaches the browser of whoever has draft mode on, so give it `content:read` and nothing else. `npm run demo` prints one as "Browser token". Without `browserToken`, draft mode refreshes on published changes only.
- **Verified revalidation.** The server action is a public endpoint. Set the project's preview secret on the site as `SEPARE_PREVIEW_SECRET` (draft mode needs it anyway) or as `SEPARE_LIVE_SECRET`. The action then expires only tags of signed live events, each once, so strangers cannot empty your cache ([Verified revalidation](../live-content.md#verified-revalidation)).
  - Without either variable, it accepts any `separe:<projectId>…` tag, at most 64 per call and 20 calls per second per process, and logs a warning once.
  - `SEPARE_LIVE_SECRET=off` turns the check off on purpose.
  - A custom `tagPrefix` needs `SEPARE_LIVE_TAG_PREFIX` on the site.
- **Options.** `<SepareLive refresh={false} />` only revalidates. `debounceMs` changes the wait. For `onChange` and `onError` (functions), render `SepareLiveClient` from your own `'use client'` component with `revalidate={revalidateSepareTags}` ([SDK reference](../../reference/sdk/frameworks.md#definelive)).

## Images

`loader` is a function, so the image component is a client component:

```tsx
// components/SepareImage.tsx
'use client'
import Image, { type ImageProps } from 'next/image'
import { separeImageLoader } from 'separe/image'

export function SepareImage(props: Omit<ImageProps, 'loader'>) {
  return <Image {...props} loader={separeImageLoader} />
}
```

Use it with `urlFor`:

```tsx
<SepareImage
  src={urlFor(post.mainImage).width(1200).height(630).fit('crop').url()}
  alt={post.mainImage.alt ?? ''}
  width={1200} height={630}
  placeholder={post.lqip ? 'blur' : 'empty'} blurDataURL={post.lqip}
  sizes="(max-width: 768px) 100vw, 768px"
/>
```

`separe::imageAlt()` in the query makes `alt` the field's own text. Without it, `alt` is the image's alt text from the media library in that language ([Alt text](../images-and-media/images.md#alt-text)).

With a custom loader, `images.remotePatterns` is not needed for Separe URLs. See [Images](../frontend-integration.md#images) and [Media library](../images-and-media/delivery.md#nextjs-images).

## Portable Text

`@portabletext/react` renders Separe rich text. Map custom members in `components.types`:

```tsx
// components/Body.tsx
import { PortableText, type PortableTextComponents } from '@portabletext/react'
import { urlFor } from '@/lib/separe'
import { SepareImage } from './SepareImage'

const components: PortableTextComponents = {
  types: {
    inlineImage: ({ value }) => value?.asset ? (
      <figure>
        <SepareImage
          src={urlFor(value).width(1200).url()}
          alt={value.alt ?? ''}
          width={1200} height={750}
          style={{ width: '100%', height: 'auto' }}
        />
        {value.caption && <figcaption>{value.caption}</figcaption>}
      </figure>
    ) : null,
    callout: ({ value }) => <aside className={`callout callout-${value.tone}`}>{value.text}</aside>,
  },
  marks: {
    link: ({ value, children }) => <a href={value?.href} rel="noopener">{children}</a>,
  },
}

export function Body({ value }: { value: unknown }) {
  return Array.isArray(value) ? <PortableText value={value as any} components={components} /> : null
}
```

For plain text, use `toPlainText` or `pt::text(body)`. See [Portable Text](../frontend-integration.md#portable-text).

## Metadata and SEO

```tsx
import type { Metadata } from 'next'
import { defineQuery, stegaClean } from 'separe'

const SEO_QUERY = defineQuery(`*[_type == "post" && slug.current == $slug][0]{
  "title": coalesce(separe::locale(seo.metaTitle, _lang), title),
  "description": coalesce(separe::locale(seo.metaDescription, _lang), excerpt),
  "image": coalesce(seo.ogImage, mainImage)
}`)

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const seo = await separeFetch({ query: SEO_QUERY, params: { slug }, tags: [`post:${slug}`] })
  if (!seo) return {}
  return stegaClean({
    title: seo.title,
    description: seo.description,
    openGraph: seo.image?.asset
      ? { images: [urlFor(seo.image).width(1200).height(630).fit('crop').url()] }
      : undefined,
  })
}
```

Next deduplicates identical fetches in one render, so sharing a query between `generateMetadata` and the page costs one request.

The SEO plugin's helper adds `generateMetadata`, JSON-LD and `app/robots.ts`. See [SEO: Metadata and Next.js](../seo/nextjs.md#metadata-and-nextjs).

### Sitemap

A sitemap with hreflang alternates, images and the [SEO › Sitemap settings](../seo/sitemaps.md#sitemap) applied. A small site needs one file:

```ts
// app/sitemap.ts
import { separeSitemap } from '@/lib/separe'

export default () => separeSitemap({ site: 'main' })
```

`separeSitemap()` returns one file of the sitemap: the first, unless you pass `id` or `page`. A site with more than 10,000 URLs (the SEO plugin's page size) has several files. Serve them with `generateSitemaps` and an index:

```ts
// app/sitemap.ts: /sitemap/1.xml, /sitemap/2.xml, …
import { headers } from 'next/headers'
import { separeSitemap, separeSitemapPages } from '@/lib/separe'

export const generateSitemaps = () => separeSitemapPages({ sites: ['main'] })

export default async function sitemap({ id }: { id: Promise<string> }) {
  const host = (await headers()).get('host') ?? undefined
  return separeSitemap({ site: 'main', host, id: await id })
}
```

Once `app/sitemap.ts` has `generateSitemaps`, Next serves no `/sitemap.xml`. A route at `app/sitemap.xml` would clash with the metadata route, so serve the index from another route and rewrite `/sitemap.xml` to it:

```ts
// next.config.ts
const config: NextConfig = {
  rewrites: async () => ({
    beforeFiles: [{ source: '/sitemap.xml', destination: '/api/sitemap' }],
    afterFiles: [],
    fallback: [],
  }),
}
```

```ts
// app/api/sitemap/route.ts: the whole sitemap, or the index of /sitemap/<id>.xml on this host
import { separeSitemapXml } from '@/lib/separe'

export async function GET(request: Request) {
  const xml = await separeSitemapXml({
    site: 'main',
    host: request.headers.get('host') ?? undefined,
    base: '/sitemap',
  })
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } })
}
```

- `separeSitemapPages()` reads the public file list, so it needs no token. It runs without a request, also at build time, so it takes the sites and returns as many ids as the largest one needs.
- An id past a site's last file returns an empty file. That site's index never lists it.
- `host` keeps a language domain's sitemap to its own URLs (`routing.domains`).
- `base: '/sitemap'` makes the index point at `/sitemap/<id>.xml` on the website.

The [example](../../../examples/next-site/app/sitemap.ts) does this for both demo sites. To let Separe serve the sitemap instead, see [Where the sitemap is served](../seo/sitemaps.md#where-the-sitemap-is-served).

## Feeds

RSS, Atom and JSON feeds from the [Feeds](../feeds.md) module, on the website's own URLs (`/feed.xml`, `/blog/feed.atom`, `/topics/design/feed.json`, …), and the [custom feeds](../feeds.md#custom-feeds) (`/feeds/products.csv`). One route handler serves them all.

1. Rewrite every feed path to one route handler:

   ```ts
   // next.config.ts
   const config: NextConfig = {
     rewrites: async () => ({
       beforeFiles: [
         { source: '/feed.:ext(xml|atom|json)', destination: '/api/feed' },
         { source: '/:path+/feed.:ext(xml|atom|json)', destination: '/api/feed' },
         // Custom feeds, with and without a language prefix:
         { source: '/feeds/:name.:ext(xml|json|csv)', destination: '/api/feed' },
         { source: '/:lang/feeds/:name.:ext(xml|json|csv)', destination: '/api/feed' },
       ],
       afterFiles: [], fallback: [],
     }),
   }
   ```

2. Answer with `separeFeed()`:

   ```ts
   // app/api/feed/route.ts
   import { separeFeed } from '@/lib/separe'

   export async function GET(request: Request) {
     const url = new URL(request.url) // a rewritten request keeps its own URL: /blog/feed.xml
     return separeFeed({
       path: url.pathname + url.search,
       site: 'main',
       host: request.headers.get('host') ?? undefined,
     })
   }
   ```

3. Advertise the feeds in each page's head with `separeFeedAlternates()` in `generateMetadata`:

   ```ts
   const feeds = await separeFeedAlternates({ path: route.path, site: 'main' })
   return { ...meta, alternates: { ...meta.alternates, ...feeds } }
   ```

- `separeFeed()` asks Separe for the feed at that website path. The format comes from the extension, and a path without a feed answers `404`. The answer is cached with the `separe:<projectId>:feeds` tag.
- `separeFeedAlternates()` returns `{ types: { 'application/rss+xml': [{ url, title }], … } }`: the site's feed, the type's feed on its items and archive, and a term's or author's feed on their page. It returns `{}` while the module is off.
- A rewritten request keeps its own URL in the handler, so `request.url` is the feed's website path.
- Next merges `alternates` of a page over the layout's as a whole, so a page that sets `alternates` adds the feeds itself.

The [example](../../../examples/next-site/app/api/feed/route.ts) serves both demo sites this way (`lib/feeds.ts` for the metadata).

## Languages and sites

- **Languages.** Put the language in the route (`app/[lang]/...`) and pass it to every query as `$lang` ([Languages, URLs and sites](../frontend-integration.md#languages-urls-and-sites)).
- **Several sites from one project.** Map the request host to a site id in `proxy.ts` (`middleware.ts` before Next.js 16), and filter with `$site in _sites`.
- **URLs owned by the CMS.** One `app/[lang]/[[...path]]` route plus `createSepareProxy()`, `resolveRoute()`, `buildAlternates()` and `separeSitemap()` handle language prefixes or domains, translated slugs, redirects of old URLs and hreflang.

The [example](../../../examples/next-site) does all of it under `app/[site]/[lang]`. Details: [URLs and routing](../urls-and-routing.md#9-nextjs), [Localization](../localization.md#nextjs-lang-routing) and [Multisite](../multisite.md#6-nextjs-host--site).

## TypeScript types

Generate the schema interfaces and the result type of every `defineQuery()` query from your `separe.config.ts`:

```bash
npx separe typegen --queries 'app/**/*.tsx' --queries 'lib/**/*.ts' --out lib/separe.types.ts
```

`separeFetch({ query })` and `client.fetch(query)` then return the generated type. Run it again after schema and query changes. See [TypeScript types](../typescript.md).

## Client-side fetching

Prefer server components. Sometimes the browser must query Separe directly, for live search or a widget. Then query only published content of a public dataset, without a token, from a [CORS origin](../frontend-integration.md#tokens-and-cors):

```ts
'use client'
import { createClient } from 'separe'

const client = createClient({
  apiHost: 'https://cms.example.com',
  projectId: '7cr5wa0e',
  dataset: 'production',
  useCdn: true,
})
const results = await client.fetch(
  '*[_type == "post" && _lang == "en" && title match $q][0...5]{ title, "slug": slug.current }',
  { q: `${term}*` },
)
```

## Static exports

With `output: 'export'`, Next.js renders every page at build time. A route that fetches with `cache: 'no-store'` fails the build:

```text
Route /blog couldn't be rendered statically because it used revalidate: 0 fetch https://cms.example.com/p/…
```

`separeFetch` caches outside draft mode, unless you pass `revalidate: 0`. A plain `client.fetch` with a token does not: the client sends a read with a token as `cache: 'no-store'` unless you pass `cache` or `next`. Without a token, the same holds unless the client has `useCdn: true` and reads the published perspective.

Pass the cache mode as the third argument, the request options:

```ts
const posts = await client.fetch(POSTS_QUERY, { lang }, { cache: 'force-cache' })
```

`{ next: { tags: ['post'] } }` works too. The build then reads each query once, and the exported pages hold the content of that build.

The SEO and GEO helpers revalidate their reads every 300 seconds, so `next build` lists the routes that use them with a `5m` interval that a static export never runs. Give them the cache mode once:

```ts
// lib/seo.ts
export const seo = createSeo(client, { site: 'main', cache: 'force-cache' })

// lib/geo.ts
export const geo = createGeo({ client, cache: 'force-cache' })
```

A single call can still pass its own `cache` or `next`, for example `seo.meta({ path, cache: 'no-store' })`.

**Clear the fetch cache before each build.** Next.js keeps cached fetches in `.next/cache/fetch-cache` between builds. A static export that reuses it shows the content of an earlier build, not what is published now.

```json
{
  "scripts": {
    "build": "node -e \"require('fs').rmSync('.next/cache/fetch-cache',{recursive:true,force:true})\" && next build"
  }
}
```

A build renders pages in several workers, each with its own connections to the CMS. The client sends a read again when it failed on the way ([`maxRetries`](../../reference/sdk.md), default 3), so one dropped connection does not fail the build.

## Checklist for production

- [ ] `SEPARE_URL` points at the public HTTPS URL of the CMS.
- [ ] `SEPARE_READ_TOKEN` is a token with only `content:read`, set as a server-side variable.
- [ ] A webhook to `/api/revalidate` with the same secret as `SEPARE_WEBHOOK_SECRET`; a test delivery returns `200`.
- [ ] The project's preview URL and secret match the site's draft-mode route.
- [ ] Pages that depend on time (scheduled sections, publish dates) have a `revalidate` interval.
- [ ] `separe` in the site matches the server's minor version (`npx separe doctor` checks it).
- [ ] With `<SepareLive/>`, the site's origin is a CORS origin of the project.
- [ ] With `<SepareLive/>`, `SEPARE_BROWSER_TOKEN` (if set) has only `content:read`.
- [ ] With `<SepareLive/>`, the site knows the preview secret as `SEPARE_PREVIEW_SECRET` (or `SEPARE_LIVE_SECRET`), so the public revalidation action only accepts signed events.
