# Angular with Separe

Separe has no Angular package. Angular with server-side rendering (`@angular/ssr`) runs an Express server next to the app, and that is where Separe belongs: Express routes do the Separe work (queries with the server-side token, the webhook, draft mode) with the framework-neutral entry points, and components read those routes with `HttpClient`. There is no Angular example in the Separe repository: the shared modules are the ones in [Connect any frontend](../../../docs/guides/frontend-integration.md#the-data-module) (the data module and the render module), and the Angular files follow Angular 22's documented APIs. Long-form guide: [Angular](../../../docs/guides/frameworks/angular.md).

Jump to:

- [Choose the setup](#choose-the-setup)
- [Install and environment](#install-and-environment)
- [The data module](#the-data-module)
- [Express routes](#express-routes)
- [Components](#components)
- [Draft preview and visual editing](#draft-preview-and-visual-editing)
- [Live content](#live-content)
- [Images, Portable Text and types](#images-portable-text-and-types)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## Choose the setup

| Site | Setup |
|---|---|
| Previews or frequent publishing | `RenderMode.Server` for content routes, Separe in Express routes, the query cache, a webhook, draft mode |
| Rarely changing content | `RenderMode.Prerender` and a rebuild webhook ([static-sites](static-sites.md)); keep `RenderMode.Server` for anything editors preview |
| A browser-only app (no SSR) | Published reads of a public dataset only, without a token, from a CORS origin; no draft preview |

```ts
// src/app/app.routes.server.ts
import { RenderMode, type ServerRoute } from '@angular/ssr'
export const serverRoutes: ServerRoute[] = [{ path: '**', renderMode: RenderMode.Server }]
```

## Install and environment

```bash
npx @angular/cli@latest new my-site --ssr
npm install separe
```

Separe variables (`SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_DATASET`, `SEPARE_READ_TOKEN`, `SEPARE_PREVIEW_SECRET`, `SEPARE_WEBHOOK_SECRET`) are read by the Node server only, as `process.env['…']` in `server.ts` and the modules it imports. Angular's `environment.ts` files are bundled into the browser: never put a token or secret there.

## The data module

Save [the render module](../../../docs/guides/frontend-integration.md#the-render-module) as `src/server/render.ts` and your queries next to it, and save the generic data module from [Connect any frontend: the data module](../../../docs/guides/frontend-integration.md#the-data-module) as `src/server/separe.ts` (use `env['SEPARE_URL']` when `noPropertyAccessFromIndexSignature` is on). Only `server.ts` imports these modules, never a component.

## Express routes

Add the Separe routes to `server.ts` before the static files and the Angular handler. `createWebRequestFromNodeRequest` and `writeResponseToNodeResponse` from `@angular/ssr/node` convert Express requests to Web `Request`s and back, so the SDK helpers work unchanged:

```ts
// src/server.ts (additions)
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express'
import { createWebRequestFromNodeRequest, writeResponseToNodeResponse } from '@angular/ssr/node'
import { stegaClean } from 'separe'
import { readDraftMode, enableDraftMode, disableDraftMode } from 'separe/preview'
import { readWebhook } from 'separe/webhooks'
import { load, cache, cacheTag, imageAttrs, portableText, studioUrl } from './server/separe'
import { POST } from './server/queries'

const web = (handler: (request: Request) => Promise<Response>) =>
  (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
    handler(createWebRequestFromNodeRequest(req)).then((r) => writeResponseToNodeResponse(r, res)).catch(next)
  }
const previewSecret = process.env['SEPARE_PREVIEW_SECRET'] ?? ''
const noStore = (draft: { enabled: boolean }) => (draft.enabled ? { 'Cache-Control': 'private, no-store' } : undefined)

app.get('/api/posts/:slug', web(async (request) => {
  const draft = await readDraftMode(request, previewSecret)
  const slug = new URL(request.url).pathname.split('/').pop()!
  const post = await load(POST, { slug, lang: 'en' }, { draft, tags: [cacheTag('type:author')] })
  if (!post) return Response.json({ error: 'Post not found' }, { status: 404 })
  return Response.json({
    title: post.title,
    image: post.mainImage?.asset ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') } : null,
    html: portableText(post.body),
    seoTitle: stegaClean(post.title),
  }, { headers: noStore(draft) })
}))

app.post('/api/revalidate', web(async (request) => {
  const hook = await readWebhook(request, { secret: process.env['SEPARE_WEBHOOK_SECRET'] ?? '', projectId: process.env['SEPARE_PROJECT_ID'] })
  if (!hook.ok) return hook.response
  return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
}))

app.all('/api/draft-mode/enable', web((request) => enableDraftMode(request, {
  secret: previewSecret, projectId: process.env['SEPARE_PROJECT_ID'], dataset: process.env['SEPARE_DATASET'] ?? 'production',
})))
app.all('/api/draft-mode/disable', web((request) => disableDraftMode(request)))
app.get('/api/draft-mode/status', web(async (request) => {
  const draft = await readDraftMode(request, previewSecret)
  return Response.json({ ...draft, studioUrl: draft.enabled ? studioUrl : null }, { headers: noStore(draft) })
}))
```

Do not put `express.json()` in front of these routes: the webhook check needs the raw body. Creating and testing the webhook: [live-and-revalidation](live-and-revalidation.md).

## Components

During server rendering, Angular resolves relative `HttpClient` URLs against the incoming request but does not forward the visitor's cookies. Forward them to your own API so draft mode applies to the server-rendered HTML:

```ts
// src/app/forward-cookies.interceptor.ts
import { inject, REQUEST } from '@angular/core'
import type { HttpInterceptorFn } from '@angular/common/http'

export const forwardCookies: HttpInterceptorFn = (req, next) => {
  const cookie = inject(REQUEST, { optional: true })?.headers.get('cookie') // null in the browser
  return next(cookie && req.url.startsWith('/api/') ? req.clone({ setHeaders: { cookie } }) : req)
}
```

```ts
// src/app/app.config.ts (excerpt)
provideHttpClient(withFetch(), withInterceptors([forwardCookies])),
provideClientHydration(withEventReplay()),
```

Components read `/api/posts/:slug` with `HttpClient` (for example `toSignal` over the route's `paramMap`) and set the title from `seoTitle`. The HTTP transfer cache hands the server's responses to the browser, so hydration does not fetch twice.

## Draft preview and visual editing

The preview URL is `https://<site>/api/draft-mode/enable?redirect={path}` in **Settings › Websites › Draft preview**; `app.all` accepts the Studio's POST. Load the overlay in the browser only, in draft mode:

```ts
// src/app/visual-editing.ts
import { Component, afterNextRender, inject, DestroyRef } from '@angular/core'
import { HttpClient } from '@angular/common/http'
import { Router } from '@angular/router'

@Component({ selector: 'app-visual-editing', template: '' })
export class VisualEditing {
  constructor() {
    const http = inject(HttpClient), router = inject(Router), destroyRef = inject(DestroyRef)
    afterNextRender(() => {
      http.get<{ enabled: boolean; studioUrl: string | null }>('/api/draft-mode/status').subscribe(async (draft) => {
        if (!draft.enabled || !draft.studioUrl) return
        const { enableVisualEditing } = await import('separe/visual-editing')
        destroyRef.onDestroy(enableVisualEditing({ studioUrl: draft.studioUrl, refresh: 'reload', navigate: (path) => router.navigateByUrl(path) }))
      })
    })
  }
}
```

Add `<app-visual-editing />` to the root component. `[innerHTML]` keeps the invisible stega characters, so Portable Text is annotated too. Details: [visual-editing](visual-editing.md).

## Live content

Server: `startLive({ client, revalidate: (tags) => cache.invalidate(tags) })` from `separe/live`, once per process. Browser: start `client.live.events()` inside `afterNextRender` (never on the server), on a public dataset from a CORS origin, and refetch the component's data on a change. See [live-and-revalidation](live-and-revalidation.md).

## Images, Portable Text and types

- Images: bind `imageAttrs()` output (`src`, `srcset`, `width`, `height`, `alt`). For `NgOptimizedImage`, provide an `IMAGE_LOADER` that calls `separeImageLoader({ src: config.src, width: config.width ?? 1200 })` and pass the full URL from `urlFor(...)` (built on the server) as `ngSrc`. See [images](images.md).
- Portable Text: HTML from `toHTML` on the server, bound with `[innerHTML]` (Angular sanitizes it again). See [portable-text](portable-text.md).
- Types: `npx separe typegen --queries 'src/server/**/*.ts' --out src/server/separe.types.ts`; share the shapes your API routes return through a small `types.ts`. See [typegen](typegen.md).

## Common mistakes

```ts
// Incorrect: environment.ts ships to the browser
export const environment = { separeReadToken: 'tsk_...' }

// Correct: only server.ts reads it
const token = process.env['SEPARE_READ_TOKEN']
```

```ts
// Incorrect: express.json() consumes the body, the webhook signature check fails
app.use(express.json())

// Correct: no body parser in front of /api/revalidate; readWebhook reads the raw body
```

```ts
// Incorrect: server rendering without the visitor's cookies always renders published content
provideHttpClient(withFetch())

// Correct
provideHttpClient(withFetch(), withInterceptors([forwardCookies]))
```

## Checklist

- [ ] No token or secret in `environment.ts`; Separe modules imported only by `server.ts`.
- [ ] Content routes use `RenderMode.Server`; draft responses are `private, no-store`.
- [ ] Cookies are forwarded to `/api/` during server rendering.
- [ ] The webhook's test delivery returns 200; the preview check answers `ok`.
- [ ] On serverless platforms, the platform's cache is purged from the webhook route ([deployment notes](../../../docs/guides/frameworks/angular.md#deployment-notes)).
