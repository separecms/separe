---
updated: 2026-12-08
---

# Astro

Build a server-rendered Astro site on Separe. It reads posts, caches published queries until a webhook clears them, previews drafts and supports visual editing. The concepts behind each step are explained once in [Connect any frontend](../frontend-integration.md).

To add Separe to a site that already runs on Astro, read [Add Separe to an existing website](../../getting-started/existing-website.md) too. It covers the schema in the site's repository, URLs and redirects, the content import and going live.

Every file of the site is on this page (Astro 7, `@astrojs/node`). It queries the demo project that `npm run demo` creates. The tested reference site is the Next.js example, [`examples/next-site`](../../../examples/next-site), which uses the same demo project.

**On this page**

- [Setup](#setup)
- [The data module](#the-data-module)
- [Fetching](#fetching)
- [Revalidation on publish](#revalidation-on-publish)
- [Draft preview](#draft-preview)
- [Try it](#try-it)
- [Live content](#live-content)
- [Visual editing](#visual-editing)
- [Images](#images)
- [Portable Text](#portable-text)
- [Types](#types)
- [Static builds](#static-builds)
- [Deployment notes](#deployment-notes)

## Setup

```bash
npm create astro@latest my-site -- --template minimal --install --no-git --yes
cd my-site
npx astro add node --yes           # server rendering on Node (or another adapter)
npm install separe
```

Declare the environment with `astro:env`, so secrets are read at runtime and only on the server.

Turn Astro's origin check off and do it in middleware instead. The Studio POSTs its draft-mode token from the CMS origin, which Astro's check would refuse ([CSRF checks](../frontend-integration.md#draft-mode-and-previews)).

```js
// astro.config.mjs
import { defineConfig, envField } from 'astro/config'
import node from '@astrojs/node'

const secret = { context: 'server', access: 'secret' }

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  security: { checkOrigin: false }, // checked in src/middleware.ts, except for the draft-mode routes
  env: {
    schema: {
      SEPARE_URL: envField.string({ ...secret, default: 'http://localhost:4400' }),
      SEPARE_PROJECT_ID: envField.string({ ...secret }),
      SEPARE_DATASET: envField.string({ ...secret, default: 'production' }),
      SEPARE_STUDIO_URL: envField.string({ ...secret, optional: true }),
      SEPARE_READ_TOKEN: envField.string({ ...secret, optional: true }),
      SEPARE_PREVIEW_SECRET: envField.string({ ...secret, optional: true }),
      SEPARE_WEBHOOK_SECRET: envField.string({ ...secret, optional: true }),
      SEPARE_LIVE_INVALIDATION: envField.boolean({ ...secret, default: false }),
    },
  },
})
```

Then set the variables:

```bash
# .env (server-only)
SEPARE_URL=http://localhost:4400
SEPARE_PROJECT_ID=7cr5wa0e            # your project id (`separe demo` prints the demo's)
SEPARE_READ_TOKEN=tsk_...             # content:read, for draft mode
SEPARE_PREVIEW_SECRET=change-me       # Settings › Websites › Draft preview (the demo's is change-me)
SEPARE_WEBHOOK_SECRET=<a secret>      # openssl rand -hex 16; the same value in the webhook
```

Where each value comes from, and the steps in Separe: [Set up the project for a site](../frontend-integration.md#set-up-the-project-for-a-site).

## The data module

The site is a handful of short files. The query cache, draft mode and the webhook check come from the SDK.

Create the folders:

```bash
mkdir -p src/lib/server src/components src/layouts src/pages/blog src/pages/api/draft-mode
```

What each file does, and where its code is:

- **`src/lib/server/separe.ts`**: the client and `load(query, params, { draft, tags })`. Published reads are cached. Draft reads are not cached and use the read token. The code is below.
- **`src/lib/render.ts`**: `imageAttrs()` (crop, hotspot, `srcset`) and `portableText()` (HTML). Save [the render module](../frontend-integration.md#the-render-module) as this file.
- **`src/lib/queries.ts`**: the GROQ-lite queries, marked with `defineQuery()`. See [Fetching](#fetching).
- **`src/middleware.ts`** and **`src/env.d.ts`**: draft mode per request, the origin check and the `draft` local's type. See [Fetching](#fetching).
- **`src/pages/`**: the post list and post pages ([Fetching](#fetching)), the webhook route ([Revalidation on publish](#revalidation-on-publish)) and the draft-mode routes ([Draft preview](#draft-preview)).
- **`src/layouts/Base.astro`** and **`src/components/VisualEditing.astro`**: the page shell with the draft banner, and the visual-editing overlay. See [Visual editing](#visual-editing).
- **`src/components/SepareImage.astro`**: a responsive image. See [Images](#images).

`src/lib/server/separe.ts` is the [generic data module](../frontend-integration.md#the-data-module). It reads its variables from `astro:env` instead of `process.env`, and starts [live invalidation](#live-content) when it is on:

```ts
// src/lib/server/separe.ts
// The Separe data module: one client, cached published queries, uncached draft queries.
// Server-only: it reads the read token, which must never reach the browser.
import { createClient, type QueryParams, type SepareQueries, type TypedQuery } from 'separe'
import { createQueryCache, startLive } from 'separe/live'
import type { DraftState } from 'separe/preview'
import {
  SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_DATASET,
  SEPARE_READ_TOKEN, SEPARE_STUDIO_URL, SEPARE_LIVE_INVALIDATION,
} from 'astro:env/server'
import { createRenderers } from '../render'

export const config = { apiHost: SEPARE_URL, projectId: SEPARE_PROJECT_ID, dataset: SEPARE_DATASET }
export const studioUrl = SEPARE_STUDIO_URL ?? SEPARE_URL

// Stega (invisible source markers for visual editing) only applies outside the published perspective, so
// published pages never carry it.
export const client = createClient({
  ...config, apiVersion: '2026-11-01', useCdn: true, stega: { enabled: true, studioUrl },
})

export const { urlFor, imageAttrs, portableText } = createRenderers(config)

export const cache = createQueryCache({ max: 500 })

/** A cache tag of this project (`separe:<projectId>:<rest>`, e.g. `type:author`), as the query API names them. */
export const cacheTag = (rest: string) => `separe:${config.projectId}:${rest}`

type LoadOptions = { draft?: DraftState; tags?: string[] }

/**
 * Run a query. Published reads are cached under the query's cache tags until a webhook (or the live stream)
 * invalidates them; draft reads use the read token and the Studio's perspective, and are never cached.
 * Queries from defineQuery() return the result type `npm run typegen` generated (src/lib/separe.types.ts).
 */
export async function load<Q extends TypedQuery>(
  query: Q, params?: QueryParams, options?: LoadOptions,
): Promise<SepareQueries[Q]>
export async function load<T>(query: string, params?: QueryParams, options?: LoadOptions): Promise<T>
export async function load<T>(
  query: string, params: QueryParams = {}, options: LoadOptions = {},
): Promise<T> {
  const { draft, tags = [] } = options
  if (draft?.enabled) {
    if (!SEPARE_READ_TOKEN) throw new Error('Draft mode needs SEPARE_READ_TOKEN')
    // The Studio's perspective: `drafts`, `published`, `release:<id>` or a release stack such as `<id>,drafts`.
    return (await client.fetch(query, params, {
      perspective: draft.perspective, token: SEPARE_READ_TOKEN, stega: { published: true },
    })) as T
  }
  startLiveInvalidation()
  // Tagged with the query API's cacheTags (`separe:<projectId>:type:post`, `…:doc:<id>`, `…:untyped`) plus `tags`.
  return cache.fetch(client, query, params, { tags })
}

// Optional (SEPARE_LIVE_INVALIDATION=true): drop cache entries the moment content is published.
// Long-running servers only.
let liveStarted = false
function startLiveInvalidation() {
  if (liveStarted || !SEPARE_LIVE_INVALIDATION) return
  liveStarted = true
  startLive({
    client,
    revalidate: (tags) => cache.invalidate(tags),
    onError: (err) => console.error('[separe] live invalidation:', err),
  })
}
```

## Fetching

Middleware decides draft mode once per request and blocks cross-site form posts to every other route:

```ts
// src/middleware.ts
import { defineMiddleware } from 'astro:middleware'
import { SEPARE_PREVIEW_SECRET } from 'astro:env/server'
import { readDraftMode } from 'separe/preview'

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const SELF_VERIFIED = ['/api/draft-mode/', '/api/revalidate'] // signed token or signed webhook

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url } = context
  if (UNSAFE.has(request.method) && !SELF_VERIFIED.some((p) => url.pathname.startsWith(p))) {
    const origin = request.headers.get('origin')
    if (origin && origin !== url.origin) return new Response('Cross-site request refused', { status: 403 })
  }
  context.locals.draft = await readDraftMode(request, SEPARE_PREVIEW_SECRET ?? '')
  const response = await next()
  if (context.locals.draft.enabled) response.headers.set('Cache-Control', 'private, no-store')
  return response
})
```

Type the `draft` local:

```ts
// src/env.d.ts
declare namespace App {
  interface Locals { draft: import('separe/preview').DraftState }
}
```

The queries live in `src/lib/queries.ts`. The demo's `author` field is a [byline](../../reference/schema/field-types.md#byline): a list of people with a role each.

```ts
// src/lib/queries.ts
import { defineQuery } from 'separe'

export const POSTS = defineQuery(`
  *[_type == "post" && _lang == $lang && defined(slug.current)] | order(publishedAt desc){
    _id, title, "slug": slug.current, publishedAt, excerpt,
    "mainImage": mainImage{..., "alt": separe::imageAlt(@, $lang)},
    "lqip": mainImage.asset->metadata.lqip,
    "authors": author[role == "author"].person->name
  }`)
export const POST = defineQuery(`
  *[_type == "post" && _lang == $lang && slug.current == $slug][0]{
    _id, _type, title, publishedAt, excerpt, body,
    "mainImage": mainImage{..., "alt": separe::imageAlt(@, $lang)},
    "lqip": mainImage.asset->metadata.lqip,
    "authors": author[role == "author"].person->{ name, role }
  }`)
```

Pages query in their frontmatter. The home page lists the posts:

```astro
---
// src/pages/index.astro
import Base from '../layouts/Base.astro'
import SepareImage from '../components/SepareImage.astro'
import { load } from '../lib/server/separe'
import { POSTS } from '../lib/queries'

const posts = await load(POSTS, { lang: 'en' }, { draft: Astro.locals.draft })
const formatDate = (date: string) => new Date(date).toLocaleDateString('en', { dateStyle: 'medium' })
---
<Base title="Blog" description="Posts from the Separe demo project, rendered by Astro.">
  <h1>Blog</h1>
  <ul class="cards">
    {posts.map((post) => (
      <li class="card">
        <a href={`/blog/${post.slug}`} tabindex="-1" aria-hidden="true">
          {post.mainImage?.asset && (
            <SepareImage
              image={post.mainImage} lqip={post.lqip} width={1200} height={630}
              sizes="(max-width: 760px) 100vw, 720px"
            />
          )}
        </a>
        <h2><a href={`/blog/${post.slug}`}>{post.title}</a></h2>
        <p class="meta">
          {post.authors?.join(', ')}
          {post.publishedAt && (
            <> · <time datetime={post.publishedAt}>{formatDate(post.publishedAt)}</time></>
          )}
        </p>
        {post.excerpt && <p>{post.excerpt}</p>}
      </li>
    ))}
  </ul>
  {posts.length === 0 && <p>No posts yet. Publish one in the Studio.</p>}
</Base>
```

The post page:

```astro
---
// src/pages/blog/[slug].astro
import { createDataAttribute, stegaClean } from 'separe'
import Base from '../../layouts/Base.astro'
import SepareImage from '../../components/SepareImage.astro'
import { load, portableText, config, studioUrl, cacheTag } from '../../lib/server/separe'
import { POST } from '../../lib/queries'

const { draft } = Astro.locals
// The authors' names are dereferenced: tag the entry with the author type too, so an author change refreshes it.
const post = await load(
  POST,
  { slug: Astro.params.slug!, lang: 'en' },
  { draft, tags: [cacheTag('type:author')] },
)
if (!post) Astro.response.status = 404
const attr = post && draft.enabled
  ? createDataAttribute({ ...config, studioUrl, id: post._id, type: stegaClean(post._type) })
  : null
---
{post ? (
  <Base title={post.title} description={post.excerpt}>
    <article>
      <h1>{post.title}</h1>
      <p>{post.authors?.map((author) => author.name).join(', ')}</p>
      {post.mainImage?.asset && (
        <SepareImage
          image={post.mainImage} lqip={post.lqip} width={1200} height={630}
          eager dataSepare={attr?.('mainImage')}
        />
      )}
      <Fragment set:html={portableText(post.body)} />
    </article>
  </Base>
) : (
  <Base title="Not found"><h1>Not found</h1></Base>
)}
```

Start the dev server, then open `http://localhost:4321`:

```bash
npm run dev
```

## Revalidation on publish

1. Add the webhook route:

   ```ts
   // src/pages/api/revalidate.ts
   import type { APIRoute } from 'astro'
   import { SEPARE_WEBHOOK_SECRET, SEPARE_PROJECT_ID } from 'astro:env/server'
   import { readWebhook } from 'separe/webhooks'
   import { cache } from '../../lib/server/separe'

   export const POST: APIRoute = async ({ request }) => {
     // Tags are `separe:<projectId>:…`; pinning the project ignores the deliveries' separe-project-id header.
     const hook = await readWebhook(request, {
       secret: SEPARE_WEBHOOK_SECRET ?? '',
       projectId: SEPARE_PROJECT_ID,
     })
     if (!hook.ok) return hook.response
     const dropped = cache.invalidate(hook.tags)
     return Response.json({ revalidated: hook.tags, dropped })
   }
   ```

2. [Create the webhook](../frontend-integration.md#caching-and-revalidation) with this URL and the same secret. In production, use your public URL.

   ```text
   http://localhost:4321/api/revalidate
   ```

The query cache works in production builds. `astro dev` reloads modules as you edit, which also empties it.

**Astro route caching.** Astro 7 can also cache whole responses with `Astro.cache.set({ maxAge, tags })` and `context.cache.invalidate({ tags })`. Its in-memory provider keys entries by URL and ignores cookies. It would serve cached published pages to editors in draft mode, so use it only on a deployment without draft mode.

## Draft preview

1. Add the enable route:

   ```ts
   // src/pages/api/draft-mode/enable.ts
   import type { APIRoute } from 'astro'
   import { SEPARE_PREVIEW_SECRET, SEPARE_PROJECT_ID, SEPARE_DATASET } from 'astro:env/server'
   import { enableDraftMode } from 'separe/preview'

   const enable: APIRoute = ({ request }) =>
     enableDraftMode(request, {
       secret: SEPARE_PREVIEW_SECRET ?? '',
       projectId: SEPARE_PROJECT_ID,
       dataset: SEPARE_DATASET,
     })

   export const GET = enable
   export const POST = enable
   ```

2. Add the disable route:

   ```ts
   // src/pages/api/draft-mode/disable.ts
   import type { APIRoute } from 'astro'
   import { disableDraftMode } from 'separe/preview'

   const disable: APIRoute = ({ request }) => disableDraftMode(request)

   export const GET = disable
   export const POST = disable
   ```

3. Set **Settings › Websites › Draft preview** to this URL, with the same secret. The demo's sites point at the Next.js example, so change the URL there.

   ```text
   http://localhost:4321/api/draft-mode/enable?redirect={path}
   ```

   `{path}` is the document's URL from its type's [URL pattern](../urls-and-routing.md#3-permalinks). Give posts the pattern `/blog/{slug}` in **Settings › Languages & URLs**; without one, a post opens at `/<slug>`. The dashboard's **Connect your website** dialog saves this URL with a new secret.

From then on `Astro.locals.draft.enabled` is true and `load()` reads drafts. The layout shows a banner linking to `/api/draft-mode/disable`. See [how draft mode works](../frontend-integration.md#draft-mode-and-previews).

## Try it

1. Build and start the site:

   ```bash
   npm run build
   node --env-file=.env dist/server/entry.mjs
   ```

2. Open `http://localhost:4321` and a post. Reload. The second request is served from the query cache.
3. [Check preview, publishing and the webhook](../frontend-integration.md#set-up-the-project-for-a-site): **Preview** shows the draft, **Publish** makes it live, and the delivery answers `200`.

## Live content

The [data module](#the-data-module) can drop cache entries the moment content is published, without a webhook. It opens one stream to Separe on the first published read (`startLiveInvalidation()`), so it needs a long-running server. Turn it on in `.env`:

```bash
SEPARE_LIVE_INVALIDATION=true
```

See [live invalidation](../frontend-integration.md#live-invalidation). To update pages open in a browser too, add a client `<script>` that listens and reloads ([Live updates](../frontend-integration.md#live-updates)).

## Visual editing

Render the overlay in draft mode only. A custom element keeps it as a bundled module script:

```astro
---
// src/components/VisualEditing.astro
interface Props { studioUrl: string }
const { studioUrl } = Astro.props
---
<separe-visual-editing data-studio-url={studioUrl}></separe-visual-editing>

<script>
  import { enableVisualEditing } from 'separe/visual-editing'

  class SepareVisualEditing extends HTMLElement {
    disable?: () => void
    connectedCallback() {
      // After an edit the Studio asks for a refresh; a full reload re-renders the page with the new draft.
      this.disable = enableVisualEditing({ studioUrl: this.dataset.studioUrl, refresh: 'reload' })
    }
    disconnectedCallback() {
      this.disable?.()
    }
  }
  customElements.define('separe-visual-editing', SepareVisualEditing)
</script>
```

Render it from the layout, which every page uses. The layout also shows the draft banner from [Draft preview](#draft-preview), and cleans stega out of `<title>` and meta tags with `stegaClean()`:

```astro
---
// src/layouts/Base.astro
import { stegaClean } from 'separe'
import VisualEditing from '../components/VisualEditing.astro'
import { studioUrl } from '../lib/server/separe'

interface Props { title: string; description?: string | null }
// Stega markers are invisible in the page, but not in <title> and <meta>: clean them there.
const title = stegaClean(Astro.props.title)
const description = stegaClean(Astro.props.description ?? '')
const { draft } = Astro.locals
const exitUrl = `/api/draft-mode/disable?redirect=${encodeURIComponent(Astro.url.pathname)}`
---
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{title}</title>
    {description && <meta name="description" content={description} />}
  </head>
  <body>
    {draft.enabled && (
      <div class="draft-banner" role="status">
        Draft mode · {draft.perspective} · <a href={exitUrl}>Exit</a>
      </div>
    )}
    <main><slot /></main>
    {draft.enabled && <VisualEditing studioUrl={studioUrl} />}
  </body>
</html>

<style is:global>
  img { max-width: 100%; height: auto; display: block; }
  .meta { color: #5d6370; font-size: 0.9rem; }
  .cards { list-style: none; padding: 0; display: grid; gap: 28px; }
  .callout { border-left: 4px solid #4f46e5; padding: 10px 14px; margin: 1.25rem 0; }
  .draft-banner { background: #fde68a; color: #111; padding: 8px 16px; text-align: center; }
</style>
```

The post page above marks the image with `createDataAttribute`. See [Visual editing](../frontend-integration.md#visual-editing).

## Images

`imageAttrs()` from [`render.ts`](../frontend-integration.md#the-render-module) returns `src`, `srcset`, `width` and `height` with the editor's crop and hotspot. The component spreads them onto an `<img>`, with the LQIP as a CSS background. Its `SepareImage` type comes from the file that [`npm run typegen`](#types) generates.

```astro
---
// src/components/SepareImage.astro
import { stegaClean } from 'separe'
import type { SepareImage } from '../lib/separe.types'
import { imageAttrs } from '../lib/server/separe'

interface Props {
  image: SepareImage
  width: number
  height: number
  sizes?: string
  lqip?: string | null
  eager?: boolean
  dataSepare?: string
}
const { image, width, height, sizes = '100vw', lqip, eager = false, dataSepare } = Astro.props
const img = imageAttrs(image, { width, height })
---
<img
  src={img.src} srcset={img.srcset} sizes={sizes} width={img.width} height={img.height}
  alt={stegaClean(image.alt ?? '')} loading={eager ? 'eager' : 'lazy'} decoding="async"
  style={lqip ? `background: url("${lqip}") center / cover no-repeat` : undefined}
  data-separe={dataSepare}
/>
```

Separe resizes and re-encodes, so Astro's `<Image />` component is not needed for Separe images. See [Images](../frontend-integration.md#images).

## Portable Text

`portableText()` from [`render.ts`](../frontend-integration.md#the-render-module) renders the body with `toHTML` from `separe/portable-text`. It includes the demo's `inlineImage` and `callout` blocks.

```astro
<Fragment set:html={portableText(post.body)} />
```

To render blocks as Astro components instead, use the community package `astro-portabletext`. See [Portable Text](../frontend-integration.md#portable-text).

## Types

Add the type tools. `astro check` needs TypeScript 6 or older, so pin it:

```bash
npm install -D @astrojs/check typescript@6
```

Add two scripts to `package.json`:

```json
{
  "scripts": {
    "check": "astro check",
    "typegen": "separe typegen --queries 'src/lib/**/*.ts' --out src/lib/separe.types.ts"
  }
}
```

Then generate the types and check the site:

```bash
npm run typegen
npm run check
```

`npm run typegen` reads the project, URL and token from `.env`. With the generated file in the project, `load(POST, …)` returns `PostResult`. See [TypeScript types](../typescript.md).

## Static builds

With `output: 'static'`, the default, Astro queries Separe at build time. Pages need `getStaticPaths()`:

```astro
---
// src/pages/blog/[slug].astro
import { client } from '../../lib/server/separe'
import { POST } from '../../lib/queries'

export async function getStaticPaths() {
  const slugs = await client.fetch<string[]>(
    `*[_type == "post" && _lang == "en" && defined(slug.current)].slug.current`,
  )
  return slugs.map((slug) => ({ params: { slug } }))
}
const post = await client.fetch(POST, { slug: Astro.params.slug, lang: 'en' })
---
```

Rebuild on publish with a webhook to your host's deploy hook.

Draft preview needs server rendering. Keep a server-rendered deployment for editors, or mark the preview routes with `export const prerender = false`. See [Static sites](static-sites.md).

## Deployment notes

Build and run the standalone Node server. It reads `HOST` and `PORT`.

```bash
npm run build
node --env-file=.env dist/server/entry.mjs
```

- The in-memory query cache belongs to one process. With several instances, use live invalidation (each instance runs it) or a shared cache.
- On serverless adapters (Vercel, Netlify, Cloudflare), use the adapter's cache with Separe's tags and purge it from the webhook route.
