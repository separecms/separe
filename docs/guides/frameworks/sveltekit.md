---
updated: 2026-12-13
---

# SvelteKit

Build a SvelteKit site on Separe. The concepts behind each step are explained once in [Connect any frontend](../frontend-integration.md).

For a site that already runs on this stack, read [Add Separe to an existing website](../../getting-started/existing-website.md) too: the schema in the site's repository, URLs and redirects, the content import and going live.

**How it fits together.** The site reads posts in server `load` functions, so the read token stays on the server and pages hydrate with plain data. Published queries are cached until a webhook clears them. Drafts are previewed through `hooks.server.ts`, and visual editing refreshes with `invalidateAll()`.

Every file of the site is on this page or linked from it (SvelteKit 3, `@sveltejs/adapter-node`). It queries the demo project that `npm run demo` creates, or the one from the [Quick start](../../getting-started/quick-start.md). The tested reference site is the Next.js example, [`examples/next-site`](../../../examples/next-site), which uses the same demo project.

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
- [Deployment notes](#deployment-notes)

## Setup

```bash
npx sv create my-site --template minimal --types ts --add sveltekit-adapter=adapter:node --install npm
cd my-site
npm install separe
```

SvelteKit 3 reads its configuration from the `sveltekit()` Vite plugin. Trust the CMS origin for the CSRF check. The Studio POSTs its draft-mode token as a form from there ([CSRF checks](../frontend-integration.md#draft-mode-and-previews)).

```ts
// vite.config.ts
import adapter from '@sveltejs/adapter-node'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'SEPARE_')
  return {
    plugins: [
      sveltekit({
        adapter: adapter(),
        // Read at build time: set SEPARE_URL (or SEPARE_STUDIO_URL) before `npm run build`.
        csrf: {
          trustedOrigins: [new URL(env.SEPARE_STUDIO_URL || env.SEPARE_URL || 'http://localhost:4400').origin],
        },
      }),
    ],
  }
})
```

Declare the variables in `src/env.ts`. Code imports them from `$app/env/private`, which SvelteKit never lets into browser code.

```ts
// src/env.ts
import { defineEnvVars } from '@sveltejs/kit/env'

const optional = (value: string | undefined) => value ?? ''

export const variables = defineEnvVars({
  SEPARE_URL: { schema: (value: string | undefined) => value || 'http://localhost:4400' },
  SEPARE_PROJECT_ID: {},
  SEPARE_DATASET: { schema: (value: string | undefined) => value || 'production' },
  SEPARE_STUDIO_URL: { schema: optional },
  SEPARE_READ_TOKEN: { schema: optional },
  SEPARE_PREVIEW_SECRET: { schema: optional },
  SEPARE_WEBHOOK_SECRET: { schema: optional },
  SEPARE_LIVE_INVALIDATION: { schema: (value: string | undefined) => value === 'true' },
})
```

Then set them:

```bash
# .env (server-only)
SEPARE_URL=http://localhost:4400
SEPARE_PROJECT_ID=7cr5wa0e                    # your project id (`separe demo` prints the demo's)
SEPARE_READ_TOKEN=tsk_...                     # content:read, for draft mode
SEPARE_PREVIEW_SECRET=change-me               # Settings › Websites › Draft preview (the demo project's is change-me)
SEPARE_WEBHOOK_SECRET=choose-a-webhook-secret
```

Where each value comes from, and the steps in Separe: [Set up the project for a site](../frontend-integration.md#set-up-the-project-for-a-site).

## The data module

The query cache, draft mode and the webhook check come from the SDK. Create the folders:

```bash
mkdir -p src/lib/server src/lib/components 'src/routes/blog/[slug]'
mkdir -p src/routes/api/revalidate src/routes/api/draft-mode/enable src/routes/api/draft-mode/disable
```

What each file does, and where its code is:

- **`src/lib/server/separe.ts`**: the client and `load(query, params, { draft, tags })`. Published reads are cached. Draft reads are not cached and use the read token. The code is below.
- **`src/lib/render.ts`**: `imageAttrs()` (crop, hotspot, `srcset`) and `portableText()` (HTML). Save [the render module](../frontend-integration.md#the-render-module) as this file.
- **`src/lib/queries.ts`**: the GROQ-lite queries, marked with `defineQuery()`. Save the queries from [Astro: Fetching](astro.md#fetching) as this file; they are the same.
- **`src/hooks.server.ts`** and **`src/app.d.ts`**: read the draft cookie for every request into `event.locals.draft`, and type it. See [Fetching](#fetching).
- **`src/routes/`**: the post list and post pages ([Fetching](#fetching)), the webhook route ([Revalidation on publish](#revalidation-on-publish)), the draft-mode routes ([Draft preview](#draft-preview)) and the layout ([Visual editing](#visual-editing)).
- **`src/lib/components/SepareImage.svelte`**: a responsive image. See [Images](#images).

`src/lib/server/separe.ts` is the [generic data module](../frontend-integration.md#the-data-module). It reads its variables from `$app/env/private` instead of `process.env`, and starts [live invalidation](#live-content) when it is on:

```ts
// src/lib/server/separe.ts
// The Separe data module: one client, cached published queries, uncached draft queries.
// Server-only: it reads the read token, which must never reach the browser.
import { createClient, type QueryParams, type SepareQueries, type TypedQuery } from 'separe'
import { createQueryCache, startLive } from 'separe/live'
import type { DraftState } from 'separe/preview'
import {
  SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_DATASET, SEPARE_READ_TOKEN, SEPARE_STUDIO_URL, SEPARE_LIVE_INVALIDATION,
} from '$app/env/private'
import { createRenderers } from '../render'

export const config = { apiHost: SEPARE_URL, projectId: SEPARE_PROJECT_ID, dataset: SEPARE_DATASET }
export const studioUrl = SEPARE_STUDIO_URL || SEPARE_URL

// Stega (invisible source markers for visual editing) only applies outside the published perspective, so
// published pages never carry it.
export const client = createClient({ ...config, apiVersion: '2026-11-01', useCdn: true, stega: { enabled: true, studioUrl } })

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
export async function load<Q extends TypedQuery>(query: Q, params?: QueryParams, options?: LoadOptions): Promise<SepareQueries[Q]>
export async function load<T>(query: string, params?: QueryParams, options?: LoadOptions): Promise<T>
export async function load<T>(query: string, params: QueryParams = {}, options: LoadOptions = {}): Promise<T> {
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

// Optional (SEPARE_LIVE_INVALIDATION=true): drop cache entries the moment content is published. Long-running servers only.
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

Files under `src/lib/server/` can only be imported by server code, which keeps the read token out of the client bundle.

## Fetching

`hooks.server.ts` decides draft mode once per request:

```ts
// src/hooks.server.ts
import type { Handle } from '@sveltejs/kit/hooks'
import { SEPARE_PREVIEW_SECRET } from '$app/env/private'
import { readDraftMode } from 'separe/preview'

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.draft = await readDraftMode(event.request, SEPARE_PREVIEW_SECRET)
  const response = await resolve(event)
  // Draft pages show unpublished content: never let a browser or CDN store them.
  if (event.locals.draft.enabled) response.headers.set('Cache-Control', 'private, no-store')
  return response
}
```

Type the `draft` local:

```ts
// src/app.d.ts
import type { DraftState } from 'separe/preview'

declare global {
  namespace App {
    interface Locals { draft: DraftState }
  }
}
export {}
```

Server `load` functions query, then return plain data. Image attributes and Portable Text HTML are computed here too, so the browser bundle contains no Separe code.

The home page's load function lists the posts:

```ts
// src/routes/+page.server.ts
import type { PageServerLoad } from './$types'
import { stegaClean } from 'separe'
import { load as query, imageAttrs } from '#lib/server/separe.ts'
import { POSTS } from '#lib/queries.ts'

export const load: PageServerLoad = async ({ locals }) => {
  const posts = await query(POSTS, { lang: 'en' }, { draft: locals.draft })
  return {
    posts: posts.map((post) => ({
      ...post,
      image: post.mainImage?.asset
        ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') }
        : null,
    })),
  }
}
```

The home page renders them:

```svelte
<!-- src/routes/+page.svelte -->
<script lang="ts">
  import SepareImage from '#lib/components/SepareImage.svelte'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()
</script>

<svelte:head>
  <title>Blog</title>
  <meta name="description" content="Posts from the Separe demo project, rendered by SvelteKit." />
</svelte:head>

<h1>Blog</h1>
<ul class="cards">
  {#each data.posts as post (post._id)}
    <li>
      {#if post.image}
        <a href={`/blog/${post.slug}`} tabindex="-1" aria-hidden="true">
          <SepareImage image={post.image} lqip={post.lqip} sizes="(max-width: 760px) 100vw, 720px" />
        </a>
      {/if}
      <h2><a href={`/blog/${post.slug}`}>{post.title}</a></h2>
      <p class="meta">
        {post.author}{#if post.publishedAt}{' · '}<time datetime={post.publishedAt}>{new Date(post.publishedAt).toLocaleDateString('en', { dateStyle: 'medium' })}</time>{/if}
      </p>
      {#if post.excerpt}<p>{post.excerpt}</p>{/if}
    </li>
  {:else}
    <li>No posts yet. Publish one in the Studio.</li>
  {/each}
</ul>
```

The post's load function:

```ts
// src/routes/blog/[slug]/+page.server.ts
import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { createDataAttribute, stegaClean } from 'separe'
import { load as query, imageAttrs, portableText, config, studioUrl, cacheTag } from '#lib/server/separe.ts'
import { POST } from '#lib/queries.ts'

export const load: PageServerLoad = async ({ params, locals }) => {
  const { draft } = locals
  // The author's name is dereferenced: tag the entry with the author type too (`separe:<projectId>:type:author`).
  const post = await query(POST, { slug: params.slug, lang: 'en' }, { draft, tags: [cacheTag('type:author')] })
  if (!post) error(404, 'Post not found')

  // Images have no text to carry stega: mark them with a data-separe attribute (only needed in draft mode).
  const attr = draft.enabled
    ? createDataAttribute({ ...config, studioUrl, id: post._id, type: stegaClean(post._type) })
    : null
  return {
    post: {
      _id: post._id,
      title: post.title,
      author: post.author?.name ?? null,
      publishedAt: post.publishedAt,
      lqip: post.lqip,
      image: post.mainImage?.asset
        ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') }
        : null,
      imageAttr: attr?.('mainImage') ?? null,
      html: portableText(post.body), // Portable Text rendered on the server
    },
    // Stega markers are invisible in the page, but not in <title> and <meta>: clean them there.
    seo: { title: stegaClean(post.title), description: stegaClean(post.excerpt ?? '') },
  }
}
```

The post page renders what the load function returned:

```svelte
<!-- src/routes/blog/[slug]/+page.svelte -->
<script lang="ts">
  import SepareImage from '#lib/components/SepareImage.svelte'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()
  const post = $derived(data.post)
</script>

<svelte:head>
  <title>{data.seo.title}</title>
  {#if data.seo.description}<meta name="description" content={data.seo.description} />{/if}
</svelte:head>

<article>
  <h1>{post.title}</h1>
  <p class="meta">
    {post.author}{#if post.publishedAt}{' · '}<time datetime={post.publishedAt}>{new Date(post.publishedAt).toLocaleDateString('en', { dateStyle: 'long' })}</time>{/if}
  </p>
  {#if post.image}
    <SepareImage image={post.image} lqip={post.lqip} sizes="(max-width: 760px) 100vw, 720px" eager dataSepare={post.imageAttr} />
  {/if}
  <!-- toHTML escapes text and drops unsafe link protocols; the custom renderers in render.ts escape their own output. -->
  {@html post.html}
</article>
<p><a href="/">← All posts</a></p>
```

SvelteKit 3 projects import from `src/lib` through the `#lib` subpath import, with the `.ts` extension.

Start the dev server, then open `http://localhost:5173`:

```bash
npm run dev
```

## Revalidation on publish

1. Add the webhook route:

   ```ts
   // src/routes/api/revalidate/+server.ts
   import type { RequestHandler } from './$types'
   import { SEPARE_WEBHOOK_SECRET, SEPARE_PROJECT_ID } from '$app/env/private'
   import { readWebhook } from 'separe/webhooks'
   import { cache } from '#lib/server/separe.ts'

   export const POST: RequestHandler = async ({ request }) => {
     // Tags are `separe:<projectId>:…`; pinning the project ignores the deliveries' separe-project-id header.
     const hook = await readWebhook(request, { secret: SEPARE_WEBHOOK_SECRET, projectId: SEPARE_PROJECT_ID })
     if (!hook.ok) return hook.response
     const dropped = cache.invalidate(hook.tags)
     return Response.json({ revalidated: hook.tags, dropped })
   }
   ```

2. [Create the webhook](../frontend-integration.md#caching-and-revalidation) with this URL and the same secret. Port 3000 is the built server's ([Try it](#try-it)). In production, use your public URL.

   ```text
   http://localhost:3000/api/revalidate
   ```

Deliveries are JSON, which SvelteKit's CSRF check does not block.

## Draft preview

1. Add the enable route:

   ```ts
   // src/routes/api/draft-mode/enable/+server.ts
   import type { RequestHandler } from './$types'
   import { SEPARE_PREVIEW_SECRET, SEPARE_PROJECT_ID, SEPARE_DATASET } from '$app/env/private'
   import { enableDraftMode } from 'separe/preview'

   const enable: RequestHandler = ({ request }) =>
     enableDraftMode(request, { secret: SEPARE_PREVIEW_SECRET, projectId: SEPARE_PROJECT_ID, dataset: SEPARE_DATASET })

   export const GET = enable
   export const POST = enable
   ```

2. Add the disable route:

   ```ts
   // src/routes/api/draft-mode/disable/+server.ts
   import type { RequestHandler } from './$types'
   import { disableDraftMode } from 'separe/preview'

   const disable: RequestHandler = ({ request }) => disableDraftMode(request)

   export const GET = disable
   export const POST = disable
   ```

3. Set **Settings › Websites › Draft preview** to this URL, with the same secret. The demo's sites point at the Next.js example, so change the URL there.

   ```text
   http://localhost:3000/api/draft-mode/enable?redirect={path}
   ```

   `{path}` is the document's URL from its type's [URL pattern](../urls-and-routing.md#3-permalinks). Give posts the pattern `/blog/{slug}` in **Settings › Languages & URLs**; without one, a post opens at `/<slug>`. The dashboard's **Connect your website** dialog saves this URL with a new secret.

The [layout](#visual-editing) shows a draft banner. It links to the disable route with `data-sveltekit-reload`, so the browser leaves the client router and the cookies are cleared. See [how draft mode works](../frontend-integration.md#draft-mode-and-previews).

## Try it

1. Build and start the site. It listens on port 3000. Set `PORT` to change it.

   ```bash
   npm run build
   node --env-file=.env build
   ```

2. [Check preview, publishing and the webhook](../frontend-integration.md#set-up-the-project-for-a-site): **Preview** shows the draft, **Presentation** refreshes on edits, **Publish** makes it live, and the delivery answers `200`.

## Live content

The [data module](#the-data-module) starts [live invalidation](../frontend-integration.md#caching-and-revalidation) when `SEPARE_LIVE_INVALIDATION=true`. To refresh open pages, listen in the browser and re-run the load functions. Put this in a layout or a page:

```svelte
<script lang="ts">
  import { onMount } from 'svelte'
  import { invalidateAll } from '$app/navigation'
  import { createClient } from 'separe'

  // Public values only: published content of a public dataset needs no token. Add the site as a CORS origin.
  const client = createClient({ apiHost: 'https://cms.example.com', projectId: '7cr5wa0e', dataset: 'production' })

  onMount(() => {
    const stream = client.live.events({ tags: ['separe:7cr5wa0e:type:post'] })
    ;(async () => {
      for await (const e of stream) if (e.type === 'change' || e.type === 'restart') await invalidateAll()
    })()
    return () => stream.close()
  })
</script>
```

Pair it with live invalidation on the server. Otherwise the load functions read the old cached result. See [Live updates](../frontend-integration.md#live-updates).

## Visual editing

The root layout loads the overlay in draft mode only. After an edit, the Studio asks for a refresh, and `invalidateAll()` re-runs the server load functions without reloading the page.

1. Pass draft mode and the Studio URL from the layout's server load:

   ```ts
   // src/routes/+layout.server.ts
   import type { LayoutServerLoad } from './$types'
   import { studioUrl } from '#lib/server/separe.ts'

   export const load: LayoutServerLoad = ({ locals }) => ({
     draft: locals.draft,
     studioUrl: locals.draft.enabled ? studioUrl : null,
   })
   ```

2. Load the overlay in the layout. It also shows the draft banner from [Draft preview](#draft-preview):

   ```svelte
   <!-- src/routes/+layout.svelte -->
   <script lang="ts">
     import { onMount } from 'svelte'
     import { goto, invalidateAll } from '$app/navigation'
     import { page } from '$app/state'
     import type { LayoutProps } from './$types'

     let { data, children }: LayoutProps = $props()

     onMount(() => {
       if (!data.draft.enabled || !data.studioUrl) return
       let disable: (() => void) | undefined
       import('separe/visual-editing').then(({ enableVisualEditing }) => {
         disable = enableVisualEditing({
           studioUrl: data.studioUrl!,
           refresh: () => invalidateAll(),
           navigate: (path) => goto(path),
         })
       })
       return () => disable?.()
     })
   </script>

   {#if data.draft.enabled}
     <div class="draft-banner" role="status">
       Draft mode · {data.draft.perspective} ·
       <a href={`/api/draft-mode/disable?redirect=${encodeURIComponent(page.url.pathname)}`} data-sveltekit-reload>Exit</a>
     </div>
   {/if}
   <main>{@render children()}</main>

   <style>
     :global {
       img { max-width: 100%; height: auto; display: block; }
       .callout { border-left: 4px solid #c2410c; padding: 10px 14px; margin: 1.25rem 0; }
     }
     .draft-banner { background: #fde68a; color: #111; padding: 8px 16px; text-align: center; }
   </style>
   ```

The dynamic import keeps the overlay out of the bundle visitors download. See [Visual editing](../frontend-integration.md#visual-editing).

## Images

The load functions return `imageAttrs()` output: `src`, `srcset`, `width`, `height` and `alt`, with the editor's crop and hotspot. `SepareImage.svelte` spreads it onto an `<img>`. It adds `sizes`, lazy loading, the LQIP as a CSS background and the `data-separe` attribute:

```svelte
<!-- src/lib/components/SepareImage.svelte -->
<script lang="ts">
  // A responsive Separe image. The attributes come from imageAttrs() in a server load function (crop, hotspot,
  // srcset); the asset's LQIP is the placeholder while the image loads.
  interface Props {
    image: { src: string; srcset: string; width: number; height: number; alt: string }
    sizes?: string
    lqip?: string | null
    eager?: boolean
    /** `data-separe` value, so the overlay can open the image field in the Studio (draft mode). */
    dataSepare?: string | null
  }
  let { image, sizes = '100vw', lqip = null, eager = false, dataSepare = null }: Props = $props()
</script>

<img
  src={image.src}
  srcset={image.srcset}
  {sizes}
  width={image.width}
  height={image.height}
  alt={image.alt}
  loading={eager ? 'eager' : 'lazy'}
  decoding="async"
  style:background={lqip ? `url("${lqip}") center / cover no-repeat` : undefined}
  data-separe={dataSepare}
/>
```

See [Images](../frontend-integration.md#images).

## Portable Text

The post page outputs the server-rendered HTML with `{@html post.html}`. To render blocks as Svelte components instead, return the raw `body` from the load function and use `@portabletext/svelte`. See [Portable Text](../frontend-integration.md#portable-text).

## Types

Add a `typegen` script to `package.json`. The `check` script (`svelte-check`) comes with the template.

```json
{
  "scripts": {
    "typegen": "separe typegen --queries 'src/lib/**/*.ts' --out src/lib/separe.types.ts"
  }
}
```

Then generate the types and check the site:

```bash
npm run typegen
npm run check
```

`npm run typegen` reads the project, URL and token from `.env`. `load(POST, …)` returns the generated `PostResult`, and `PageProps` carries it into the page. See [TypeScript types](../typescript.md).

## Deployment notes

Build and run the Node server as in [Try it](#try-it). It reads `PORT` and `HOST`.

- Behind a proxy, set adapter-node's `PROTOCOL_HEADER` and `HOST_HEADER`. Request URLs, and with them the draft cookies' `Secure` flag, then match the public origin.
- `csrf.trustedOrigins` is read at build time. Build with the production `SEPARE_URL`.
- To prerender pages (`export const prerender = true`), query at build time and rebuild on publish. Prerendered pages cannot show drafts. See [Static sites](static-sites.md).
- On serverless adapters, use the platform's cache instead of the in-process one and purge it from the webhook route.
