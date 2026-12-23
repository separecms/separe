---
updated: 2026-12-23
---

# Connect any frontend

This page explains, once and for every framework, how a website reads Separe content: caching and revalidation, draft mode, live updates, visual editing, images and Portable Text. Separe is a headless CMS, so everything a website needs is plain HTTPS and JSON.

For the code of your stack, read the [framework guides](frameworks/README.md). They link back here. To add Separe to a site that already runs, one section at a time, read [Add Separe to an existing website](../getting-started/existing-website.md).

**On this page**

- [How a site talks to Separe](#how-a-site-talks-to-separe)
- [Install the SDK](#install-the-sdk)
- [Read content](#read-content)
- [Tokens and CORS](#tokens-and-cors)
- [Set up the project for a site](#set-up-the-project-for-a-site)
- [The data module](#the-data-module)
- [The render module](#the-render-module)
- [Caching and revalidation](#caching-and-revalidation)
- [Draft mode and previews](#draft-mode-and-previews)
  - [Check a page as a visitor](#check-a-page-as-a-visitor)
- [Live updates](#live-updates)
- [Visual editing](#visual-editing)
- [Images](#images)
- [Portable Text](#portable-text)
- [Languages, URLs and sites](#languages-urls-and-sites)
- [Security checklist](#security-checklist)

## How a site talks to Separe

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Site server (SSR, build or API)
  participant T as Separe
  B->>S: GET /blog/hello-world
  S->>T: GET /p/:project/v1/data/query/production (GROQ-lite)
  T-->>S: { result, cacheTags }
  S-->>B: HTML (images point at Separe's image CDN)
  Note over T: an editor publishes
  T-->>S: POST /api/revalidate (signed webhook)
  S->>S: drop cached queries with those cache tags
```

A site uses three contracts:

- **Query API**: all reads, including pages, lists, navigation, drafts and releases.

  ```http
  GET /p/:projectId/v1/data/query/:dataset
  POST /p/:projectId/v1/data/query/:dataset
  ```

- **Webhooks**: Separe POSTs to your site, signed with `separe-signature`, to refresh caches or start a rebuild when content is published.
- **Image CDN**: resized, cropped and re-encoded images.

  ```http
  GET /images/:projectId/:dataset/<file>?w=&h=&fit=…
  ```

The [live content stream](live-content.md), the [route resolver](urls-and-routing.md#6-resolving-urls) and [draft mode](#draft-mode-and-previews) are optional additions. [Framework guides](frameworks/README.md#which-features-need-a-server) lists which features need a server runtime. Every route is in the [HTTP API reference](../reference/http-api.md).

## Install the SDK

```bash
npm install separe
```

`separe` is the JavaScript SDK. It has zero dependencies and uses only `fetch` and Web Crypto, so it runs in Node, Deno, Bun, browsers and edge runtimes. It ships as plain JavaScript with TypeScript types. No bundler or framework needs to compile it, so there is no `transpilePackages`.

The same package has the `separe` CLI for the website side ([CLI](../reference/cli.md#the-separe-command)):

```bash
npx separe typegen
npx separe schema deploy
```

The subpaths group the helpers ([entry points](../reference/sdk.md#entry-points)):

- **`separe`**: the client, `defineQuery`, `stegaClean` and `createDataAttribute`.
- **`separe/webhooks`**: webhook verification.
- **`separe/preview`**: draft mode.
- **`separe/live`**: the query cache and live invalidation.
- **`separe/image`**: image URLs.
- **`separe/portable-text`**: rich text rendering.
- **`separe/visual-editing`**: the overlay, for the browser.
- **`separe/next/*`**: for Next.js only.

`separe/webhooks`, `/preview` and `/live` take a Web `Request`, return a `Response` and import no framework. Vite-based builds (Astro, SvelteKit, Nuxt, React Router) and edge runtimes load them.

Other languages use the HTTP API directly. See [Mobile apps and other languages](frameworks/other-languages.md). Every export is in the [SDK reference](../reference/sdk.md).

## Read content

```ts
import { createClient } from 'separe'

export const client = createClient({
  apiHost: 'https://cms.example.com',
  projectId: '7cr5wa0e',
  dataset: 'production',
  apiVersion: '2026-11-01',
  useCdn: true,          // published GET queries may be cached by HTTP caches
})

const posts = await client.fetch(`*[_type == "post" && _lang == $lang] | order(publishedAt desc)[0...10]{
  _id, title, "slug": slug.current, publishedAt
}`, { lang: 'en' })
```

When the server has [project hosts](../self-hosting/project-hosts.md) on, the project's API also has its own host, like Sanity's `<projectId>.api.sanity.io`. Settings › API › API address shows it. Use it the way `@sanity/client` does:

```ts
export const client = createClient({
  apiHost: 'https://api.example.com', // the base domain
  useProjectHostname: true,           // → https://7cr5wa0e.api.example.com/v2026-11-01/…
  projectId: '7cr5wa0e',
  dataset: 'production',
})
```

Without the SDK it is one GET request ([the calls you need](frameworks/other-languages.md#the-calls-you-need)). The response looks like this:

```text
{ "query": "…", "result": […], "ms": 0.4, "cacheTags": ["separe:<projectId>:type:post", …] }
```

Parameters are JSON values in `$name` query parameters. Long queries go in a `POST` body:

```text
{ query, params, perspective }
```

**Perspectives** choose which version of each document you see:

| `perspective` | Returns | Needs |
|---|---|---|
| `published` (default) | Published documents only | Nothing on a public dataset |
| `drafts` | Drafts where they exist, otherwise the published version | A token with `content:read` |
| `release:<id>`, `<id>,drafts` | A release laid over published (and drafts) | A token with `content:read` |
| `raw` | Drafts and published documents side by side | A token with `content:read` |

The SDK accepts a release stack as a string or an array.

Write one query per page that fetches everything the page needs. The [Querying cookbook](querying.md) has recipes. The [GROQ-lite reference](../reference/groq-lite.md) lists the language.

## Tokens and CORS

**Tokens.** Published content of a public dataset needs no token, so browsers and apps can read it anonymously. Everything else (drafts, releases, private datasets) needs a token with `content:read`.

- That token lives only on the site's server: SSR routes, build scripts and server functions.
- Never put it in browser bundles, or in `PUBLIC_`, `NEXT_PUBLIC_`, `VITE_` or `NUXT_PUBLIC_` variables.
- Forms use a separate write-only token ([Forms](forms.md)).
- Give the site's server a read token even for public content. Anonymous queries share a budget of evaluation time per address, and a server that renders for every visitor is one address ([Anonymous query budget](../reference/http-api/querying.md#querying)).

**CORS.** Server-side requests send no `Origin` header and need no CORS entry. A browser that calls Separe directly needs a CORS origin. Examples are client-side search, live updates and a single-page app.

- Add the site's origin under **Settings › API › CORS origins**. A wildcard `*` works for anonymous reads.
- Requests with a token from the browser need the exact origin with **Allow credentials**.
- Agents add origins with `call_api` on `POST /v1/projects/:projectId/cors`.
- The image CDN serves `<img>` tags without CORS.

Roles, token types and CORS rules in detail are in [Access control](access-control.md).

## Set up the project for a site

Every framework guide uses the same variables and the same steps in Separe. Only the way the framework reads the variables differs (Nuxt prefixes them with `NUXT_`). Keep them on the server: none of them goes into the browser bundle.

**The quick way:** on the project's dashboard, **Getting started › Connect your website** does most of it in one dialog:

1. Enter the site's address and pick the framework.
2. The dialog allows the origin (CORS), sets the draft preview URL (`…/api/draft-mode/enable?redirect={path}`) and makes the preview secret when the project has none.
3. **Create a read token** adds `SEPARE_READ_TOKEN`.
4. Copy the env file it prints: `SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_DATASET`, `SEPARE_READ_TOKEN` and `SEPARE_PREVIEW_SECRET`.

The webhook (step 2 below) is the one step left. Settings can do each step by hand:

**The variables:**

- **`SEPARE_URL`**: the Separe server, `http://localhost:4400` in development.
- **`SEPARE_PROJECT_ID`**: the project id. `npm run demo` prints the demo's.
- **`SEPARE_DATASET`**: the dataset, `production` when not set.
- **`SEPARE_READ_TOKEN`**: a token with `content:read` (**Settings › API › Tokens › New token**). Draft mode reads drafts with it ([Tokens and CORS](#tokens-and-cors)).
- **`SEPARE_PREVIEW_SECRET`**: the project's preview secret, from **Settings › Websites › Draft preview**. The demo project's is `change-me`.
- **`SEPARE_WEBHOOK_SECRET`**: a secret you choose (`openssl rand -hex 16`), with the same value in the webhook.
- **`SEPARE_STUDIO_URL`** (optional): the Studio's address for visual editing, when it differs from `SEPARE_URL`.
- **`SEPARE_LIVE_INVALIDATION`** (optional, `true`): drop cached queries the moment content is published. Long-running servers only ([Caching and revalidation](#caching-and-revalidation)).

**The steps in Separe**, once the site has its routes:

1. Set **Settings › Websites › Draft preview** to the site's enable route, such as `https://www.example.com/api/draft-mode/enable?redirect={path}` ([Draft mode and previews](#draft-mode-and-previews)). `{path}` is the document's URL from its type's [URL pattern](urls-and-routing.md#3-permalinks), such as `/blog/{slug}` for posts. The demo's sites point at the Next.js example, so change the URL there when you try another stack.
2. Create the webhook with the site's revalidation route, such as `https://www.example.com/api/revalidate`, and the webhook secret ([Caching and revalidation](#caching-and-revalidation)). In production, use the site's public URL.
3. Add the site's origin under **Settings › API › CORS origins** when the browser calls Separe itself, for live updates or client-side search ([Tokens and CORS](#tokens-and-cors)).

**Check that it works:**

1. In the Studio, change a post's title and click **Preview**. The site shows the draft title with a draft banner. **Presentation** shows the site next to the editor, and edits refresh it.
2. Open the post's plain URL as a visitor, without the draft cookie ([Check a page as a visitor](#check-a-page-as-a-visitor)). It still shows the old title.
3. Click **Publish** and reload that visitor page. The new title is live.
4. Check **Settings › API › Webhooks › Deliveries** for the signed request and its `200` response.

## The data module

Keep all Separe wiring in one server-only module: the client, the query function your pages call, and the image and rich-text helpers. Pages never build URLs or call `fetch` themselves.

This is the module the framework guides build on, here with `process.env`. Each [framework guide](frameworks/README.md) shows how its framework reads the variables. The image and rich-text helpers come from [the render module](#the-render-module).

```ts
// src/lib/server/separe.ts
import { createClient, type QueryParams, type SepareQueries, type TypedQuery } from 'separe'
import { createQueryCache } from 'separe/live'
import type { DraftState } from 'separe/preview'
import { createRenderers } from '../render'   // images and Portable Text: src/lib/render.ts ("The render module" below)

const env = process.env
export const config = {
  apiHost: env.SEPARE_URL ?? 'http://localhost:4400',
  projectId: env.SEPARE_PROJECT_ID!,
  dataset: env.SEPARE_DATASET ?? 'production',
}
export const studioUrl = env.SEPARE_STUDIO_URL || config.apiHost

// Stega only applies outside the published perspective, so published pages never carry it.
export const client = createClient({
  ...config,
  apiVersion: '2026-11-01',
  useCdn: true,
  stega: { enabled: true, studioUrl },
})
export const { urlFor, imageAttrs, portableText } = createRenderers(config)
export const cache = createQueryCache({ max: 500 })
// Every Separe cache tag starts with the project: cacheTag('type:author') is `separe:<projectId>:type:author`.
export const cacheTag = (rest: string) => `separe:${config.projectId}:${rest}`

type LoadOptions = { draft?: DraftState; tags?: string[] }

export async function load<Q extends TypedQuery>(
  query: Q, params?: QueryParams, options?: LoadOptions,
): Promise<SepareQueries[Q]>
export async function load<T>(query: string, params?: QueryParams, options?: LoadOptions): Promise<T>
export async function load<T>(query: string, params: QueryParams = {}, options: LoadOptions = {}): Promise<T> {
  const { draft, tags = [] } = options
  if (draft?.enabled) {
    // Draft reads: the read token and the Studio's perspective (a release stack such as
    // `<id>,drafts` too), never cached.
    return (await client.fetch(query, params, {
      perspective: draft.perspective,
      token: env.SEPARE_READ_TOKEN,
      stega: { published: true },
    })) as T
  }
  // Published reads: cached under the cache tags the query API returned.
  return cache.fetch(client, query, params, { tags })
}
```

Pages call it like this:

```ts
const posts = await load(POSTS, { lang: 'en' }, { draft })
```

`cache.fetch` stores the result under the response's `cacheTags` plus your `tags`. The overloads make `load()` return the result type that [typegen](typescript.md) generates for a `defineQuery()` query.

## The render module

`createRenderers()` builds the image and Portable Text helpers that the data module exports. It uses no UI framework, so Astro, SvelteKit, Nuxt, React Router and Angular share the same file.

Save it next to the data module. For the import above, that is `src/lib/render.ts`:

```ts
// src/lib/render.ts
// Rendering helpers without a UI framework: responsive image attributes and Portable Text to HTML.
import { stegaClean } from 'separe'
import { createImageUrlBuilder, separeImageLoader, type ImageSource } from 'separe/image'
import { toHTML, escapeHTML } from 'separe/portable-text'

export function createRenderers(config: { apiHost: string; projectId: string; dataset: string }) {
  const builder = createImageUrlBuilder(config)
  const urlFor = (source: ImageSource) => builder.image(source)

  /**
   * `src`, `srcset`, `width` and `height` for an `<img>`. The builder applies the editor's crop and hotspot at
   * `width` x `height`; `separeImageLoader` then only changes the width per srcset entry, keeping the aspect ratio.
   */
  function imageAttrs(
    image: ImageSource,
    { width, height, widths = [480, 800, 1200, 1600] }: { width: number; height: number; widths?: number[] },
  ) {
    const src = urlFor(image).width(width).height(height).fit('crop').auto('format').url()
    const list = [...new Set([...widths.filter((w) => w < width), width])] // never upscale past `width`
    const srcset = list.map((w) => `${separeImageLoader({ src, width: w })} ${w}w`).join(', ')
    return { src, srcset, width, height }
  }

  /** Portable Text as an HTML string. Custom block types get their own renderers, which escape their output. */
  function portableText(value: unknown): string {
    if (!Array.isArray(value)) return ''
    return toHTML(value, {
      components: {
        types: {
          inlineImage: (v: { asset?: unknown; alt?: string; caption?: string }) => {
            if (!v?.asset) return ''
            const img = imageAttrs(v as ImageSource, { width: 1200, height: 750 })
            const caption = v.caption ? `<figcaption>${escapeHTML(v.caption)}</figcaption>` : ''
            const alt = escapeHTML(stegaClean(v.alt ?? ''))
            return `<figure><img src="${escapeHTML(img.src)}" srcset="${escapeHTML(img.srcset)}"`
              + ` sizes="(max-width: 760px) 100vw, 720px" width="1200" height="750" alt="${alt}" loading="lazy">`
              + `${caption}</figure>`
          },
          callout: (v: { tone?: string; text?: string }) =>
            `<aside class="callout callout-${escapeHTML(stegaClean(v.tone ?? 'info'))}">${escapeHTML(v.text ?? '')}</aside>`,
        },
      },
    })
  }

  return { urlFor, imageAttrs, portableText }
}
```

It returns three helpers:

- **`urlFor(image)`**: the image URL builder, with the editor's crop and hotspot ([Images](#images)).
- **`imageAttrs(image, { width, height, widths? })`**: `src`, `srcset`, `width` and `height` for an `<img>`. Add `alt`, `sizes` and lazy loading yourself. The `srcset` never goes wider than `width`.
- **`portableText(body)`**: the body as an HTML string, rendered with `toHTML`. A value that is not an array renders as an empty string.

The `inlineImage` and `callout` renderers match the demo schema's custom blocks. Replace them with your own block types ([Rendering custom blocks](#rendering-custom-blocks)). Each custom renderer escapes what it interpolates with `escapeHTML`.

## Caching and revalidation

Pick the strategy your hosting supports. They can be combined.

- **Query cache + webhook.** Cache query results in the server process, tagged with `cacheTags`. A signed webhook drops the entries with the published document's tags. Fits Node servers: Astro, SvelteKit, Nuxt, React Router and Angular SSR.
- **Query cache + live stream.** The server keeps one live connection open and drops entries the moment content changes. Fits long-running servers.
- **Framework data cache + webhook.** The framework caches `fetch` results by tag, and the webhook route revalidates the tags. Fits Next.js ([Next.js: revalidation](frameworks/nextjs.md#cache-tags-and-revalidation)).
- **CDN cache + purge.** Cache pages or API responses at the CDN, and purge by tag or URL from the webhook handler. Separe's own query responses carry `Cache-Tag` and `Surrogate-Key` for CDNs in front of it. Fits any host with a purge API ([CDN setup](../self-hosting/performance-and-caching.md#cdn-setup)).
- **Time-based.** Cache for N seconds, so content may be N seconds old. Fits simple sites, and pages that depend on time (`publishedAt <= now()`, [scheduled sections](page-builder.md#scheduled-sections-and-caching-isr)).
- **Static rebuild.** The webhook calls the host's deploy hook, and the whole site is rebuilt. Fits static site generators ([Static sites](frameworks/static-sites.md)).

### Cache tags

Every query response has `cacheTags`:

- `separe:<projectId>:type:<type>` for each type the query filters on. `_type == $type` and `_type in $types` take their types from the params.
- `separe:<projectId>:doc:<id>` for documents in list results.
- `separe:<projectId>:untyped` for queries whose result can depend on any type. That is a query with no type filter, a type filter only inside a projection, a type test under `!` or beside an untyped `||` branch, or a `->` dereference.

Every change touches `separe:<projectId>:untyped`. A page that dereferences another type, such as an author's name on a post, depends on that type too. Pass it as an extra tag:

```ts
{ tags: [cacheTag('type:author')] }
```

Tags start with the project, so several projects can share a CDN zone or a cache ([Cache tags carry the project](../self-hosting/performance-and-caching.md#cache-tags-carry-the-project)). Webhooks, the live stream and CDN headers use the same names, so one vocabulary covers every cache.

### The query cache

`createQueryCache({ max: 500, maxAge? })` from `separe/live` keeps query results in memory ([SDK reference](../reference/sdk/frameworks.md#live-content-and-the-query-cache-any-framework)).

- `cache.invalidate(tags)` drops every entry that carries one of the tags.
- The project's root tag `separe:<projectId>` drops everything.
- The cache lives in one process. With several instances or serverless functions, use a CDN or your platform's cache with the same tags.

### The webhook

1. Create the webhook in **Settings › API › Webhooks › New webhook**. Agents and scripts use `POST /v1/projects/:projectId/hooks`, or `call_api` over MCP. Give it:
   - the URL of your revalidation route, for example `https://www.example.com/api/revalidate`;
   - the dataset, for example `production`, and the events `published`, `unpublished` and `deleted`;
   - the projection `{_id, _type, "slug": slug.current}`, plus whatever your handler needs;
   - a secret, which the site knows as `SEPARE_WEBHOOK_SECRET`.
2. Add the route. This handler works in any framework with Web `Request` and `Response`:

   ```ts
   // Astro: src/pages/api/revalidate.ts (SvelteKit: a +server.ts POST; Nuxt: toWebRequest(event))
   import { readWebhook } from 'separe/webhooks'
   import { cache } from '../../lib/server/separe'

   export const POST: APIRoute = async ({ request }) => {
     const hook = await readWebhook(request, {
       secret: SEPARE_WEBHOOK_SECRET,
       projectId: SEPARE_PROJECT_ID,
     })
     // 401 invalid_signature, 400 invalid_json or missing_project_id, 500 missing_secret
     if (!hook.ok) return hook.response
     return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
   }
   ```

3. Click **Send test** in the Studio. It delivers a signed `separe.test` body, which the route accepts. **Deliveries** shows each request with its response.

Every delivery is signed ([Webhooks](webhooks.md); verifiers in other languages are in the [reference](../reference/webhooks.md#verifiers)). `readWebhook` checks the signature against the raw bytes before it parses JSON. It refuses timestamps more than five minutes away. It returns these tags:

```text
separe:<projectId>:untyped
separe:<projectId>:type:<_type>
separe:<projectId>:doc:<_id>
separe:<projectId>:routes        # when URLs changed
```

`projectId` pins the project. Without it, the delivery's `separe-project-id` header is used. If you use a CDN, call its purge API in the same route.

### Live invalidation

A long-running server can skip the wait for the webhook by listening to the live stream itself:

```ts
import { startLive } from 'separe/live'

const stop = startLive({
  client,
  revalidate: (tags) => cache.invalidate(tags),
  onError: console.error,
})
```

- `startLive` merges bursts of changes within 150 ms.
- It drops everything after a `restart`, because changes were missed.
- It reconnects on its own. Call it once per process.

Keep the webhook as well. It is retried when your server was down, and it reaches CDNs and serverless instances that hold no stream.

## Draft mode and previews

Draft mode lets editors see unpublished changes on the real site. To set it up:

1. Set the preview URL in **Settings › Websites › Draft preview**, or per site in **Settings › Websites**. The Studio's **Preview** menu and **Presentation** tool open it. For example:

   ```text
   https://www.example.com/api/draft-mode/enable?redirect={path}
   ```

2. Add the three pieces below to your site.

The placeholders `{path}`, `{slug}`, `{id}`, `{type}`, `{lang}` and `{site}` are filled in for the document. `{path}` is the document's URL from its type's [URL pattern](urls-and-routing.md#3-permalinks) in **Settings › Languages & URLs**, such as `/blog/{slug}` for posts; a type without a pattern opens at `/<slug>`. Use `{path}` rather than a fixed prefix such as `/blog/{slug}`: it fits every type and follows a changed pattern.

**How the Studio opens it.** The Studio **POSTs** a short-lived token to the URL as the form field `secret`, plus `perspective` (`drafts`, `published` or a release). The token lasts 5 minutes, is HMAC-signed with the project's preview secret and is bound to the project and dataset. The secret never appears in a URL, browser history or analytics. Links you build yourself may pass the secret itself as `?secret=<preview secret>`. Never put `secret=` into the URL template.

Your site needs three things:

1. **An enable route** (GET and POST). It checks `secret`, sets a draft cookie that a visitor cannot forge, and redirects to `redirect` (same-site paths only). Answer `303` after a POST.
2. **A per-request check** (middleware or hook). It reads the cookie and decides `{ enabled, perspective }`.
3. **Draft reads** in the data module. In draft mode, query with the read token and the perspective, and skip every cache.

`separe/preview` implements all three on Web `Request` and `Response`:

```ts
import { enableDraftMode, disableDraftMode, readDraftMode } from 'separe/preview'

const options = {
  secret: process.env.SEPARE_PREVIEW_SECRET,
  projectId: process.env.SEPARE_PROJECT_ID,
  dataset: 'production',
}

// GET and POST /api/draft-mode/enable
export const enable = (request: Request) => enableDraftMode(request, options)
// GET and POST /api/draft-mode/disable
export const disable = (request: Request) => disableDraftMode(request)

// Once per request (middleware or hook): { enabled, perspective }
const draft = await readDraftMode(request, process.env.SEPARE_PREVIEW_SECRET)
```

Next.js uses `defineEnableDraftMode` from `separe/next`, which runs the same checks ([Next.js: draft mode](frameworks/nextjs.md#draft-mode)).

- `enableDraftMode` accepts the Studio's token or the secret itself. It refuses tokens of another project or dataset. It sets a signed draft cookie (8 hours) and the perspective cookie, then redirects.
- A wrong secret gets `401 invalid_secret`.
- `readDraftMode` accepts only a genuine cookie that has not expired. Changing the preview secret signs everyone out.

The cookie format and options are in the [SDK reference](../reference/sdk/frameworks.md#draft-mode-any-framework).

Rules that apply in every framework:

- **Cookies inside the Studio.** The Presentation tool frames your site from the CMS origin. Over HTTPS the cookies need `SameSite=None; Secure`, and the SDK sets them so. Over plain `http://localhost` both run on the same site, and `SameSite=Lax` works.
- **CSRF checks.** The Studio's POST is a cross-origin form submission. Astro's `security.checkOrigin` refuses it, so turn it off and check origins in middleware. SvelteKit accepts it once the CMS origin is in `csrf.trustedOrigins`.
- **No caching in draft mode.** Answer draft pages with `Cache-Control: private, no-store`. Make sure a page cache keyed by URL cannot serve published HTML to an editor, or draft HTML to a visitor.
- **Framing.** Do not send `X-Frame-Options: DENY` or a `frame-ancestors` policy that excludes the CMS origin. The Studio allows the origin of the preview URL automatically. Add others under **Settings › Websites › Draft preview → origins**.
- **Leaving draft mode.** A disable route clears the cookie. Show editors a banner with a link to it, so they can [see the page as a visitor](#check-a-page-as-a-visitor).
- **Static builds** contain only published content. Previews need a server-rendered deployment, or a preview build with `perspective: 'drafts'` behind authentication.

Agents get the same URLs with the MCP tool `get_document_urls` with `preview: true`. With `includeToken: true` it also returns a token to POST. `check_preview` tests the route ([Check the preview connection](visual-editing.md#check-the-preview-connection)).

### Check a page as a visitor

**Preview** sets the draft cookie for the whole browser session, not for one tab. Until it expires, every tab of that session shows drafts, also at the plain URL. A private window is no exception: all open private windows share their cookies.

To see what visitors see, do one of these:

- **Use a browser session that never opened Preview:** another browser, another browser profile, or a private window opened after you closed all the others.
- **Leave draft mode first.** Open the site's disable route, then the plain URL:

  ```text
  https://www.example.com/api/draft-mode/disable
  ```

## Live updates

The [live content stream](live-content.md) is Server-Sent Events. It carries the cache tags and document ids of every change, never content. Clients refetch what changed through the normal query API.

**In the browser** (any framework, a single-page app, a widget), use the client:

```ts
const stream = client.live.events({ tags: ['separe:7cr5wa0e:type:post'] })
for await (const event of stream) {
  if (event.type === 'change' || event.type === 'restart') await refreshPosts() // your refetch or re-render
}
// stream.close() when the component unmounts
```

Or use `EventSource`, which needs no SDK. It reads anonymously, published content only:

```js
const es = new EventSource('https://cms.example.com/p/7cr5wa0e/v1/data/live/production')
es.onmessage = (e) => {
  const change = JSON.parse(e.data) // { type: "change", tags, documentIds, perspective, at }
  if (change.tags.includes('separe:7cr5wa0e:type:post')) refreshPosts()
}
es.addEventListener('restart', () => refreshAll())
```

- The browser needs a CORS origin.
- `client.live.events()` uses fetch streaming, so it can send a token. In draft mode only, pass `includeDrafts: true` with a `content:read` browser token.
- `EventSource` cannot send headers.

**Server-rendered pages** that cache queries must drop the server's entry before the browser refetches. Otherwise the browser receives the old page again. Use [live invalidation](#caching-and-revalidation) on the server, then refresh the page in the browser: re-run loaders, call `location.reload()`, or use your framework's data refresh.

For visitors, webhooks alone are usually enough. Live updates matter most for editors in draft mode, where nothing is cached.

## Visual editing

In draft mode every text value knows the document field it came from. The overlay outlines it and opens that field in the Studio on click. The Studio's **Presentation** tool shows the site next to the editor. It works in any framework. The concepts and the Presentation tool are in [Visual editing](visual-editing.md).

1. **Turn on stega in the client.**

   ```ts
   createClient({ …, stega: { enabled: true, studioUrl } })
   ```

   The client asks for a content source map and appends invisible markers to prose strings, outside the `published` perspective only. In draft mode, pass `stega: { published: true }` per call, so the Studio's **Published** perspective is annotated too.

2. **Load the overlay in the browser, in draft mode only.**

   ```ts
   import { enableVisualEditing } from 'separe/visual-editing'

   const disable = enableVisualEditing({
     studioUrl: 'https://cms.example.com',
     refresh: () => reloadData(),      // after an edit: 'reload' (default), or your framework's data refresh
     navigate: (path) => goTo(path),   // the Studio's address bar
   })
   ```

   What to pass as `refresh` and `navigate` per framework:

   - **Next.js**: `<VisualEditing/>` from `separe/next/visual-editing` does both.
   - **Astro, plain HTML**: `refresh: 'reload'`, and the default `navigate` (`location.assign`).
   - **SvelteKit**: `refresh: () => invalidateAll()`, `navigate: (path) => goto(path)`.
   - **Nuxt**: `refresh: () => refreshNuxtData()`, `navigate: (path) => navigateTo(path)`.
   - **React Router**: `refresh: () => revalidator.revalidate()` (from `useRevalidator`), `navigate: (path) => navigate(path)` (from `useNavigate`).
   - **Angular**: re-run the component's data load, or `'reload'`. `navigate: (path) => router.navigateByUrl(path)`.

3. **Call `stegaClean()` wherever a string is not rendered as text**: `<title>`, meta tags, `alt`, comparisons, `switch` statements, URLs, dates you parse, class names. Objects and arrays are cleaned deeply.
4. **Add `data-separe` attributes** to elements without text, such as images and sections:

   ```ts
   createDataAttribute({ projectId, dataset, studioUrl, id, type })('mainImage')
   ```

Server-rendered HTML keeps the markers wherever the text is rendered, including Portable Text rendered to HTML.

## Images

Image fields store a reference:

```text
{ asset: { _ref: "image-<sha1>-1200x800-jpg" }, crop?, hotspot?, alt? }
```

The URL builder turns them into CDN URLs that apply the editor's crop and hotspot:

```ts
import { createImageUrlBuilder, separeImageLoader } from 'separe/image'

const urlFor = createImageUrlBuilder({ apiHost, projectId, dataset }).image   // or createImageUrlBuilder(client)

const src = urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url()
const srcset = [480, 800, 1200].map((w) => `${separeImageLoader({ src, width: w })} ${w}w`).join(', ')
```

- `fit('crop')` with a width and height cuts a window of that aspect ratio around the hotspot, inside the editor's crop.
- `separeImageLoader({ src, width })` changes `w` and scales `h`, so every `srcset` entry keeps the crop rectangle. It adds `fit=max` when the URL has no `fit`, and never asks for a width above the image's, so small images are not enlarged. A builder URL without `fit` used on its own fits like `clip`, as on Sanity: `.width(2000)` of a 1000 px image is enlarged to 2000 px. Add `.fit('max')` where a width may be larger than the image.
- `auto('format')` serves AVIF or WebP by the browser's `Accept` header.
- `"lqip": mainImage.asset->metadata.lqip` in the query gives a tiny blurred placeholder (a data URI) for a CSS background or a framework's `placeholder` prop. `metadata.palette.dominant.background` gives a matching background colour.
- When the browser crops instead (`object-fit: cover`), `hotspotToObjectPosition(image)` returns the `object-position`.
- **Alt text**: project `"mainImage": mainImage{..., "alt": separe::imageAlt(@, $lang)}`. It is the field's own `alt`, else the image's alt text from the media library in that language ([Alt text](images-and-media/images.md#alt-text)).
- Framework image components that accept a custom loader can use Separe as the optimizer: Next.js `next/image`, Nuxt Image providers, Angular's `NgOptimizedImage` with `IMAGE_LOADER`. Plain `<img srcset>` works everywhere.
- With a media CDN (`mediaUrl` on the client), the builder builds URLs on that host ([Media CDN](../self-hosting/performance-and-caching.md#media-cdn)).

Every parameter (`w`, `h`, `fit`, `fm`, `auto`, `q`, `rect`, `dpr`, `blur`, and Sanity's others such as `min-w`, `bg`, `pad`, `flip` and `sat`) is in [Media library: transform parameters](images-and-media/images.md#transform-parameters). A plain image URL without parameters is delivered optimized too: AVIF or WebP, at most 2560 px. `?original=1` serves the stored file.

**Without the SDK** (other languages, templates that cannot run JavaScript), let the query build the URL. It returns the same URL as the builder, crop and hotspot included ([GROQ-lite reference](../reference/groq-lite.md#image-urls)):

```groq
"image": separe::imageUrl(mainImage, { "w": 1200, "h": 630, "fit": "crop", "auto": "format" })
```

## Portable Text

Rich text is standard [Portable Text](https://portabletext.org) (JSON blocks), so the ecosystem's renderers work unchanged:

- **Any JavaScript, server-side HTML**: `toHTML(blocks, { components })` from `separe/portable-text` (no dependencies).
- **React** (Next.js, React Router, Remix): `@portabletext/react`.
- **Vue** (Nuxt): `@portabletext/vue`.
- **Svelte** (SvelteKit): `@portabletext/svelte`.
- **Astro**: `astro-portabletext`, or `toHTML` with `set:html`.
- **Angular, others**: `toHTML` on the server, or `@portabletext/to-html`.
- **Swift, Kotlin, PHP, Python**: your own renderer, or HTML from a server route with `toHTML`.
- **Plain text**: `toPlainText(blocks)`, or `pt::text(body)` in the query.

Blocks are simple JSON, so rendering them yourself in other languages is short work.

Custom block types, such as the demo schema's `inlineImage` and `callout`, need a renderer of their own. [The render module](#the-render-module) shows them for `toHTML`. `toHTML` escapes text and drops unsafe link protocols. Custom renderers return HTML strings and must escape their output with `escapeHTML`.

### Notion's basic blocks

`toHTML` renders the built-in blocks of rich text without any setup. A renderer of your own in `components.types` wins.

- **To-do items**: `<ul class="todo-list">` with `<li class="todo-item" data-checked="true">` and a disabled checkbox.
- **Headings**: their block `_key` as `id`, so links to a block and a table of contents land on them.
- **`divider`**: `<hr class="divider">`. The `dots` and `space` styles get their own class.
- **`callout`**: `<aside class="callout" data-tone="warning">` with its text.
- **`toggle`**: `<details class="toggle"><summary>` with the title, then the body.
- **`tableOfContents`**: `<nav class="toc">` with nested links to the headings of the same text.
- **Toggle headings**: the heading and the blocks it folds in `<details class="toggle-heading"><summary><h2 id>…</h2></summary>`. They open without JavaScript, and search engines and the browser's find read the text.
- **`columns`**: `<div class="columns" data-columns="2">` with a `<div class="column">` per column. Your CSS places them side by side and stacks them on phones.
- **`equation`**: `<div class="equation" data-latex="…">` with the source in `<code>` ([Equations](#equations)).
- **`button`**: `<p class="button-block"><a class="button" data-style="primary" href>`. Project the URL with `separe::href(link, $lang)` (below); an external, email, phone or anchor link works without it.
- **`breadcrumb`**: `<nav class="breadcrumb"><ol>` with the projected trail and the page (below). Nothing without a trail.
- **`file`**: a download link with the file's name, kind and size. The query projects the asset:

  ```groq
  *[_type == "handbook" && _id == $id][0]{
    body[]{ ..., _type == "file" => { ..., "asset": asset->{ _id, url, originalFilename, mimeType, size } } }
  }
  ```

Buttons and breadcrumbs need their targets from the query. A breadcrumb stores nothing, so the query reads the page's trail:

```groq
*[_type == "guide" && slug.current == $slug][0]{
  title,
  body[]{ ...,
    _type == "button" => { "href": separe::href(link, $lang) },
    _type == "breadcrumb" => { "trail": separe::ancestors(^._id){ title, "href": separe::url(_id, $lang) }, "current": ^.title }
  }
}
```

For components of your own, `separe/portable-text` exports these helpers:

- `headingsOf(blocks)`: the headings as `{ key, level, text }`, for a table of contents.
- `fileMeta(mimeType, size)`: a file's kind and size, such as `PDF · 1.2 MB`.
- `foldToggleHeadings(blocks)`: each toggle heading and the blocks it folds as one `{ _type: "toggleHeading", heading, body }`. Pass its result to `@portabletext/react` and map `toggleHeading` in `components.types`.
- `buttonHref(button)`: a button's URL, from the projected `href` or the link itself.

`toMarkdown` writes the same blocks in their Markdown forms: `- [x] text`, `---`, `> [!WARNING]`, `<details>`, `$$`, `<div class="columns">`. The Next.js example renders them as React components in `examples/next-site/components/Body.tsx`.

### Equations

The SDK stays free of dependencies, so `toHTML` does not typeset math. It writes the source where a math library finds it:

```html
<div class="equation" data-latex="E = mc^2"><code class="language-latex">E = mc^2</code></div>
```

Without a library, readers see the source. To typeset it, render each element with [KaTeX](https://katex.org) (or MathJax) on the server or in the browser:

```ts
import katex from 'katex'
import 'katex/dist/katex.min.css'

for (const el of document.querySelectorAll<HTMLElement>('.equation[data-latex]')) {
  katex.render(el.dataset.latex!, el, { displayMode: true, throwOnError: false })
}
```

In React, render the block yourself and let KaTeX escape the source:

```tsx
equation: ({ value }) => (
  <div dangerouslySetInnerHTML={{ __html: katex.renderToString(value.latex, { displayMode: true, throwOnError: false }) }} />
)
```

### Mentions and links to documents

Rich text can [mention a document and link to one](../reference/schema/media-and-rich-text.md#mentions-and-internal-links). Both store only the document id. Read the title and the URL in the query, so a rename or a new slug shows at once:

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "body": body[]{...,
    markDefs[]{..., _type == "link" && kind == "internal" => { "href": separe::url(reference._ref, $lang) }},
    children[]{..., _type == "mention" => { "title": @->title, "href": separe::url(_ref, $lang) }}
  }
}
```

- A mention gets `title` and `href`. A link to a document gets `href`.
- A document the reader may not see (a private type, a private page, an unpublished draft) gives `null` for both. Its title never reaches the website.
- `separe::url()` needs a permalink for the type ([Languages, URLs and sites](#languages-urls-and-sites)). For a type your app routes itself, project its slug: `"slug": @->slug.current`.
- `block` on a mention or a link names one block of the target. Use it as the anchor, and give your headings their `_key` as `id`.

`toHTML` renders the projected shapes:

```ts
import { toHTML } from 'separe/portable-text'

toHTML(post.body)
```

The HTML it returns:

```html
<p>Written by <a class="mention" href="/authors/sam-okafor">Sam Okafor</a>,
see <a href="/blog/hello-world">the first post</a>.</p>
```

With `@portabletext/react`, add a `mention` type and read `kind` in the `link` mark:

```tsx
const components: PortableTextComponents = {
  types: {
    mention: ({ value }) => {
      if (!value?.title) return null
      return value.href
        ? <Link className="mention" href={value.href}>{value.title}</Link>
        : <span className="mention">{value.title}</span>
    },
  },
  marks: {
    link: ({ value, children }) => value?.kind === 'internal'
      ? (value.href ? <Link href={value.href}>{children}</Link> : <>{children}</>)
      : <a href={value?.href}>{children}</a>,
  },
}
```

The Next.js example does this in `components/Body.tsx`, with the projection as `RICH_TEXT` in `lib/queries.ts`.

**Mentions of people.** Rich text can also mention a person: `{ "_type": "mention", "user": "<user id>" }` ([Mentions of people](notion-style-pages/connected-pages.md#mentions-of-people)). Anonymous readers get `user: null`, and GROQ does not resolve a person, so a website shows a neutral label:

- `toHTML` renders `<span class="mention mention-person">@Member</span>` (or `@` and a `name` your app sets).
- In a React `mention` type, tell them apart by `_ref`: a person mention has none.

To list the pages that link to a page, call the [backlinks route](../reference/http-api/documents.md#backlinks) or query `*[references($id)]`. For the other side of a relation, project the expression of its [inverse field](../reference/schema/field-types.md#inverse).

### Rendering custom blocks

Every renderer maps a block's `_type` to your own component in `components.types`. A type without one renders nothing. Here is a `youtube` block, `{ _type: 'youtube', url, title }` (see [Custom blocks](content-modeling/rich-text.md#custom-blocks)).

As an HTML string, in any JavaScript:

```ts
// Any JavaScript: an HTML string. Escape everything you interpolate.
import { toHTML, escapeHTML } from 'separe/portable-text'

const videoId = (url = '') => /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/.exec(url)?.[1]

const renderYoutube = (v) => {
  const id = videoId(v.url)
  if (!id) return ''
  const title = escapeHTML(v.title ?? 'Video')
  return `<iframe src="https://www.youtube-nocookie.com/embed/${id}" title="${title}"`
    + ` loading="lazy" allowfullscreen></iframe>`
}

const html = toHTML(post.body, { components: { types: { youtube: renderYoutube } } })
```

As a React component:

```tsx
// React (@portabletext/react): a component per type.
const components: PortableTextComponents = {
  types: {
    youtube: ({ value }) => {
      const id = videoId(value?.url)
      if (!id) return null
      return (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${id}`}
          title={value.title ?? 'Video'}
          loading="lazy"
          allowFullScreen
        />
      )
    },
  },
}
```

**The article blocks** (`gallery`, `code`, `table`, `embed`; see [Article blocks](content-modeling/rich-text.md#article-blocks)) need components too. In React they take a few lines each, and the Next.js example has them in `components/ArticleBlocks.tsx`. Everywhere else, `separe/portable-text-blocks` has dependency-free HTML and Markdown serializers:

```ts
import { toHTML } from 'separe/portable-text'
import { htmlSerializers, withOptions } from 'separe/portable-text-blocks'

const html = toHTML(post.body, {
  components: {
    types: { ...withOptions(htmlSerializers, { image: client }), youtube: renderYoutube },
  },
})
```

Query galleries with their alt text, like any image:

```groq
body[]{..., _type == "gallery" => { "images": images[]{..., "alt": separe::imageAlt(@, $lang)} }}
```

- A `code` block is text. Render it with `<Code>` from [`separe/react`](../reference/sdk/media-and-rich-text.md#code-blocks-in-react). If you want highlighting (Shiki, Prism), use its `language` and `highlightedLines`.
- An embed's `html` is the provider's untrusted markup. Build your own player from `url` and `provider`, or sandbox it.
- Inline objects (members of the `block` member's `of`) arrive inside a block's `children`. They use the same `components.types` map.
- The Studio's preview of a block ([`portableTextBlocks`](../reference/plugin-api/studio.md#portable-text-blocks)) never reaches the website. The site always renders blocks with its own components, or with the ones a plugin ships (below).

#### Blocks and sections from plugins

A plugin that adds a block or a section type can ship its website components, as the example [`blocks-kit`](../../examples/plugins/blocks-kit/README.md) does. Its website module exports `components`, one React component per `_type`. Merge them with your own and pass the map to both renderers:

```tsx
import { PortableText } from '@portabletext/react'
import { blockComponents, Sections } from 'separe/react'
import { components as blocksKit } from 'separe-plugin-blocks-kit/next'

const components = blockComponents(blocksKit, { youtube: YouTube })   // yours win over the plugin's

<PortableText value={post.body} components={{ types: components }} />
<Sections value={page.sections} components={components} fallback={Missing} />
```

- **A type without a component** renders nothing in `@portabletext/react`. `<Sections>` renders `fallback` for it.
- **`<Sections>` skips hidden and scheduled-out items.** Still query with `separe::visible()`, so cached pages leave them out too.
- **Types** for the values come from `separe typegen`, plugin types included.

The full walkthrough is [Custom blocks and sections](../extending/custom-blocks-and-sections.md#5-render-them-on-the-website).

## Languages, URLs and sites

- **Field-level** localized values: `separe::locale(title, $lang)`, with the project's fallbacks.
- **Document-level** translations: filter with `_lang == $lang`. `separe::translations(_id)` gives the alternates for `hreflang` and language switchers.
- **CMS-owned URLs**: `separe::url(ref, $lang, $site)` in queries returns a document's path.
  - For catch-all routes, `client.routes.resolve(path)` answers which document lives at a path, with redirects and alternates. Over HTTP it is `GET /p/:projectId/v1/routes/:dataset/resolve?path=`.
  - `client.routes.list()` lists every path, for static builds.
  - `client.routes.sitemap()` returns the sitemap entries.
- **UI strings**: `client.dictionary(lang)` and `createTranslator` from `separe`.
- **Several sites** from one project: `$site in _sites` in queries. Map the request host to a site id.

See [Localization](localization.md), [URLs and routing](urls-and-routing.md) and [Multisite](multisite.md).

## Security checklist

- [ ] Read tokens have only `content:read` and live in server-only variables (never `PUBLIC_*`, `NEXT_PUBLIC_*`, `VITE_*`, `NUXT_PUBLIC_*` or app bundles).
- [ ] Browsers read only published content of a public dataset, anonymously, from a listed CORS origin.
- [ ] The webhook route verifies `separe-signature` against the raw body, with a timestamp tolerance, before doing anything.
- [ ] The draft-mode route accepts only the preview secret or a valid Studio token, checks the project and dataset, and redirects to same-site paths only.
- [ ] The draft cookie is `HttpOnly`, signed or unguessable, and not settable by visitors.
- [ ] Draft responses are `Cache-Control: private, no-store`, and no page cache can mix draft and published HTML.
- [ ] `stegaClean()` is applied to values used in metadata, attributes, URLs and logic.
- [ ] Custom Portable Text renderers escape their output, and links go through the renderer's safe-URL check.
- [ ] CSRF protection stays on for every other form route.
- [ ] Forms use a write-only token on the server, never a read token.
