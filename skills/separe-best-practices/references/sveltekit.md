# SvelteKit with Separe

Separe has no SvelteKit package (no `@sanity/svelte-loader` counterpart). A SvelteKit site reads Separe in server `load` functions with the framework-neutral entry points: `separe`, `separe/live`, `separe/preview`, `separe/webhooks` and `separe/visual-editing`. The read token stays in server-only modules and pages hydrate with plain data. The long-form guide, [SvelteKit](../../../docs/guides/frameworks/sveltekit.md), has every file of a complete site (SvelteKit 3, `@sveltejs/adapter-node`).

Jump to:

- [Choose the setup](#choose-the-setup)
- [Install and configure](#install-and-configure)
- [The data module](#the-data-module)
- [Hooks and load functions](#hooks-and-load-functions)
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
| Previews or frequent publishing | Server `load` functions (`+page.server.ts`), the query cache, a revalidation webhook, draft mode |
| Rarely changing content | `export const prerender = true`, query at build time, rebuild on publish ([static-sites](static-sites.md)); prerendered pages cannot show drafts |
| Serverless adapters | The same code, with the platform's cache purged from the webhook route instead of the in-process cache |

Query Separe only in `+page.server.ts`, `+layout.server.ts`, `+server.ts` and `hooks.server.ts`. A universal `+page.ts` load also runs in the browser.

## Install and configure

```bash
npm install separe
```

Trust the CMS origin for SvelteKit's CSRF check: the Studio POSTs its draft-mode token as a form from there.

```ts
// vite.config.ts
import adapter from '@sveltejs/adapter-node'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'SEPARE_')
  return {
    plugins: [sveltekit({
      adapter: adapter(),
      // read at build time: build with the production SEPARE_URL
      csrf: { trustedOrigins: [new URL(env.SEPARE_STUDIO_URL || env.SEPARE_URL || 'http://localhost:4400').origin] },
    })],
  }
})
```

Declare the variables in `src/env.ts` with `defineEnvVars` and import them from `$app/env/private`, which SvelteKit never lets into browser code (see `src/env.ts` in the [SvelteKit guide](../../../docs/guides/frameworks/sveltekit.md#setup)). Never use `PUBLIC_` or `VITE_` prefixes for Separe values. The read token (viewer role), preview secret and webhook secret come from a person in the Studio.

## The data module

Take the modules from the [SvelteKit guide](../../../docs/guides/frameworks/sveltekit.md#the-data-module): `src/lib/server/separe.ts` (client, cache, `load()`), `src/lib/queries.ts`, `src/lib/components/SepareImage.svelte`, `src/app.d.ts` and `src/hooks.server.ts`. Save [the render module](../../../docs/guides/frontend-integration.md#the-render-module) as `src/lib/render.ts`. The data module is the generic one from [Connect any frontend: the data module](../../../docs/guides/frontend-integration.md#the-data-module) with one different import:

```ts
// src/lib/server/separe.ts (top)
import { SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_DATASET, SEPARE_READ_TOKEN, SEPARE_STUDIO_URL } from '$app/env/private'
```

Files under `src/lib/server/` can only be imported by server code, so a wrong import fails the build instead of leaking the token. SvelteKit 3 projects import `src/lib` through the `#lib` subpath import with the `.ts` extension.

## Hooks and load functions

```ts
// src/hooks.server.ts
import type { Handle } from '@sveltejs/kit/hooks'
import { SEPARE_PREVIEW_SECRET } from '$app/env/private'
import { readDraftMode } from 'separe/preview'

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.draft = await readDraftMode(event.request, SEPARE_PREVIEW_SECRET)
  const response = await resolve(event)
  if (event.locals.draft.enabled) response.headers.set('Cache-Control', 'private, no-store')
  return response
}
```

Declare `draft: DraftState` (from `separe/preview`) on `App.Locals` in `src/app.d.ts`. Load functions query, then return plain data; image attributes and Portable Text HTML are computed on the server, so the browser bundle holds no Separe code:

```ts
// src/routes/blog/[slug]/+page.server.ts
import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { stegaClean } from 'separe'
import { load as query, imageAttrs, portableText, cacheTag } from '#lib/server/separe.ts'
import { POST } from '#lib/queries.ts'

export const load: PageServerLoad = async ({ params, locals }) => {
  const post = await query(POST, { slug: params.slug, lang: 'en' }, { draft: locals.draft, tags: [cacheTag('type:author')] })
  if (!post) error(404, 'Post not found')
  return {
    post: {
      title: post.title,
      image: post.mainImage?.asset ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') } : null,
      html: portableText(post.body),
    },
    seo: { title: stegaClean(post.title), description: stegaClean(post.excerpt ?? '') },
  }
}
```

## Revalidation on publish

```ts
// src/routes/api/revalidate/+server.ts
import type { RequestHandler } from './$types'
import { SEPARE_WEBHOOK_SECRET, SEPARE_PROJECT_ID } from '$app/env/private'
import { readWebhook } from 'separe/webhooks'
import { cache } from '#lib/server/separe.ts'

export const POST: RequestHandler = async ({ request }) => {
  const hook = await readWebhook(request, { secret: SEPARE_WEBHOOK_SECRET, projectId: SEPARE_PROJECT_ID })
  if (!hook.ok) return hook.response
  return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
}
```

Deliveries are JSON, which the CSRF check does not block. Creating and testing the webhook: [live-and-revalidation](live-and-revalidation.md).

## Draft preview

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

The disable route is the same with `disableDraftMode(request)`. Link to it with `data-sveltekit-reload`, so the browser leaves the client router and the cookie is cleared. Preview URL: `https://<site>/api/draft-mode/enable?redirect={path}` in **Settings › Websites › Draft preview**. Details: [visual-editing](visual-editing.md).

## Visual editing

The root layout passes draft state from the server and loads the overlay in the browser, in draft mode only:

```ts
// src/routes/+layout.server.ts
import type { LayoutServerLoad } from './$types'
import { studioUrl } from '#lib/server/separe.ts'
export const load: LayoutServerLoad = ({ locals }) => ({ draft: locals.draft, studioUrl: locals.draft.enabled ? studioUrl : null })
```

```svelte
<!-- src/routes/+layout.svelte -->
<script lang="ts">
  import { onMount } from 'svelte'
  import { goto, invalidateAll } from '$app/navigation'
  let { data, children } = $props()
  onMount(() => {
    if (!data.draft.enabled || !data.studioUrl) return
    let disable: (() => void) | undefined
    import('separe/visual-editing').then(({ enableVisualEditing }) => {
      disable = enableVisualEditing({ studioUrl: data.studioUrl!, refresh: () => invalidateAll(), navigate: (path) => goto(path) })
    })
    return () => disable?.()
  })
</script>
{@render children()}
```

`invalidateAll()` re-runs the server load functions after an edit without a reload; the dynamic import keeps the overlay out of the visitors' bundle.

## Live content

- Server: on a long-running Node server, `startLive({ client, revalidate: (tags) => cache.invalidate(tags) })` from `separe/live`, once per process.
- Browser: `client.live.events({ tags: [...] })` on a public dataset (no token, the site's origin in CORS), then `invalidateAll()` on `change` or `restart`. Pair it with server-side invalidation, or the load functions read the old cached result.

See [live-and-revalidation](live-and-revalidation.md).

## Images, Portable Text and types

- Images: load functions return `imageAttrs()` output (`src`, `srcset`, `width`, `height`, `alt`); `SepareImage.svelte` spreads it onto `<img>` with `sizes`, lazy loading, the LQIP background and `data-separe`. See [images](images.md).
- Portable Text: render HTML on the server with `toHTML` (through `portableText()`) and output `{@html post.html}`, or return the raw `body` and use `@portabletext/svelte`. See [portable-text](portable-text.md).
- Types: `npx separe typegen --queries 'src/lib/**/*.ts' --out src/lib/separe.types.ts`, then `svelte-check`; `PageProps` carries the generated result types into the page. See [typegen](typegen.md).

## Firewall

When the project's firewall has website rules (AI crawlers, scrapers, empty user agents, POST rate limits), run them in the site with `createSiteFirewall` from `separe/firewall/site`: it pulls the rule snapshot with the read token, evaluates each request locally, answers `403`/`429` or `null` (continue), and reports counters back. Create it once (the `??=` below), skip prerendering, and pass the framework's client address as `ip`.

```ts
// src/hooks.server.ts (combine with the draft-mode hook through sequence())
import type { Handle } from '@sveltejs/kit/hooks'
import { building } from '$app/env'
import { SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN } from '$app/env/private'
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export const firewallHandle: Handle = async ({ event, resolve }) => {
  if (building) return resolve(event)
  firewall ??= createSiteFirewall({ apiUrl: SEPARE_URL, projectId: SEPARE_PROJECT_ID, token: SEPARE_READ_TOKEN })
  return (await firewall.check(event.request, { ip: event.getClientAddress() })) ?? resolve(event)
}
```

Changing the rules is a server task (an admin in the Studio, or the `separe-admin` skill). Prerendered pages are not protected: they are files on the host. See [Firewall: other frameworks](../../../docs/self-hosting/firewall.md#other-frameworks).

## Common mistakes

```ts
// Incorrect: a universal load (+page.ts) runs in the browser, so the token would ship
import { SEPARE_READ_TOKEN } from '$env/static/public'

// Correct: +page.server.ts and $app/env/private
import { SEPARE_READ_TOKEN } from '$app/env/private'
```

```ts
// Incorrect: the CMS origin is missing, the Studio's draft-mode POST gets 403
csrf: { trustedOrigins: [] }

// Correct (read at build time)
csrf: { trustedOrigins: [new URL(env.SEPARE_URL).origin] }
```

```svelte
<!-- Incorrect: client-side navigation keeps the draft cookie -->
<a href="/api/draft-mode/disable">Exit preview</a>

<!-- Correct -->
<a href="/api/draft-mode/disable" data-sveltekit-reload>Exit preview</a>
```

## Checklist

- [ ] Separe variables come from `$app/env/private`; Separe code lives under `src/lib/server/`.
- [ ] `csrf.trustedOrigins` holds the production CMS origin at build time.
- [ ] `hooks.server.ts` marks draft responses `private, no-store`.
- [ ] The webhook's test delivery returns 200; the preview check answers `ok`.
- [ ] Behind a proxy, adapter-node's `PROTOCOL_HEADER` and `HOST_HEADER` are set, so draft cookies get the `Secure` flag ([deployment notes](../../../docs/guides/frameworks/sveltekit.md#deployment-notes)).
