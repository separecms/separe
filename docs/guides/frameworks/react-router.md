---
updated: 2026-12-08
---

# React Router and Remix

Connect a site built with React Router's framework mode, the successor of Remix, to Separe. The concepts behind each step are explained once in [Connect any frontend](../frontend-integration.md).

For a site that already runs on this stack, read [Add Separe to an existing website](../../getting-started/existing-website.md) too: the schema in the site's repository, URLs and redirects, the content import and going live.

**How it fits together.** React Router loads data in server `loader` functions. They receive a Web `Request` and may return a `Response`, so the SDK's framework-neutral modules (`separe/live`, `separe/preview`, `separe/webhooks`) work unchanged. This page uses React Router 8 conventions: `app/routes.ts`, generated `Route` types and server middleware.

> [!NOTE]
> There is no React Router example in the repository. The shared modules below are the ones in [Connect any frontend](../frontend-integration.md#the-data-module): the data module and the render module. The route files follow React Router's documented APIs.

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
- [Remix 2](#remix-2)
- [Deployment notes](#deployment-notes)

## Setup

```bash
npx create-react-router@latest my-site
cd my-site
npm install separe @portabletext/react
```

Set the variables in a server-only `.env`, and load it with your server:

```bash
# .env (server-only; load it with your server, e.g. node --env-file=.env)
SEPARE_URL=http://localhost:4400
SEPARE_PROJECT_ID=7cr5wa0e
SEPARE_READ_TOKEN=tsk_...          # content:read, for draft mode
SEPARE_PREVIEW_SECRET=change-me    # Settings › Websites › Draft preview
SEPARE_WEBHOOK_SECRET=...          # the webhook's secret
```

Where each value comes from, and the steps in Separe: [Set up the project for a site](../frontend-integration.md#set-up-the-project-for-a-site).

Never prefix them with `VITE_`. Those are bundled into client code.

## The data module

1. Save [the render module](../frontend-integration.md#the-render-module) (images and Portable Text) as `app/lib/render.ts`.
2. Save the [generic data module](../frontend-integration.md#the-data-module) as `app/lib/separe.server.ts`. It reads `process.env`.
3. In `separe.server.ts`, change the render import to `./render`.
4. Save the queries from [Astro: Fetching](astro.md#fetching) as `app/lib/queries.ts`. They are the same.

The `.server.ts` suffix matters. React Router refuses to bundle `.server` modules into client code, so a mistaken import fails the build instead of leaking the token.

## Fetching

Root middleware decides draft mode once per request and puts it into the router context.

1. Create the context:

   ```ts
   // app/context.ts
   import { createContext } from 'react-router'
   import type { DraftState } from 'separe/preview'

   export const draftContext = createContext<DraftState>({ enabled: false, perspective: 'published' })
   ```

2. Add the middleware and a loader to the root route:

   ```tsx
   // app/root.tsx (excerpt)
   import type { Route } from './+types/root'
   import { draftContext } from './context'
   import { readDraftMode } from 'separe/preview'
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

3. Declare the routes:

   ```ts
   // app/routes.ts
   import { type RouteConfig, index, route } from '@react-router/dev/routes'

   export default [
     index('routes/home.tsx'),
     route('blog/:slug', 'routes/post.tsx'),
     route('api/revalidate', 'routes/api.revalidate.ts'),
     route('api/draft-mode/enable', 'routes/api.draft-mode.enable.ts'),
     route('api/draft-mode/disable', 'routes/api.draft-mode.disable.ts'),
   ] satisfies RouteConfig
   ```

4. A page loader queries through the data module and returns plain data:

   ```tsx
   // app/routes/post.tsx
   import { data } from 'react-router'
   import { stegaClean } from 'separe'
   import type { Route } from './+types/post'
   import { draftContext } from '../context'
   import { load, imageAttrs, cacheTag } from '../lib/separe.server'
   import { POST } from '../lib/queries'
   import { Body } from '../components/Body'

   export async function loader({ params, context }: Route.LoaderArgs) {
     const draft = context.get(draftContext)
     const post = await load(POST, { slug: params.slug, lang: 'en' }, { draft, tags: [cacheTag('type:author')] })
     if (!post) throw data('Post not found', { status: 404 })
     return {
       post,
       image: post.mainImage?.asset
         ? { ...imageAttrs(post.mainImage, { width: 1200, height: 630 }), alt: stegaClean(post.mainImage.alt ?? '') }
         : null,
       seo: { title: stegaClean(post.title), description: stegaClean(post.excerpt ?? '') },
     }
   }

   export function meta({ loaderData }: Route.MetaArgs) {
     return [{ title: loaderData?.seo.title }, { name: 'description', content: loaderData?.seo.description }]
   }

   export default function Post({ loaderData }: Route.ComponentProps) {
     const { post, image } = loaderData
     return (
       <article>
         <h1>{post.title}</h1>
         {image && (
           <img
             {...image}
             sizes="(max-width: 760px) 100vw, 720px"
             style={post.lqip ? { background: `url("${post.lqip}") center / cover` } : undefined}
           />
         )}
         <Body value={post.body} />
       </article>
     )
   }
   ```

## Revalidation on publish

1. Add a resource route (no default export). It receives the webhook:

   ```ts
   // app/routes/api.revalidate.ts
   import type { Route } from './+types/api.revalidate'
   import { readWebhook } from 'separe/webhooks'
   import { cache } from '../lib/separe.server'

   export async function action({ request }: Route.ActionArgs) {
     // Tags are `separe:<projectId>:…`; pinning the project ignores the deliveries' separe-project-id header.
     const hook = await readWebhook(request, {
       secret: process.env.SEPARE_WEBHOOK_SECRET ?? '',
       projectId: process.env.SEPARE_PROJECT_ID,
     })
     if (!hook.ok) return hook.response
     return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
   }
   ```

2. [Create the webhook](../frontend-integration.md#caching-and-revalidation) with this URL and the same secret:

   ```text
   https://www.example.com/api/revalidate
   ```

## Draft preview

1. Add the enable route:

   ```ts
   // app/routes/api.draft-mode.enable.ts
   import type { Route } from './+types/api.draft-mode.enable'
   import { enableDraftMode } from 'separe/preview'

   const enable = (request: Request) => enableDraftMode(request, {
     secret: process.env.SEPARE_PREVIEW_SECRET ?? '',
     projectId: process.env.SEPARE_PROJECT_ID,
     dataset: process.env.SEPARE_DATASET ?? 'production',
   })

   export const loader = ({ request }: Route.LoaderArgs) => enable(request)   // GET ?secret=
   export const action = ({ request }: Route.ActionArgs) => enable(request)   // POST from the Studio
   ```

2. Add the disable route:

   ```ts
   // app/routes/api.draft-mode.disable.ts
   import type { Route } from './+types/api.draft-mode.disable'
   import { disableDraftMode } from 'separe/preview'

   export const loader = ({ request }: Route.LoaderArgs) => disableDraftMode(request)
   export const action = ({ request }: Route.ActionArgs) => disableDraftMode(request)
   ```

3. Set **Settings › Websites › Draft preview** to this URL, with the same secret:

   ```text
   https://www.example.com/api/draft-mode/enable?redirect={path}
   ```

   `{path}` is the document's URL from its type's [URL pattern](../urls-and-routing.md#3-permalinks). Give posts the pattern `/blog/{slug}` in **Settings › Languages & URLs**; without one, a post opens at `/<slug>`. The dashboard's **Connect your website** dialog saves this URL with a new secret.

The disable route is a resource route. Link to it with a plain `<a>` or with `<Link reloadDocument>`. See [how draft mode works](../frontend-integration.md#draft-mode-and-previews).

## Live content

On the server, [live invalidation](../frontend-integration.md#caching-and-revalidation) drops cached queries the moment content changes. In the browser, listen and re-run the loaders ([Live updates](../frontend-integration.md#live-updates)):

```tsx
import { useEffect } from 'react'
import { useRevalidator } from 'react-router'
import { createClient } from 'separe'

// Public values only: published content of a public dataset needs no token. Add the site as a CORS origin.
const browserClient = createClient({
  apiHost: 'https://cms.example.com',
  projectId: '7cr5wa0e',
  dataset: 'production',
})

export function LiveRefresh() {
  const revalidator = useRevalidator()
  useEffect(() => {
    const stream = browserClient.live.events()
    ;(async () => {
      for await (const e of stream) if (e.type === 'change' || e.type === 'restart') revalidator.revalidate()
    })()
    return () => stream.close()
  }, [])
  return null
}
```

## Visual editing

Add the overlay component:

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
      disable = enableVisualEditing({
        studioUrl,
        refresh: () => revalidator.revalidate(),
        navigate: (path) => navigate(path),
      })
    })
    return () => disable?.()
  }, [studioUrl])
  return null
}
```

Then:

- Render it in the root layout when `loaderData.draft.enabled`.
- Clean stega out of `meta`, as in the post route.
- Mark images with a `data-separe` attribute from `createDataAttribute`.

See [Visual editing](../frontend-integration.md#visual-editing).

## Images

`imageAttrs()` returns `src`, `srcset`, `width` and `height` with the editor's crop and hotspot. Spread them onto an `<img>`, as in the post route.

For another size, build the URL in the loader with `urlFor` from the data module:

```ts
const src = urlFor(post.mainImage).width(800).height(450).fit('crop').url()
```

For a `srcset` of your own, call `separeImageLoader({ src, width })` from `separe/image` for each width. See [Images](../frontend-integration.md#images).

## Portable Text

`@portabletext/react` renders Separe's rich text. Map the custom block types:

```tsx
// app/components/Body.tsx
import { PortableText, type PortableTextComponents } from '@portabletext/react'

const components: PortableTextComponents = {
  types: {
    // The loader can add URLs for inline images (urlFor runs on the server only).
    inlineImage: ({ value }) => (value?.url ? (
      <figure>
        <img src={value.url} alt={value.alt ?? ''} />
        {value.caption && <figcaption>{value.caption}</figcaption>}
      </figure>
    ) : null),
    callout: ({ value }) => <aside className={`callout callout-${value.tone}`}>{value.text}</aside>,
  },
}

export function Body({ value }: { value: unknown }) {
  return Array.isArray(value) ? <PortableText value={value} components={components} /> : null
}
```

Or render HTML on the server with `portableText()` from `render.ts`, and output it with `dangerouslySetInnerHTML`. See [Portable Text](../frontend-integration.md#portable-text).

## Types

Generate the types:

```bash
npx separe typegen --queries 'app/lib/**/*.ts' --out app/lib/separe.types.ts
```

`load(POST, …)` then returns `PostResult`. React Router's generated `Route.ComponentProps` carries the loader's return type into the component. See [TypeScript types](../typescript.md).

## Remix 2

Remix 2 loaders and actions have the same shape: `({ request, params })`, a Web `Request` in and a `Response` out. The data module and the resource routes work as shown.

Remix 2 has no middleware. Call `readDraftMode(request, secret)` at the top of each loader instead of reading the router context. Upgrading to React Router is the supported path forward.

## Deployment notes

Build and run on Node, with `react-router-serve` or your own Express or Hono server:

```bash
npx react-router build
npx react-router-serve ./build/server/index.js
```

- On serverless and edge adapters, cache with the platform and purge from the webhook route. `separe/preview` and `separe/webhooks` only need Web Crypto.
- `prerender` in `react-router.config.ts` renders pages at build time. Rebuild on publish with a deploy hook. See [Static sites](static-sites.md).
