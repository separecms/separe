# React Router and Remix with Separe

Separe has no React Router or Remix package. React Router's framework mode (the successor of Remix) loads data in server `loader` and `action` functions that take a Web `Request` and may return a `Response`, so the framework-neutral entry points (`separe`, `separe/live`, `separe/preview`, `separe/webhooks`, `separe/visual-editing`) work unchanged. There is no React Router example in the Separe repository: the shared modules are the ones in [Connect any frontend](../../../docs/guides/frontend-integration.md#the-data-module) (the data module and the render module), and the route files follow React Router 8's documented APIs. Long-form guide: [React Router and Remix](../../../docs/guides/frameworks/react-router.md).

Jump to:

- [Install and environment](#install-and-environment)
- [The data module](#the-data-module)
- [Middleware and loaders](#middleware-and-loaders)
- [Revalidation on publish](#revalidation-on-publish)
- [Draft preview](#draft-preview)
- [Visual editing and live content](#visual-editing-and-live-content)
- [Images, Portable Text and types](#images-portable-text-and-types)
- [Remix 2](#remix-2)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## Install and environment

```bash
npm install separe @portabletext/react
```

```bash
# .env, server-only (load it with your server, e.g. node --env-file=.env)
SEPARE_URL=https://cms.example.com
SEPARE_PROJECT_ID=7cr5wa0e
SEPARE_READ_TOKEN=tsk_...        # viewer role, for draft mode
SEPARE_PREVIEW_SECRET=...        # Settings > Websites > Draft preview
SEPARE_WEBHOOK_SECRET=...        # the revalidation webhook's secret
```

Never prefix them with `VITE_`: those are bundled into client code.

## The data module

Save [the render module](../../../docs/guides/frontend-integration.md#the-render-module) (images and Portable Text) as `app/lib/render.ts`, and save the generic data module from [Connect any frontend: the data module](../../../docs/guides/frontend-integration.md#the-data-module) as `app/lib/separe.server.ts`. It reads `process.env` and exports `client`, `cache`, `cacheTag`, `load(query, params, { draft, tags })`, `imageAttrs` and `studioUrl`.

The `.server.ts` suffix is the safety net: React Router refuses to bundle `.server` modules into client code, so a mistaken import fails the build instead of leaking the token.

## Middleware and loaders

Root middleware decides draft mode once per request and puts it into the router context:

```ts
// app/context.ts
import { createContext } from 'react-router'
import type { DraftState } from 'separe/preview'
export const draftContext = createContext<DraftState>({ enabled: false, perspective: 'published' })
```

```tsx
// app/root.tsx (excerpt)
import type { Route } from './+types/root'
import { readDraftMode } from 'separe/preview'
import { draftContext } from './context'
import { studioUrl } from './lib/separe.server'

export const middleware: Route.MiddlewareFunction[] = [
  async ({ request, context }, next) => {
    const draft = await readDraftMode(request, process.env.SEPARE_PREVIEW_SECRET ?? '')
    context.set(draftContext, draft)
    const response = await next()
    if (draft.enabled) response.headers.set('Cache-Control', 'private, no-store')
    return response
  },
]

export function loader({ context }: Route.LoaderArgs) {
  const draft = context.get(draftContext)
  return { draft, studioUrl: draft.enabled ? studioUrl : null }
}
```

Page loaders query through the data module and return plain data:

```tsx
// app/routes/post.tsx
import { data } from 'react-router'
import { stegaClean } from 'separe'
import type { Route } from './+types/post'
import { draftContext } from '../context'
import { load, imageAttrs, cacheTag } from '../lib/separe.server'
import { POST } from '../lib/queries'

export async function loader({ params, context }: Route.LoaderArgs) {
  const draft = context.get(draftContext)
  const post = await load(POST, { slug: params.slug, lang: 'en' }, { draft, tags: [cacheTag('type:author')] })
  if (!post) throw data('Post not found', { status: 404 })
  return {
    post,
    image: post.mainImage?.asset ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') } : null,
    seo: { title: stegaClean(post.title), description: stegaClean(post.excerpt ?? '') },
  }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.seo.title }, { name: 'description', content: loaderData?.seo.description }]
}
```

Register the API routes in `app/routes.ts` (`api/revalidate`, `api/draft-mode/enable`, `api/draft-mode/disable`).

## Revalidation on publish

A resource route (no default export) receives the webhook:

```ts
// app/routes/api.revalidate.ts
import type { Route } from './+types/api.revalidate'
import { readWebhook } from 'separe/webhooks'
import { cache } from '../lib/separe.server'

export async function action({ request }: Route.ActionArgs) {
  const hook = await readWebhook(request, { secret: process.env.SEPARE_WEBHOOK_SECRET ?? '', projectId: process.env.SEPARE_PROJECT_ID })
  if (!hook.ok) return hook.response
  return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
}
```

Creating and testing the webhook: [live-and-revalidation](live-and-revalidation.md).

## Draft preview

```ts
// app/routes/api.draft-mode.enable.ts
import type { Route } from './+types/api.draft-mode.enable'
import { enableDraftMode } from 'separe/preview'

const enable = (request: Request) => enableDraftMode(request, {
  secret: process.env.SEPARE_PREVIEW_SECRET ?? '', projectId: process.env.SEPARE_PROJECT_ID, dataset: process.env.SEPARE_DATASET ?? 'production',
})
export const loader = ({ request }: Route.LoaderArgs) => enable(request)  // GET
export const action = ({ request }: Route.ActionArgs) => enable(request)  // POST from the Studio
```

The disable route is the same with `disableDraftMode(request)`. It is a resource route: link to it with a plain `<a>` or `<Link reloadDocument>`. Preview URL: `https://<site>/api/draft-mode/enable?redirect={path}`. Details: [visual-editing](visual-editing.md).

## Visual editing and live content

```tsx
// app/components/VisualEditing.tsx
import { useEffect } from 'react'
import { useNavigate, useRevalidator } from 'react-router'

export function VisualEditing({ studioUrl }: { studioUrl: string }) {
  const revalidator = useRevalidator()
  const navigate = useNavigate()
  useEffect(() => {
    let disable: (() => void) | undefined
    import('separe/visual-editing').then(({ enableVisualEditing }) => {
      disable = enableVisualEditing({ studioUrl, refresh: () => revalidator.revalidate(), navigate: (path) => navigate(path) })
    })
    return () => disable?.()
  }, [studioUrl])
  return null
}
```

Render it in the root layout when `loaderData.draft.enabled`. `revalidator.revalidate()` re-runs the loaders after an edit.

Live content: on a long-running server, `startLive({ client, revalidate: (tags) => cache.invalidate(tags) })` from `separe/live` once per process; in the browser, a component that iterates `client.live.events()` on a public dataset (no token, CORS origin) and calls `revalidator.revalidate()` on `change` or `restart`. See [live-and-revalidation](live-and-revalidation.md).

## Images, Portable Text and types

- Images: spread `imageAttrs()` output onto `<img>` with `sizes`; for other sizes, build `urlFor(image).width(w).height(h).fit('crop').url()` in the loader and `separeImageLoader` per `srcset` width. See [images](images.md).
- Portable Text: `@portabletext/react` with a `components` map, or HTML from `toHTML` on the server with `dangerouslySetInnerHTML`. `urlFor` runs on the server only, so add URLs for inline images in the loader. See [portable-text](portable-text.md).
- Types: `npx separe typegen --queries 'app/lib/**/*.ts' --out app/lib/separe.types.ts`; `load(POST, …)` returns the generated type and `Route.ComponentProps` carries it into the component. See [typegen](typegen.md).

## Remix 2

Remix 2 loaders and actions have the same shape (Web `Request` in, `Response` out), so the data module and resource routes work as shown. Remix 2 has no middleware: call `readDraftMode(request, secret)` at the top of each loader. Upgrading to React Router is the supported path.

## Common mistakes

```ts
// Incorrect: a plain module can be imported by a component and bundled with the token
// app/lib/separe.ts

// Correct: the .server suffix makes a client import a build error
// app/lib/separe.server.ts
```

```ts
// Incorrect: only a loader; the Studio POSTs its token and gets 405
export const loader = ({ request }: Route.LoaderArgs) => enable(request)

// Correct: a loader for GET and an action for POST
export const action = ({ request }: Route.ActionArgs) => enable(request)
```

```tsx
// Incorrect: client-side navigation to a resource route
<Link to="/api/draft-mode/disable">Exit preview</Link>

// Correct
<Link to="/api/draft-mode/disable" reloadDocument>Exit preview</Link>
```

## Checklist

- [ ] Separe code in `*.server.ts` modules; no `VITE_` Separe variables.
- [ ] Root middleware sets `private, no-store` on draft responses.
- [ ] The webhook's test delivery returns 200; the preview check answers `ok`.
- [ ] Serverless or edge adapters cache with the platform and purge from the webhook route; `separe/preview` and `separe/webhooks` only need Web Crypto.
- [ ] `prerender` in `react-router.config.ts` means rebuild on publish ([static-sites](static-sites.md)).
