# Nuxt with Separe

Separe has no Nuxt module (no `@nuxtjs/sanity` counterpart). In Nuxt, Separe is called from Nitro server routes with the framework-neutral entry points (`separe`, `separe/live`, `separe/preview`, `separe/webhooks`, `separe/visual-editing`), and pages read those routes with `useFetch`. The long-form guide, [Nuxt](../../../docs/guides/frameworks/nuxt.md), has every file of a complete site (Nuxt 4).

Jump to:

- [Choose the setup](#choose-the-setup)
- [Install and runtime config](#install-and-runtime-config)
- [The data module](#the-data-module)
- [Middleware, API routes and pages](#middleware-api-routes-and-pages)
- [Revalidation on publish](#revalidation-on-publish)
- [Draft preview](#draft-preview)
- [Visual editing](#visual-editing)
- [Live content](#live-content)
- [Images, Portable Text and types](#images-portable-text-and-types)
- [Firewall](#firewall)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## Choose the setup

| Site | Setup |
|---|---|
| Previews or frequent publishing | Server-rendered Nuxt, Separe only in `server/`, the query cache, a revalidation webhook, draft mode |
| Rarely changing content | `nuxt generate` at build time and a rebuild webhook ([static-sites](static-sites.md)); keep a server-rendered deployment for previews |
| `routeRules` with `swr` or `isr` | Page caches keyed by URL: purge them from the webhook route too, and never serve them in draft mode |

Never query Separe from components or composables with the client: `useFetch` your own `/api/...` routes, which run on the server.

## Install and runtime config

```bash
npm install separe
```

Keep every Separe setting in server-only runtime config; Nuxt overrides each key at runtime from `NUXT_SEPARE_<NAME>`:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  runtimeConfig: {
    separe: {
      url: 'http://localhost:4400',
      projectId: '',
      dataset: 'production',
      studioUrl: '',
      readToken: '',      // viewer role; draft mode on the server only
      previewSecret: '',  // Settings > Websites > Draft preview
      webhookSecret: '',  // the revalidation webhook's secret
      liveInvalidation: false,
    },
  },
})
```

```bash
# .env
NUXT_SEPARE_URL=https://cms.example.com
NUXT_SEPARE_PROJECT_ID=7cr5wa0e
NUXT_SEPARE_READ_TOKEN=tsk_...
NUXT_SEPARE_PREVIEW_SECRET=...
NUXT_SEPARE_WEBHOOK_SECRET=...
```

Nothing Separe-related goes under `runtimeConfig.public`, which reaches the browser. The token and secrets come from a person in the Studio.

## The data module

Save [the render module](../../../docs/guides/frontend-integration.md#the-render-module) as `server/lib/render.ts` (images and Portable Text), and take the data module from the [Nuxt guide](../../../docs/guides/frameworks/nuxt.md#the-data-module). It is the generic module from [Connect any frontend: the data module](../../../docs/guides/frontend-integration.md#the-data-module), except that runtime config exists only while the server runs, so the client is created on first use:

```ts
// server/lib/separe.ts (the essentials)
import { createClient, type SepareClient } from 'separe'
import { createQueryCache } from 'separe/live'
import type { DraftState } from 'separe/preview'

export const cache = createQueryCache({ max: 500 })
export const cacheTag = (rest: string) => `separe:${useRuntimeConfig().separe.projectId}:${rest}`

let client: SepareClient | null = null
export function separe() {
  if (client) return client
  const { url, projectId, dataset, studioUrl } = useRuntimeConfig().separe
  client = createClient({ apiHost: url, projectId, dataset, apiVersion: '2026-11-01', useCdn: true, stega: { enabled: true, studioUrl: studioUrl || url } })
  return client
}

export async function load<T>(query: string, params = {}, { draft, tags = [] }: { draft?: DraftState; tags?: string[] } = {}): Promise<T> {
  if (draft?.enabled) {
    const { readToken } = useRuntimeConfig().separe
    return separe().fetch(query, params, { perspective: draft.perspective, token: readToken, stega: { published: true } }) as Promise<T>
  }
  return cache.fetch(separe(), query, params, { tags })
}
```

## Middleware, API routes and pages

```ts
// server/middleware/draft-mode.ts
import { readDraftMode } from 'separe/preview'

export default defineEventHandler(async (event) => {
  event.context.draft = await readDraftMode(event, useRuntimeConfig(event).separe.previewSecret)
  if (event.context.draft.enabled) setResponseHeader(event, 'Cache-Control', 'private, no-store')
})

declare module 'h3' {
  interface H3EventContext { draft: import('separe/preview').DraftState }
}
```

`readDraftMode` only reads the `Cookie` header, so it takes the h3 event directly. An API route queries and returns what the page renders:

```ts
// server/api/posts/[slug].get.ts
import { stegaClean } from 'separe'
import { load, cacheTag } from '../../lib/separe'
import { POST } from '../../lib/queries'

export default defineEventHandler(async (event) => {
  const post = await load(POST, { slug: getRouterParam(event, 'slug'), lang: 'en' }, { draft: event.context.draft, tags: [cacheTag('type:author')] })
  if (!post) throw createError({ statusCode: 404, statusMessage: 'Post not found' })
  return { title: post.title, body: post.body, seo: { title: stegaClean(post.title) } }
})
```

```vue
<!-- app/pages/blog/[slug].vue -->
<script setup lang="ts">
const route = useRoute()
const { data: post } = await useFetch(`/api/posts/${route.params.slug}`)
useHead(() => ({ title: post.value?.seo.title }))
</script>
```

During server rendering `useFetch` calls the route in-process and forwards the request's cookies, so draft mode applies to the first render and to client-side navigation.

## Revalidation on publish

```ts
// server/api/revalidate.post.ts
import { readWebhook } from 'separe/webhooks'
import { cache } from '../lib/separe'

export default defineEventHandler(async (event) => {
  const { webhookSecret, projectId } = useRuntimeConfig(event).separe
  const hook = await readWebhook(toWebRequest(event), { secret: webhookSecret, projectId })
  if (!hook.ok) return hook.response
  return { revalidated: hook.tags, dropped: cache.invalidate(hook.tags) }
})
```

`toWebRequest(event)` hands `readWebhook` a Web `Request` with the raw body; never read the body with `readBody` first. Creating and testing the webhook: [live-and-revalidation](live-and-revalidation.md).

## Draft preview

```ts
// server/api/draft-mode/enable.ts (GET and POST)
import { enableDraftMode } from 'separe/preview'

export default defineEventHandler((event) => {
  const { previewSecret, projectId, dataset } = useRuntimeConfig(event).separe
  return enableDraftMode(toWebRequest(event), { secret: previewSecret, projectId, dataset })
})
```

`server/api/draft-mode/disable.ts` returns `disableDraftMode(toWebRequest(event))`; h3 sends the returned `Response` (redirect and cookie) as it is. A tiny `server/api/draft-mode/status.get.ts` returning `event.context.draft` plus the Studio URL lets the app know it is in draft mode. Preview URL: `https://<site>/api/draft-mode/enable?redirect={path}`. Details: [visual-editing](visual-editing.md).

## Visual editing

```vue
<!-- app/components/VisualEditing.client.vue -->
<script setup lang="ts">
const props = defineProps<{ studioUrl: string }>()
let disable: (() => void) | undefined
onMounted(async () => {
  const { enableVisualEditing } = await import('separe/visual-editing')
  disable = enableVisualEditing({ studioUrl: props.studioUrl, refresh: () => refreshNuxtData(), navigate: (path) => navigateTo(path) })
})
onBeforeUnmount(() => disable?.())
</script>
<template><span hidden /></template>
```

```vue
<!-- app/app.vue -->
<script setup lang="ts">
const { data: draft } = await useFetch('/api/draft-mode/status')
</script>
<template>
  <NuxtPage />
  <VisualEditing v-if="draft?.enabled && draft.studioUrl" :studio-url="draft.studioUrl" />
</template>
```

The `.client.vue` suffix keeps the overlay out of server rendering; `refreshNuxtData()` refetches every `useFetch` after an edit without a reload.

## Live content

Server: `startLive({ client: separe(), revalidate: (tags) => cache.invalidate(tags) })` from `separe/live` once per long-running process (the guide's data module gates it with `NUXT_SEPARE_LIVE_INVALIDATION=true`). Browser: `client.live.events()` on a public dataset (no token, CORS origin), then `refreshNuxtData()`. See [live-and-revalidation](live-and-revalidation.md).

## Images, Portable Text and types

- Images: API routes return `imageAttrs()` output with the editor's crop and hotspot; `SepareImage.vue` from the [Nuxt guide](../../../docs/guides/frameworks/nuxt.md#images) binds it to `<img>`. With `@nuxt/image`, write a custom provider that maps `width` to Separe's `w` the way `separeImageLoader` does. See [images](images.md).
- Portable Text: return HTML from `toHTML` and output it with `v-html`, or return the raw `body` and render with `@portabletext/vue`. See [portable-text](portable-text.md).
- Types: `npx separe typegen --queries 'server/lib/**/*.ts' --out server/lib/separe.types.ts`; the data module imports the generated file, and `useFetch` infers each API route's return type. See [typegen](typegen.md).

## Firewall

When the project's firewall has website rules (AI crawlers, scrapers, empty user agents, POST rate limits), run them in the site with `createSiteFirewall` from `separe/firewall/site`: it pulls the rule snapshot with the read token, evaluates each request locally, answers `403`/`429` or `null` (continue), and reports counters back. Create it once (the `??=` below), skip prerendering, and pass the framework's client address as `ip`.

```ts
// server/middleware/firewall.ts
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export default defineEventHandler(async (event) => {
  const { url, projectId, readToken } = useRuntimeConfig(event).separe
  firewall ??= createSiteFirewall({ apiUrl: url, projectId, token: readToken })
  const blocked = await firewall.check(toWebRequest(event), { ip: getRequestIP(event, { xForwardedFor: true }) })
  if (blocked) return blocked // nothing returned: the request continues
})
```

Keep `xForwardedFor: true` only behind a proxy that sets the header (Vercel, Netlify, nginx).

Changing the rules is a server task (an admin in the Studio, or the `separe-admin` skill). Prerendered pages are not protected: they are files on the host. See [Firewall: other frameworks](../../../docs/self-hosting/firewall.md#other-frameworks).

## Common mistakes

```ts
// Incorrect: runtimeConfig.public is sent to the browser
runtimeConfig: { public: { separeReadToken: '' } }

// Correct
runtimeConfig: { separe: { readToken: '' } }
```

```ts
// Incorrect: the client is created at import time, before runtime config exists
const client = createClient({ apiHost: useRuntimeConfig().separe.url /* ... */ })

// Correct: create it on first use inside a handler (separe() above)
```

```ts
// Incorrect: readBody consumes and parses the body, the signature check fails
const body = await readBody(event)

// Correct
const hook = await readWebhook(toWebRequest(event), { secret: webhookSecret, projectId })
```

## Checklist

- [ ] All Separe values in private `runtimeConfig.separe`, set from `NUXT_SEPARE_*` at runtime.
- [ ] Server middleware marks draft responses `private, no-store`; `routeRules` page caches are purged from the webhook route and skipped in draft mode.
- [ ] The webhook's test delivery returns 200; the preview check answers `ok`.
- [ ] On serverless or edge presets, the platform's cache replaces the in-process cache ([deployment notes](../../../docs/guides/frameworks/nuxt.md#deployment-notes)).
