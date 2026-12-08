---
updated: 2026-12-08
---

# Nuxt

Connect a Nuxt site to Separe. The concepts behind each step are explained once in [Connect any frontend](../frontend-integration.md).

Adding Separe to a site that already runs on this stack? Read [Add Separe to an existing website](../../getting-started/existing-website.md) too. It covers the steps around this page: the schema in the site's repository, URLs and redirects, the content import and going live.

**How it fits together.** Nitro server routes call Separe, and pages read those routes with `useFetch`. The read token stays in server-only runtime config. Published queries are cached until a webhook clears them. Draft mode is a signed cookie that server middleware reads.

This guide is complete on its own: every file of the site is on this page (Nuxt 4). It queries the demo project that `npm run seed` creates. The tested reference site is the Next.js example, [`examples/next-site`](../../../examples/next-site), which uses the same demo project.

**On this page**

- [Setup](#setup)
- [The data module](#the-data-module)
- [Fetching](#fetching)
- [Revalidation on publish](#revalidation-on-publish)
- [Draft preview](#draft-preview)
- [Live content](#live-content)
- [Visual editing](#visual-editing)
- [Images](#images)
- [Portable Text](#portable-text)
- [Types](#types)
- [Deployment notes](#deployment-notes)

## Setup

```bash
npm create nuxt@latest my-site -- --template minimal
cd my-site
npm install separe
```

Keep every Separe setting in server-only runtime config. Nothing goes under `runtimeConfig.public`, which reaches the browser.

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  runtimeConfig: {
    separe: {
      url: 'http://localhost:4400',
      projectId: '',
      dataset: 'production',
      studioUrl: '',
      readToken: '',        // content:read only; draft mode on the server, never sent to the browser
      previewSecret: '',    // Settings › Websites › Draft preview (secret)
      webhookSecret: '',    // the secret of the webhook that calls /api/revalidate
      liveInvalidation: false,
    },
  },
})
```

Nuxt overrides each key at runtime from `NUXT_SEPARE_<NAME>`:

```bash
# .env
NUXT_SEPARE_URL=http://localhost:4400
NUXT_SEPARE_PROJECT_ID=7cr5wa0e
NUXT_SEPARE_READ_TOKEN=tsk_...
NUXT_SEPARE_PREVIEW_SECRET=change-me
NUXT_SEPARE_WEBHOOK_SECRET=...
```

Where each value comes from, and the steps in Separe: [Set up the project for a site](../frontend-integration.md#set-up-the-project-for-a-site).

## The data module

1. Save [the render module](../frontend-integration.md#the-render-module) (images and Portable Text) as `server/lib/render.ts`.
2. Save the queries from [Astro: Fetching](astro.md#fetching) as `server/lib/queries.ts`. They are the same.
3. Save the data module below as `server/lib/separe.ts`.

It is the [generic data module](../frontend-integration.md#the-data-module) with one change. Runtime config is only available while the server runs, so the client is created on first use:

```ts
// server/lib/separe.ts
import {
  createClient,
  type QueryParams,
  type SepareClient,
  type SepareQueries,
  type TypedQuery,
} from 'separe'
import { createQueryCache, startLive } from 'separe/live'
import type { DraftState } from 'separe/preview'
import { createRenderers } from './render'
// Query result types from `npm run typegen`. Imported explicitly so the app's type check sees them too.
import type {} from './separe.types'

export const cache = createQueryCache({ max: 500 })
// Every Separe cache tag starts with the project: `separe:<projectId>:type:author`.
export const cacheTag = (rest: string) => `separe:${useRuntimeConfig().separe.projectId}:${rest}`

type State = {
  client: SepareClient
  renderers: ReturnType<typeof createRenderers>
  studioUrl: string
}
let state: State | null = null

/** The client and helpers, created on first use from the runtime config. */
export function separe() {
  if (state) return state
  const { url, projectId, dataset, studioUrl } = useRuntimeConfig().separe
  const config = { apiHost: url, projectId, dataset }
  const client = createClient({
    ...config,
    apiVersion: '2026-11-01',
    useCdn: true,
    stega: { enabled: true, studioUrl: studioUrl || url },
  })
  state = { client, renderers: createRenderers(config), studioUrl: studioUrl || url }
  return state
}

type LoadOptions = { draft?: DraftState; tags?: string[] }

export async function load<Q extends TypedQuery>(
  query: Q, params?: QueryParams, options?: LoadOptions,
): Promise<SepareQueries[Q]>
export async function load<T>(
  query: string, params?: QueryParams, options?: LoadOptions,
): Promise<T>
export async function load<T>(
  query: string, params: QueryParams = {}, options: LoadOptions = {},
): Promise<T> {
  const { client } = separe()
  const { draft, tags = [] } = options
  if (draft?.enabled) {
    const { readToken } = useRuntimeConfig().separe
    if (!readToken) throw new Error('Draft mode needs NUXT_SEPARE_READ_TOKEN')
    // The Studio's perspective (`drafts`, `published`, a release or a stack
    // such as `<id>,drafts`) goes to fetch as is.
    return (await client.fetch(query, params, {
      perspective: draft.perspective,
      token: readToken,
      stega: { published: true },
    })) as T
  }
  startLiveInvalidation(client)
  return cache.fetch(client, query, params, { tags })
}

// Optional (NUXT_SEPARE_LIVE_INVALIDATION=true): drop cache entries the moment
// content is published. Long-running servers only.
let liveStarted = false
function startLiveInvalidation(client: SepareClient) {
  if (liveStarted || !useRuntimeConfig().separe.liveInvalidation) return
  liveStarted = true
  startLive({
    client,
    revalidate: (tags) => cache.invalidate(tags),
    onError: (err) => console.error('[separe] live invalidation:', err),
  })
}
```

The type check reports the `import type {}` line until `server/lib/separe.types.ts` exists. Run [`npm run typegen`](#types) once to create it.

## Fetching

Server middleware decides draft mode for every request. `readDraftMode` only reads the `Cookie` header, so it takes the h3 event directly.

```ts
// server/middleware/draft-mode.ts
import { readDraftMode } from 'separe/preview'

export default defineEventHandler(async (event) => {
  event.context.draft = await readDraftMode(event, useRuntimeConfig(event).separe.previewSecret)
  if (event.context.draft.enabled) setResponseHeader(event, 'Cache-Control', 'private, no-store')
})

declare module 'h3' {
  interface H3EventContext {
    draft: import('separe/preview').DraftState
  }
}
```

An API route runs the query and prepares what the page renders:

```ts
// server/api/posts/[slug].get.ts
import { createDataAttribute, stegaClean } from 'separe'
import { load, separe, cacheTag } from '../../lib/separe'
import { POST } from '../../lib/queries'

export default defineEventHandler(async (event) => {
  const { draft } = event.context
  const { renderers, studioUrl } = separe()
  const post = await load(
    POST,
    { slug: getRouterParam(event, 'slug'), lang: 'en' },
    { draft, tags: [cacheTag('type:author')] },
  )
  if (!post) throw createError({ statusCode: 404, statusMessage: 'Post not found' })

  const { projectId, dataset } = useRuntimeConfig(event).separe
  const attr = draft.enabled
    ? createDataAttribute({ projectId, dataset, studioUrl, id: post._id, type: stegaClean(post._type) })
    : null
  return {
    _id: post._id,
    title: post.title,
    author: post.author?.name ?? null,
    publishedAt: post.publishedAt,
    lqip: post.lqip,
    image: post.mainImage?.asset
      ? {
          ...renderers.imageAttrs(post.mainImage, { width: 1200, height: 630 }),
          alt: stegaClean(post.mainImage.alt ?? ''),
        }
      : null,
    imageAttr: attr?.('mainImage') ?? null,
    html: renderers.portableText(post.body),
    seo: { title: stegaClean(post.title), description: stegaClean(post.excerpt ?? '') },
  }
})
```

The page reads the route:

```vue
<!-- app/pages/blog/[slug].vue -->
<script setup lang="ts">
const route = useRoute()
const { data: post } = await useFetch(`/api/posts/${route.params.slug}`)
if (!post.value) throw createError({ statusCode: 404, statusMessage: 'Post not found', fatal: true })
useHead(() => ({
  title: post.value?.seo.title,
  meta: post.value?.seo.description ? [{ name: 'description', content: post.value.seo.description }] : [],
}))
</script>

<template>
  <article v-if="post">
    <h1>{{ post.title }}</h1>
    <p class="meta">
      {{ post.author }}<template v-if="post.publishedAt"> · <time :datetime="post.publishedAt">{{ new Date(post.publishedAt).toLocaleDateString('en', { dateStyle: 'long' }) }}</time></template>
    </p>
    <SepareImage
      v-if="post.image"
      :image="post.image" :lqip="post.lqip"
      sizes="(max-width: 760px) 100vw, 720px"
      eager :data-separe="post.imageAttr"
    />
    <!-- toHTML escapes text and drops unsafe link protocols;
         the custom renderers in render.ts escape their own output. -->
    <div v-html="post.html" />
  </article>
  <p><NuxtLink to="/">← All posts</NuxtLink></p>
</template>
```

The post list works the same way. One route returns the posts with their image attributes:

```ts
// server/api/posts/index.get.ts
import { stegaClean } from 'separe'
import { load, separe } from '../../lib/separe'
import { POSTS } from '../../lib/queries'

export default defineEventHandler(async (event) => {
  const { imageAttrs } = separe().renderers
  const posts = await load(POSTS, { lang: 'en' }, { draft: event.context.draft })
  return posts.map((post) => ({
    ...post,
    image: post.mainImage?.asset
      ? {
          ...imageAttrs(post.mainImage, { width: 1200, height: 630 }),
          alt: stegaClean(post.mainImage.alt ?? ''),
        }
      : null,
  }))
})
```

The home page renders them:

```vue
<!-- app/pages/index.vue -->
<script setup lang="ts">
const { data: posts } = await useFetch('/api/posts')
useHead({ title: 'Blog' })
</script>

<template>
  <h1>Blog</h1>
  <ul class="cards">
    <li v-for="post in posts" :key="post._id">
      <NuxtLink v-if="post.image" :to="`/blog/${post.slug}`" tabindex="-1" aria-hidden="true">
        <SepareImage :image="post.image" :lqip="post.lqip" sizes="(max-width: 760px) 100vw, 720px" />
      </NuxtLink>
      <h2><NuxtLink :to="`/blog/${post.slug}`">{{ post.title }}</NuxtLink></h2>
      <p class="meta">
        {{ post.author }}<template v-if="post.publishedAt"> · <time :datetime="post.publishedAt">{{ new Date(post.publishedAt).toLocaleDateString('en', { dateStyle: 'medium' }) }}</time></template>
      </p>
      <p v-if="post.excerpt">{{ post.excerpt }}</p>
    </li>
    <li v-if="!posts?.length">No posts yet. Publish one in the Studio.</li>
  </ul>
</template>
```

During server rendering, `useFetch` calls the route in-process and forwards the request's cookies. Draft mode applies to the first render and to client-side navigation alike.

## Revalidation on publish

1. Add the webhook route:

   ```ts
   // server/api/revalidate.post.ts
   import { readWebhook } from 'separe/webhooks'
   import { cache } from '../lib/separe'

   export default defineEventHandler(async (event) => {
     const { webhookSecret, projectId } = useRuntimeConfig(event).separe
     // Tags are `separe:<projectId>:…`; pinning the project ignores the deliveries' separe-project-id header.
     const hook = await readWebhook(toWebRequest(event), { secret: webhookSecret, projectId })
     if (!hook.ok) return hook.response
     const dropped = cache.invalidate(hook.tags)
     return { revalidated: hook.tags, dropped }
   })
   ```

2. [Create the webhook](../frontend-integration.md#caching-and-revalidation) with this URL and the same secret:

   ```text
   https://www.example.com/api/revalidate
   ```

`toWebRequest(event)` gives `readWebhook` a Web `Request` with the raw body.

Nuxt's `routeRules` (`swr`, `isr`) cache whole pages by URL. Purge them from this route too, and keep draft previews on a deployment without page caching.

## Draft preview

1. Add the enable route:

   ```ts
   // server/api/draft-mode/enable.ts (GET and POST)
   import { enableDraftMode } from 'separe/preview'

   export default defineEventHandler((event) => {
     const { previewSecret, projectId, dataset } = useRuntimeConfig(event).separe
     return enableDraftMode(toWebRequest(event), { secret: previewSecret, projectId, dataset })
   })
   ```

2. Add the disable route:

   ```ts
   // server/api/draft-mode/disable.ts
   import { disableDraftMode } from 'separe/preview'

   export default defineEventHandler((event) => disableDraftMode(toWebRequest(event)))
   ```

3. Add a tiny status route. The page learns about draft mode from it:

   ```ts
   // server/api/draft-mode/status.get.ts
   import { separe } from '../../lib/separe'

   export default defineEventHandler((event) => ({
     ...event.context.draft,
     studioUrl: event.context.draft.enabled ? separe().studioUrl : null,
   }))
   ```

4. Set **Settings › Websites › Draft preview** to this URL, with the same secret:

   ```text
   https://www.example.com/api/draft-mode/enable?redirect={path}
   ```

   `{path}` is the document's URL from its type's [URL pattern](../urls-and-routing.md#3-permalinks). Give posts the pattern `/blog/{slug}` in **Settings › Languages & URLs**; without one, a post opens at `/<slug>`. The dashboard's **Connect your website** dialog saves this URL with a new secret.

h3 sends the returned Web `Response` (redirect and cookies) as it is. See [how draft mode works](../frontend-integration.md#draft-mode-and-previews).

## Live content

- **On the server**, the [data module](#the-data-module) starts [live invalidation](../frontend-integration.md#caching-and-revalidation) when `NUXT_SEPARE_LIVE_INVALIDATION=true`.
- **In the browser**, `client.live.events()` followed by `refreshNuxtData()` updates open pages.

See [Live updates](../frontend-integration.md#live-updates).

## Visual editing

Add a client-only component for the overlay:

```vue
<!-- app/components/VisualEditing.client.vue -->
<script setup lang="ts">
const props = defineProps<{ studioUrl: string }>()
let disable: (() => void) | undefined

onMounted(async () => {
  const { enableVisualEditing } = await import('separe/visual-editing')
  disable = enableVisualEditing({
    studioUrl: props.studioUrl,
    refresh: () => refreshNuxtData(),
    navigate: (path) => navigateTo(path),
  })
})
onBeforeUnmount(() => disable?.())
</script>

<template><span hidden /></template>
```

Render it from `app.vue` in draft mode, next to a draft banner with an exit link:

```vue
<!-- app/app.vue -->
<script setup lang="ts">
// Draft mode is decided on the server (server/middleware/draft-mode.ts);
// the page only learns whether it is on.
const route = useRoute()
const { data: draft } = await useFetch('/api/draft-mode/status')
</script>

<template>
  <div v-if="draft?.enabled" class="draft-banner" role="status">
    Draft mode · {{ draft.perspective }} ·
    <a :href="`/api/draft-mode/disable?redirect=${encodeURIComponent(route.path)}`">Exit</a>
  </div>
  <main><NuxtPage /></main>
  <VisualEditing v-if="draft?.enabled && draft.studioUrl" :studio-url="draft.studioUrl" />
</template>

<style>
img { max-width: 100%; height: auto; display: block; }
.callout { border-left: 4px solid #047857; padding: 10px 14px; margin: 1.25rem 0; }
.draft-banner { background: #fde68a; color: #111; padding: 8px 16px; text-align: center; }
</style>
```

The exit link is a plain `<a>`, not `<NuxtLink>`, so the browser loads the route and the cookies are cleared.

The `.client.vue` suffix keeps the overlay out of server rendering. After an edit, `refreshNuxtData()` refetches every `useFetch` without a reload. See [Visual editing](../frontend-integration.md#visual-editing).

## Images

The API route returns `imageAttrs()` output: `src`, `srcset`, `width`, `height` and `alt`, with the editor's crop and hotspot. `SepareImage.vue` binds it to an `<img>`. It adds `sizes`, lazy loading, the LQIP as a CSS background and the `data-separe` attribute:

```vue
<!-- app/components/SepareImage.vue -->
<script setup lang="ts">
// A responsive Separe image. The attributes come from imageAttrs() on the
// server (crop, hotspot, srcset); the asset's LQIP is the placeholder while
// the image loads.
const props = withDefaults(defineProps<{
  image: { src: string; srcset: string; width: number; height: number; alt: string }
  sizes?: string
  lqip?: string | null
  eager?: boolean
  /** `data-separe` value, so the overlay can open the image field in the Studio (draft mode). */
  dataSepare?: string | null
}>(), { sizes: '100vw', lqip: null, eager: false, dataSepare: null })
</script>

<template>
  <img
    :src="props.image.src" :srcset="props.image.srcset" :sizes="props.sizes"
    :width="props.image.width" :height="props.image.height" :alt="props.image.alt"
    :loading="props.eager ? 'eager' : 'lazy'" decoding="async"
    :style="props.lqip ? { background: `url(&quot;${props.lqip}&quot;) center / cover no-repeat` } : undefined"
    :data-separe="props.dataSepare ?? undefined"
  >
</template>
```

With `@nuxt/image`, a custom provider can map its `width` modifier to Separe's `w` the same way `separeImageLoader` does. See [Images](../frontend-integration.md#images).

## Portable Text

The post route sends HTML rendered by `toHTML`, and the page outputs it with `v-html`. To render blocks as Vue components, return the raw `body` and use `@portabletext/vue`. See [Portable Text](../frontend-integration.md#portable-text).

## Types

`nuxt typecheck` needs `vue-tsc`:

```bash
npm install -D vue-tsc typescript
```

Add two scripts to `package.json`. `typegen` passes the project, URL and token from the `NUXT_SEPARE_*` variables in `.env`:

```json
{
  "scripts": {
    "typecheck": "nuxt typecheck",
    "typegen": "set -a && . ./.env && set +a && separe typegen --project \"$NUXT_SEPARE_PROJECT_ID\" --url \"$NUXT_SEPARE_URL\" --token \"$NUXT_SEPARE_READ_TOKEN\" --queries 'server/lib/**/*.ts' --out server/lib/separe.types.ts"
  }
}
```

Then generate the types and check the site:

```bash
npm run typegen
npm run typecheck
```

`useFetch` infers each API route's return type, so pages are typed from the generated query types. The data module imports the generated file, so the app's type check sees it. See [TypeScript types](../typescript.md).

## Deployment notes

Build and run the Node server. It reads `PORT` and `HOST`.

```bash
npm run build
node --env-file=.env .output/server/index.mjs
```

- Nitro presets for serverless and edge platforms work with the same code. Prefer the platform's cache there, and purge it from the webhook route.
- `nuxt generate` prerenders the site at build time. Rebuild on publish with a deploy hook, and keep a server-rendered deployment for previews. See [Static sites](static-sites.md).
