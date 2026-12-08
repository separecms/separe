---
updated: 2026-12-08
---

# Framework guides

Pick the guide for your frontend stack. Each one holds the full code of a site with the same pieces: data, revalidation, draft preview, live content, visual editing, images and types.

- New to Separe: start with the [Quick start](../../getting-started/quick-start.md) (Next.js).
- The site already runs: read [Add Separe to an existing website](../../getting-started/existing-website.md) first.
- The shared concepts are explained once in [Connect any frontend](../frontend-integration.md).

Separe works with any frontend. Content is plain HTTPS and JSON, and images come from a CDN. Webhooks, draft mode and visual editing rely only on web standards.

| Stack | Guide | Rendering |
|---|---|---|
| Next.js (App Router) | [Next.js](nextjs.md) | Server components, cache tags; ready-made helpers in `separe/next` |
| Astro | [Astro](astro.md) | Server rendering or static builds |
| SvelteKit | [SvelteKit](sveltekit.md) | Server `load` functions |
| Nuxt (Vue) | [Nuxt](nuxt.md) | Nitro server routes and `useFetch` |
| React Router, Remix | [React Router and Remix](react-router.md) | Server loaders and middleware |
| Angular | [Angular](angular.md) | `@angular/ssr` with Express routes |
| Eleventy, Hugo, Jekyll, plain HTML | [Static sites and plain JavaScript](static-sites.md) | Build time; rebuild on publish |
| Swift, Kotlin, PHP, Python, any language | [Mobile apps and other languages](other-languages.md) | HTTP API |

You can follow a guide without a checkout of the repository. The tested reference site is the Next.js example, [`examples/next-site`](../../../examples/next-site). Like the guides' code, it queries the demo project that `npm run seed` creates.

## Choosing a setup

- **Content changes a few times a day, no previews**: a static build with a rebuild webhook ([Static sites](static-sites.md)).
- **Editors preview drafts, or content changes often**: server rendering with the query cache, webhook revalidation and draft mode. Prerender what rarely changes and keep the rest on the server.
- **A single-page app**: anonymous, published reads from a public dataset with a CORS origin, refreshed by the live stream. There is no draft preview without a server.
- **Edge runtimes**: `fetch` and Web Crypto cover queries, webhooks and draft mode. Use the platform's cache instead of an in-memory one.

## Which features need a server

Each item says what the feature needs, and whether it works in a static build with no server runtime.

- **Published content.** Needs the query API, and a public dataset or a read token on the server. Static build: yes, query at build time. A private dataset can only be rendered on a server or at build time.
- **Images.** Needs the image CDN (public for public datasets). Static build: yes.
- **Updates on publish.** Needs a webhook to a route that clears your cache (SSR), or to your host's deploy hook (static). Static build: yes, as a rebuild.
- **Draft preview.** Needs a server route for draft mode, a read token on the server and the project's preview secret. Static build: no. It needs SSR, or a separate preview deployment.
- **Visual editing.** Needs draft preview, stega in the client and the overlay in the browser. Static build: no, same as draft preview.
- **Live updates for visitors.** Needs a CORS origin for the site. The browser connects to Separe. Static build: yes, the browser refetches or reloads.
- **Live cache invalidation.** Needs a long-running server process that keeps one stream open. Static build: no.
- **Forms.** Needs a server route with a write-only token ([Forms](../forms.md)). Static build: no.
- **Generated types.** Needs `separe typegen` at development time. Static build: yes.

## The same pieces everywhere

Every guide has the same sections, so you can compare stacks or port a site:

- **The data module** (shared code: `createQueryCache` from `separe/live`): [The data module](../frontend-integration.md#the-data-module)
- **Revalidation on publish** (shared code: `readWebhook` from `separe/webhooks`): [Caching and revalidation](../frontend-integration.md#caching-and-revalidation)
- **Draft preview** (shared code: `separe/preview`): [Draft mode](../frontend-integration.md#draft-mode-and-previews)
- **Live content** (shared code: `startLive` from `separe/live`): [Live updates](../frontend-integration.md#live-updates)
- **Visual editing** (shared code: `separe/visual-editing`): [Visual editing](../frontend-integration.md#visual-editing)
- **Images and Portable Text** (shared code: [`render.ts`](../frontend-integration.md#the-render-module)): [Images](../frontend-integration.md#images), [Portable Text](../frontend-integration.md#portable-text)
- **Types** (shared code: `separe typegen` with `defineQuery()`): [TypeScript types](../typescript.md)

`render.ts`, [the render module](../frontend-integration.md#the-render-module), is the one file the Astro, SvelteKit, Nuxt, React Router and Angular guides share.

## Skills for agents

Agents building a site can install the `separe-best-practices` skill. Its framework references follow these guides.

```bash
npx separe skills install separe-best-practices
```

See [Agent skills](../../getting-started/connect-an-agent.md#4-install-the-skills).
