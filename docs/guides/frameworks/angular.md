---
updated: 2026-12-13
---

# Angular

Connect an Angular site with server-side rendering (`@angular/ssr`) to Separe. The concepts behind each step are explained once in [Connect any frontend](../frontend-integration.md).

For a site that already runs on this stack, read [Add Separe to an existing website](../../getting-started/existing-website.md) too: the schema in the site's repository, URLs and redirects, the content import and going live.

**How it fits together.** `@angular/ssr` runs an Express server next to the app. Express routes do the Separe work: queries with the server-side token, the webhook and draft mode. Components read those routes with `HttpClient`. During server rendering, Angular's HTTP transfer cache hands the responses to the browser, so hydration does not fetch twice. This page follows Angular 22 conventions: standalone components, and `server.ts` with `AngularNodeAppEngine`.

> [!NOTE]
> There is no Angular example in the repository. The shared modules below are the ones in [Connect any frontend](../frontend-integration.md#the-data-module): the data module and the render module. The Angular files follow Angular's documented APIs.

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
npx @angular/cli@latest new my-site --ssr
cd my-site
npm install separe
```

Render content routes on the server per request, so draft mode and fresh content work:

```ts
// src/app/app.routes.server.ts
import { RenderMode, type ServerRoute } from '@angular/ssr'

export const serverRoutes: ServerRoute[] = [
  { path: '**', renderMode: RenderMode.Server },
]
```

Set the variables in a server-only `.env`, and load it with the Node server:

```bash
# .env (server-only; load it with node --env-file=.env)
SEPARE_URL=http://localhost:4400
SEPARE_PROJECT_ID=7cr5wa0e         # your project id (`separe demo` prints the demo's)
SEPARE_READ_TOKEN=tsk_...          # content:read, for draft mode
SEPARE_PREVIEW_SECRET=change-me    # Settings › Websites › Draft preview
SEPARE_WEBHOOK_SECRET=...          # the webhook's secret
```

Where each value comes from, and the steps in Separe: [Set up the project for a site](../frontend-integration.md#set-up-the-project-for-a-site).

Only the Node server reads them: `process.env` in `server.ts` and the modules it imports. Angular's `environment.ts` files are bundled into the browser. Never put the read token, the preview secret or the webhook secret there.

## The data module

1. Save [the render module](../frontend-integration.md#the-render-module) (images and Portable Text) as `src/server/render.ts`.
2. Save the [generic data module](../frontend-integration.md#the-data-module) as `src/server/separe.ts`.
3. In `separe.ts`, change the render import to `./render`.
4. Save the queries from [Astro: Fetching](astro.md#fetching) as `src/server/queries.ts`. They are the same.
5. If your `tsconfig` enables `noPropertyAccessFromIndexSignature`, write `env['SEPARE_URL']` in `separe.ts`.

Only the Express server imports these modules, never components.

## Fetching

Add the Separe routes to `server.ts` **before** the static files and the Angular handler. Do not add `express.json()` in front of them, because the webhook needs the raw body.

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
    handler(createWebRequestFromNodeRequest(req))
      .then((response) => writeResponseToNodeResponse(response, res))
      .catch(next)
  }
const previewSecret = process.env['SEPARE_PREVIEW_SECRET'] ?? ''
const noStore = (draft: { enabled: boolean }) =>
  (draft.enabled ? { 'Cache-Control': 'private, no-store' } : undefined)

app.get('/api/posts/:slug', web(async (request) => {
  const draft = await readDraftMode(request, previewSecret)
  const slug = new URL(request.url).pathname.split('/').pop()!
  const post = await load(POST, { slug, lang: 'en' }, { draft, tags: [cacheTag('type:author')] })
  if (!post) return Response.json({ error: 'Post not found' }, { status: 404 })
  return Response.json({
    title: post.title,
    author: post.author?.name ?? null,
    image: post.mainImage?.asset
      ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') }
      : null,
    html: portableText(post.body),
    seoTitle: stegaClean(post.title),
  }, { headers: noStore(draft) })
}))

app.get('/api/draft-mode/status', web(async (request) => {
  const draft = await readDraftMode(request, previewSecret)
  return Response.json({ ...draft, studioUrl: draft.enabled ? studioUrl : null }, { headers: noStore(draft) })
}))
```

`createWebRequestFromNodeRequest` and `writeResponseToNodeResponse` from `@angular/ssr/node` turn Express requests into Web `Request`s and back. The SDK's Web `Request` helpers work unchanged.

During server rendering, Angular resolves relative `HttpClient` URLs against the incoming request. It does not forward the visitor's cookies. Forward them to your own API with an interceptor, so draft mode applies to the server-rendered HTML:

```ts
// src/app/forward-cookies.interceptor.ts
import { inject, REQUEST } from '@angular/core'
import type { HttpInterceptorFn } from '@angular/common/http'

export const forwardCookies: HttpInterceptorFn = (req, next) => {
  const cookie = inject(REQUEST, { optional: true })?.headers.get('cookie') // null in the browser
  return next(cookie && req.url.startsWith('/api/') ? req.clone({ setHeaders: { cookie } }) : req)
}
```

Register it in the app config:

```ts
// src/app/app.config.ts (excerpt)
provideHttpClient(withFetch(), withInterceptors([forwardCookies])),
provideClientHydration(withEventReplay()),
```

A component reads the route:

```ts
// src/app/post/post.ts
import { Component, inject } from '@angular/core'
import { HttpClient } from '@angular/common/http'
import { ActivatedRoute } from '@angular/router'
import { Title } from '@angular/platform-browser'
import { toSignal } from '@angular/core/rxjs-interop'
import { switchMap, tap } from 'rxjs'

type Post = {
  title: string
  author: string | null
  image: { src: string; srcset: string; width: number; height: number; alt: string } | null
  html: string
  seoTitle: string
}

@Component({
  selector: 'app-post',
  template: `
    @if (post(); as p) {
      <article>
        <h1>{{ p.title }}</h1>
        @if (p.image; as img) {
          <img
            [src]="img.src" [srcset]="img.srcset" sizes="(max-width: 760px) 100vw, 720px"
            [width]="img.width" [height]="img.height" [alt]="img.alt"
          />
        }
        <div [innerHTML]="p.html"></div>
      </article>
    }
  `,
})
export class PostPage {
  private http = inject(HttpClient)
  private title = inject(Title)
  post = toSignal(inject(ActivatedRoute).paramMap.pipe(
    switchMap((params) => this.http.get<Post>(`/api/posts/${params.get('slug')}`)),
    tap((post) => this.title.setTitle(post.seoTitle)),
  ))
}
```

## Revalidation on publish

1. Add the webhook route:

   ```ts
   // src/server.ts (addition)
   app.post('/api/revalidate', web(async (request) => {
     // Tags are `separe:<projectId>:…`; pinning the project ignores the deliveries' separe-project-id header.
     const hook = await readWebhook(request, {
       secret: process.env['SEPARE_WEBHOOK_SECRET'] ?? '',
       projectId: process.env['SEPARE_PROJECT_ID'],
     })
     if (!hook.ok) return hook.response
     return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
   }))
   ```

2. [Create the webhook](../frontend-integration.md#caching-and-revalidation) with this URL and the same secret:

   ```text
   https://www.example.com/api/revalidate
   ```

## Draft preview

1. Add the draft mode routes:

   ```ts
   // src/server.ts (additions)
   app.all('/api/draft-mode/enable', web((request) => enableDraftMode(request, {
     secret: previewSecret,
     projectId: process.env['SEPARE_PROJECT_ID'],
     dataset: process.env['SEPARE_DATASET'] ?? 'production',
   })))
   app.all('/api/draft-mode/disable', web((request) => disableDraftMode(request)))
   ```

2. Set **Settings › Websites › Draft preview** to this URL, with the same secret:

   ```text
   https://www.example.com/api/draft-mode/enable?redirect={path}
   ```

   `{path}` is the document's URL from its type's [URL pattern](../urls-and-routing.md#3-permalinks). Give posts the pattern `/blog/{slug}` in **Settings › Languages & URLs**; without one, a post opens at `/<slug>`. The dashboard's **Connect your website** dialog saves this URL with a new secret.

Angular's HTTP transfer cache covers the `GET` API calls above. `Cache-Control: private, no-store` keeps browsers and CDNs from storing draft responses. See [how draft mode works](../frontend-integration.md#draft-mode-and-previews).

## Live content

- **On the server**, [live invalidation](../frontend-integration.md#caching-and-revalidation) drops cached queries the moment content changes.
- **In the browser**, start `client.live.events()` in `afterNextRender`, never on the server. Re-fetch the component's data on a change.

See [Live updates](../frontend-integration.md#live-updates).

## Visual editing

Load the overlay in the browser only, in draft mode:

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
        const disable = enableVisualEditing({
          studioUrl: draft.studioUrl,
          refresh: 'reload',
          navigate: (path) => router.navigateByUrl(path),
        })
        destroyRef.onDestroy(disable)
      })
    })
  }
}
```

Add `<app-visual-editing />` to the root component. `[innerHTML]` keeps the invisible stega characters, so Portable Text is annotated too. See [Visual editing](../frontend-integration.md#visual-editing).

## Images

The API route returns `imageAttrs()` output. Bind `src`, `srcset`, `width` and `height` as above.

To use `NgOptimizedImage`, provide a loader that sets Separe's `w` the way `separeImageLoader` does:

```ts
import { IMAGE_LOADER, type ImageLoaderConfig } from '@angular/common'
import { separeImageLoader } from 'separe/image'

export const separeImageProvider = {
  provide: IMAGE_LOADER,
  useValue: (config: ImageLoaderConfig) => separeImageLoader({ src: config.src, width: config.width ?? 1200 }),
}
```

Pass the full URL from `urlFor(...)`, built on the server, as `ngSrc`. See [Images](../frontend-integration.md#images).

## Portable Text

The server renders HTML with `toHTML` (`portableText()` in `render.ts`). The component binds it with `[innerHTML]`, which Angular sanitizes again. A small recursive component over the blocks also works. See [Portable Text](../frontend-integration.md#portable-text).

## Types

Generate the types:

```bash
npx separe typegen --queries 'src/server/**/*.ts' --out src/server/separe.types.ts
```

The data module's `load()` returns the generated result types. Share the shapes your API routes return with the components through a small `types.ts` that both import. See [TypeScript types](../typescript.md).

## Deployment notes

Build, then run the Express server. It listens on `PORT`.

```bash
npx ng build
node --env-file=.env dist/my-site/server/server.mjs
```

- On serverless platforms, use the platform's cache and purge it from the webhook route.
- Routes with `RenderMode.Prerender` are rendered at build time. Rebuild on publish with a deploy hook, and keep `RenderMode.Server` for anything editors preview. See [Static sites](static-sites.md).
