# Astro with Separe

Separe has no Astro integration package (there is no `@sanity/astro` counterpart). An Astro site uses the framework-neutral entry points: the client from `separe`, the query cache from `separe/live`, draft mode from `separe/preview`, the webhook check from `separe/webhooks` and the overlay from `separe/visual-editing`. The long-form guide, [Astro](../../../docs/guides/frameworks/astro.md), has every file of a complete site (Astro 7, `@astrojs/node`).

Jump to:

- [Choose the setup](#choose-the-setup)
- [Install and configure](#install-and-configure)
- [The data module](#the-data-module)
- [Middleware and fetching](#middleware-and-fetching)
- [Revalidation on publish](#revalidation-on-publish)
- [Draft preview](#draft-preview)
- [Visual editing](#visual-editing)
- [Live content](#live-content)
- [Images, Portable Text and types](#images-portable-text-and-types)
- [Static builds](#static-builds)
- [Firewall](#firewall)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## Choose the setup

| Site | Setup |
|---|---|
| Rarely changing content, no previews | `output: 'static'`, query at build time, a webhook to the host's deploy hook ([static-sites](static-sites.md)) |
| Previews or frequent publishing | `output: 'server'` with an adapter, the query cache, a revalidation webhook and draft mode |
| Mostly static, editors preview | Prerender pages, keep the draft-mode routes and previewed pages `export const prerender = false`, or run a separate server-rendered deployment for editors |

## Install and configure

```bash
npx astro add node --yes
npm install separe
```

Declare every Separe variable with `astro:env` as a server secret, so it is read at runtime and never bundled:

```js
// astro.config.mjs
import { defineConfig, envField } from 'astro/config'
import node from '@astrojs/node'

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  security: { checkOrigin: false }, // the Studio POSTs the draft token cross-origin; middleware checks the rest
  env: {
    schema: {
      SEPARE_URL: envField.string({ context: 'server', access: 'secret' }),
      SEPARE_PROJECT_ID: envField.string({ context: 'server', access: 'secret' }),
      SEPARE_DATASET: envField.string({ context: 'server', access: 'secret', default: 'production' }),
      SEPARE_STUDIO_URL: envField.string({ context: 'server', access: 'secret', optional: true }),
      SEPARE_READ_TOKEN: envField.string({ context: 'server', access: 'secret', optional: true }),
      SEPARE_PREVIEW_SECRET: envField.string({ context: 'server', access: 'secret', optional: true }),
      SEPARE_WEBHOOK_SECRET: envField.string({ context: 'server', access: 'secret', optional: true }),
      SEPARE_LIVE_INVALIDATION: envField.boolean({ context: 'server', access: 'secret', default: false }),
    },
  },
})
```

Never use the `PUBLIC_` prefix for Separe values. The read token (viewer role) and both secrets come from a person in the Studio: **Settings › API › Tokens**, **Settings › Websites › Draft preview**, **Settings › API › Webhooks**.

## The data module

Take the short modules from the [Astro guide](../../../docs/guides/frameworks/astro.md#the-data-module) instead of writing them: `src/lib/server/separe.ts` (client, cache, `load()`), `src/lib/queries.ts`, `src/middleware.ts`, `src/env.d.ts` and the components. Save [the render module](../../../docs/guides/frontend-integration.md#the-render-module) as `src/lib/render.ts` (images and Portable Text). The data module is the generic one from [Connect any frontend: the data module](../../../docs/guides/frontend-integration.md#the-data-module), reading `astro:env/server`:

```ts
// src/lib/server/separe.ts (the essentials)
import { createClient } from 'separe'
import { createQueryCache } from 'separe/live'
import type { DraftState } from 'separe/preview'
import { SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_DATASET, SEPARE_READ_TOKEN, SEPARE_STUDIO_URL } from 'astro:env/server'

export const config = { apiHost: SEPARE_URL, projectId: SEPARE_PROJECT_ID, dataset: SEPARE_DATASET }
export const studioUrl = SEPARE_STUDIO_URL ?? SEPARE_URL
export const client = createClient({ ...config, apiVersion: '2026-11-01', useCdn: true, stega: { enabled: true, studioUrl } })
export const cache = createQueryCache({ max: 500 })
export const cacheTag = (rest: string) => `separe:${config.projectId}:${rest}`

export async function load<T>(query: string, params = {}, { draft, tags = [] }: { draft?: DraftState; tags?: string[] } = {}): Promise<T> {
  if (draft?.enabled) {
    // drafts: the Studio's perspective, the read token, never cached
    return client.fetch(query, params, { perspective: draft.perspective, token: SEPARE_READ_TOKEN, stega: { published: true } }) as Promise<T>
  }
  return cache.fetch(client, query, params, { tags }) // published: cached under the response's cacheTags
}
```

Keep it under `src/lib/server/` and import it only from frontmatter, endpoints and middleware.

## Middleware and fetching

Middleware decides draft mode once per request, marks draft responses `private, no-store`, and does the origin check that `checkOrigin: false` turned off:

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

Pages query in their frontmatter and pass `Astro.locals.draft`:

```astro
---
// src/pages/blog/[slug].astro
import { load, cacheTag } from '../../lib/server/separe'
import { POST } from '../../lib/queries'

const { draft } = Astro.locals
// the query dereferences the author: tag the author type too, so an author change refreshes this page
const post = await load(POST, { slug: Astro.params.slug!, lang: 'en' }, { draft, tags: [cacheTag('type:author')] })
if (!post) Astro.response.status = 404
---
```

## Revalidation on publish

```ts
// src/pages/api/revalidate.ts
import type { APIRoute } from 'astro'
import { SEPARE_WEBHOOK_SECRET, SEPARE_PROJECT_ID } from 'astro:env/server'
import { readWebhook } from 'separe/webhooks'
import { cache } from '../../lib/server/separe'

export const POST: APIRoute = async ({ request }) => {
  const hook = await readWebhook(request, { secret: SEPARE_WEBHOOK_SECRET ?? '', projectId: SEPARE_PROJECT_ID })
  if (!hook.ok) return hook.response
  return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
}
```

The webhook itself (URL, events, projection, secret) and its test delivery: [live-and-revalidation](live-and-revalidation.md). The query cache works in production builds; `astro dev` reloads modules and empties it.

Astro's route cache (`Astro.cache.set`) keys entries by URL and ignores cookies, so it would serve published pages to editors in draft mode. Use it only on a deployment without draft mode.

## Draft preview

```ts
// src/pages/api/draft-mode/enable.ts
import type { APIRoute } from 'astro'
import { SEPARE_PREVIEW_SECRET, SEPARE_PROJECT_ID, SEPARE_DATASET } from 'astro:env/server'
import { enableDraftMode } from 'separe/preview'

const enable: APIRoute = ({ request }) =>
  enableDraftMode(request, { secret: SEPARE_PREVIEW_SECRET ?? '', projectId: SEPARE_PROJECT_ID, dataset: SEPARE_DATASET })
export const GET = enable
export const POST = enable
```

`src/pages/api/draft-mode/disable.ts` is the same with `disableDraftMode(request)`. The preview URL in **Settings › Websites › Draft preview** is `https://<site>/api/draft-mode/enable?redirect={path}`. How the token, cookie and perspective work: [visual-editing](visual-editing.md).

## Visual editing

Render the overlay in draft mode only, as a bundled module script in a custom element:

```astro
---
// src/components/VisualEditing.astro
const { studioUrl } = Astro.props
---
<separe-visual-editing data-studio-url={studioUrl}></separe-visual-editing>
<script>
  import { enableVisualEditing } from 'separe/visual-editing'
  class SepareVisualEditing extends HTMLElement {
    disable?: () => void
    connectedCallback() { this.disable = enableVisualEditing({ studioUrl: this.dataset.studioUrl, refresh: 'reload' }) }
    disconnectedCallback() { this.disable?.() }
  }
  customElements.define('separe-visual-editing', SepareVisualEditing)
</script>
```

In the layout: `{draft.enabled && <VisualEditing studioUrl={studioUrl} />}`. Astro has no client router to refresh, so `refresh: 'reload'` reloads the page. `stegaClean()` titles and meta tags; mark images with `createDataAttribute`.

## Live content

On a long-running Node server, start live invalidation once per process (the guide's data module does it on the first published read when `SEPARE_LIVE_INVALIDATION=true`):

```ts
import { startLive } from 'separe/live'
startLive({ client, revalidate: (tags) => cache.invalidate(tags), onError: (err) => console.error(err) })
```

Open pages update only with a client `<script>` that listens with `client.live.events()` (public dataset, no token, the site's origin in CORS) and reloads. Keep the webhook either way: [live-and-revalidation](live-and-revalidation.md).

## Images, Portable Text and types

- Images: `imageAttrs()` from `render.ts` returns `src`, `srcset`, `width` and `height` with the editor's crop and hotspot; spread them onto `<img>` with `alt`, `sizes` and lazy loading. Astro's `<Image />` is not needed: Separe resizes and re-encodes. See [images](images.md).
- Portable Text: `portableText()` from `render.ts` wraps `toHTML` from `separe/portable-text`; output it with `<Fragment set:html={...} />`. For Astro components per block, the community package `astro-portabletext`. See [portable-text](portable-text.md).
- Types: `npx separe typegen --queries 'src/lib/**/*.ts' --out src/lib/separe.types.ts`, then `astro check`. See [typegen](typegen.md).

## Static builds

With `output: 'static'` pages query at build time with the plain client and need `getStaticPaths()`:

```astro
---
import { client } from '../../lib/server/separe'
import { POST } from '../../lib/queries'
export async function getStaticPaths() {
  const slugs = await client.fetch<string[]>(`*[_type == "post" && _lang == "en" && defined(slug.current)].slug.current`)
  return slugs.map((slug) => ({ params: { slug } }))
}
const post = await client.fetch(POST, { slug: Astro.params.slug, lang: 'en' })
---
```

Rebuild on publish with a webhook to the host's deploy hook. Static pages cannot show drafts.

## Firewall

When the project's firewall has website rules (AI crawlers, scrapers, empty user agents, POST rate limits), run them in the site with `createSiteFirewall` from `separe/firewall/site`: it pulls the rule snapshot with the read token, evaluates each request locally, answers `403`/`429` or `null` (continue), and reports counters back. Create it once (the `??=` below), skip prerendering, and pass the framework's client address as `ip`.

```ts
// src/middleware.ts (combine with other middleware through sequence())
import { defineMiddleware } from 'astro:middleware'
import { SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN } from 'astro:env/server'
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export const onRequest = defineMiddleware(async (context, next) => {
  if (context.isPrerendered) return next()
  firewall ??= createSiteFirewall({ apiUrl: SEPARE_URL, projectId: SEPARE_PROJECT_ID, token: SEPARE_READ_TOKEN })
  return (await firewall.check(context.request, { ip: context.clientAddress })) ?? next()
})
```

Changing the rules is a server task (an admin in the Studio, or the `separe-admin` skill). Prerendered pages are not protected: they are files on the host. See [Firewall: other frameworks](../../../docs/self-hosting/firewall.md#other-frameworks).

## Common mistakes

```js
// Incorrect: PUBLIC_ variables are bundled into client code
SEPARE_READ_TOKEN: envField.string({ context: 'client', access: 'public' })

// Correct
SEPARE_READ_TOKEN: envField.string({ context: 'server', access: 'secret', optional: true })
```

```ts
// Incorrect: checkOrigin on blocks the Studio's POST to the draft route with a 403
security: { checkOrigin: true }

// Correct: turn it off and check the origin in middleware, except for the self-verified routes
security: { checkOrigin: false }
```

```ts
// Incorrect: a draft page served from the query cache, or cached by a CDN
const post = await cache.fetch(client, POST, params)

// Correct: load() bypasses the cache in draft mode, middleware sets private, no-store
const post = await load(POST, params, { draft: Astro.locals.draft })
```

## Checklist

- [ ] Every Separe variable is a server secret in `astro:env`; the read token has the viewer role.
- [ ] Middleware sets `Cache-Control: private, no-store` on draft responses and checks origins.
- [ ] The webhook's test delivery returns 200; pages that dereference other types pass their type tags.
- [ ] Draft routes export `GET` and `POST`; the preview check answers `ok`.
- [ ] Several instances or serverless: live invalidation per instance or the platform's cache purged from the webhook route.
- [ ] Deployment notes: [Astro: deployment notes](../../../docs/guides/frameworks/astro.md#deployment-notes).
