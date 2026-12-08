---
updated: 2026-12-08
---

# SDK: draft mode, live content, webhooks and Next.js

The helpers a website framework uses: webhooks, the website firewall, draft mode, live content and the query cache, the visual-editing overlay, the Next.js helpers and the revalidation webhook handler.

Installation, every entry point with its exports, and errors are on the [SDK reference](../sdk.md).

**On this page**

- [Webhooks (any framework)](#webhooks-any-framework)
- [Website firewall (any framework)](#website-firewall-any-framework)
- [Draft mode (any framework)](#draft-mode-any-framework)
- [Live content and the query cache (any framework)](#live-content-and-the-query-cache-any-framework)
- [Visual-editing overlay](#visual-editing-overlay)
- [Next.js helpers](#nextjs-helpers)
- [Revalidation webhook handler](#revalidation-webhook-handler)

## Webhooks (any framework)

`separe/webhooks` verifies [webhook](../../guides/webhooks.md) deliveries in any framework with Web `Request` and `Response`.

```ts
import { readWebhook } from 'separe/webhooks'

export async function POST(request: Request) {
  const hook = await readWebhook(request, process.env.SEPARE_WEBHOOK_SECRET)
  if (!hook.ok) return hook.response
  const dropped = cache.invalidate(hook.tags) // or purge your CDN by tag
  return Response.json({ revalidated: hook.tags, dropped })
}
```

The webhook projection must include `_id` and `_type` for the built-in tags.

### readWebhook

`readWebhook(request, secret | options)` reads the raw body, verifies `separe-signature` and parses JSON.

It resolves to `{ ok: true, body, projectId, tags }`, or to `{ ok: false, status, code, response }`. `response` is a JSON error to return as is:

- `500 missing_secret`;
- `401 invalid_signature`: a wrong secret, a tampered body, or a timestamp more than `toleranceSec` away;
- `400 invalid_json`;
- `400 missing_project_id`: no `projectId` option, no `tagPrefix` and no valid `separe-project-id` header.

Options:

- **`secret`**: a string or a function.
- **`projectId`**: default, the delivery's `separe-project-id` header. Tags start with `separe:<projectId>`. The header is not covered by the signature, so pin `projectId` when one site receives webhooks of several projects.
- **`tagPrefix`**: replaces `separe:<projectId>`.
- **`toleranceSec`**: default 300.
- **`tags(body)`**: extra tags.

### Other webhook exports

**`webhookTags(body, tagPrefix)`** returns the tags a body touches. `tagPrefix` is the project's root tag `separe:<projectId>`, or your own prefix. It throws without one. The tags:

- `separe:<projectId>:untyped`, always;
- `separe:<projectId>:type:<_type>`;
- `separe:<projectId>:doc:<_id>`, without `drafts.`;
- `separe:<projectId>:routes` when `urls`/`previousUrls` are present;
- `separe:<projectId>:dictionary` for dictionary documents;
- `separe:<projectId>:redirects` + `separe:<projectId>:routes` for redirect documents.

**`verifySepareSignature(rawBody, header, secret, toleranceSec = 300, nowSec?)`** is the check alone.

- The header is `t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>`.
- It accepts several `v1=` values while a secret rotates, and compares in constant time.
- `rawBody` is a string, `Uint8Array` or `ArrayBuffer`.

**`timingSafeEqualString(a, b)`** is a constant-time string comparison.

## Website firewall (any framework)

`separe/firewall/site` runs the project's website firewall rules in any framework with Web `Request` and `Response`: Astro middleware, SvelteKit `handle`, Nuxt/Nitro server middleware, a Cloudflare Worker, Hono, Bun or Deno. Setups per framework: [Firewall: other frameworks](../../self-hosting/firewall.md#other-frameworks).

```ts
import { createSiteFirewall } from 'separe/firewall/site'

const firewall = createSiteFirewall({
  apiUrl: process.env.SEPARE_URL,
  projectId: process.env.SEPARE_PROJECT_ID,
  token: process.env.SEPARE_READ_TOKEN,
})

// in your middleware
const blocked = await firewall.check(request, { ip: clientAddress })
if (blocked) return blocked   // 403, or 429 with Retry-After
```

**`createSiteFirewall(options)`** creates the firewall. Create it once per process or isolate.

- Options are those of [withSepareFirewall](#withseparefirewall): `apiUrl`, `projectId`, `token` (a read token) or `snapshot`; `fallbackSnapshot`, `revalidate` (60 s), `timeoutMs` (1500), `report`, `reportInterval` (30 s), `getIp`, `getCountry`, `skip(pathname)`, `onDecision`, `blockedResponse`, `fetch`.
- It throws when neither `snapshot` nor `apiUrl` + `projectId` + `token` is given.

**`firewall.check(request, { ip?, country?, waitUntil? })`** resolves to a `Response` when the request is blocked (`403`) or rate limited (`429` with `Retry-After`). It resolves to `null` to let the request through.

- `ip`: the framework's client address. Default: `x-real-ip`, else the first `x-forwarded-for` entry.
- `country`: a two-letter code. Default: `x-vercel-ip-country`, `cf-ipcountry` or `request.cf.country`.
- `waitUntil`: the platform's, for the counter reports.
- `getIp` / `getCountry` in the options win over `ip` / `country`.
- In monitor mode it always resolves to `null`. Decisions are still counted.

**`firewall.program()`** returns the compiled rules in use, fetching or revalidating the snapshot when due. It is `null` before the first snapshot.

**`firewallDecision(request, program, { buckets?, ip?, country?, getIp?, getCountry? })`** is the pure decision: `null`, or `{ action, ruleId, retryAfter?, monitor }`.

**`compileSnapshot(snapshot)`** compiles a snapshot for the website layer. **`blockedResponse(decision)`** is the default `403` / `429` answer.

## Draft mode (any framework)

`separe/preview` is draft mode on Web `Request`/`Response`, for Astro, SvelteKit, Nuxt (`toWebRequest(event)`), React Router, Hono and plain Node.

Next.js uses its own `draftMode()`. See [defineEnableDraftMode](#defineenabledraftmode), which runs the same checks from the same code (the same `401 invalid_secret` body, perspective rules and redirect check).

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

// once per request (middleware or hook): { enabled, perspective }
const draft = await readDraftMode(request, process.env.SEPARE_PREVIEW_SECRET)
if (draft.enabled) {
  await client.fetch(query, params, {
    perspective: draft.perspective,
    token: process.env.SEPARE_READ_TOKEN,
  })
}
```

**`enableDraftMode(request, { secret, projectId?, dataset?, fallback?, maxAge? })`** turns draft mode on.

1. It reads `secret`, `redirect` and `perspective` from the POST body (form or JSON) or the query string.
2. It checks `secret` with `verifyPreviewSecret`. `secret` is the Studio's short-lived token, or the preview secret itself. Tokens of another project or dataset are refused.
3. It sets the draft cookie and the perspective cookie.
4. It redirects to `redirect`: same-site paths only, else `fallback` (default `/`). The answer is `303` after POST and `307` after GET, with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

A wrong or missing secret answers `401` with `{ error: { code: "invalid_secret", message, hint } }`, and sets no cookie.

**`disableDraftMode(request, { fallback? })`** clears both cookies and redirects the same way.

**`readDraftMode(request, secret | { secret, now? })`** returns `{ enabled: true, perspective }` when the request carries a genuine, unexpired draft cookie. Otherwise it returns `{ enabled: false, perspective: "published" }`. It reads only the `Cookie` header: pass a `Request`, anything with `headers` (an h3 event), or the header string.

**`safeRedirect(path, fallback = "/")`** returns a same-origin relative path, or `fallback`. It refuses `//host`, `/\host` and control characters.

**`normalizePreviewPerspective(value)`**: `drafts`, `published`, `raw`, `release:<id>` and stacks such as `<id>,drafts` pass. A bare release id becomes `release:<id>`. Anything else gives `drafts`.

**`DRAFT_COOKIE`, `DRAFT_MAX_AGE`**: `separe-draft`, and its default lifetime in seconds (28800, 8 hours).

### The cookies

- `separe-draft=<exp>.<base64url HMAC-SHA256(secret, "separe-draft.<exp>")>`.
- `separe-preview-perspective=<perspective>`.

Both have `Max-Age=maxAge` and `Path=/`, and are `HttpOnly`. Over https they are `Secure; SameSite=None`, so they work inside the Studio's Presentation frame. Over http they are `SameSite=Lax`.

- A visitor cannot forge the draft cookie or extend its expiry.
- Changing the preview secret signs everyone out.
- The perspective cookie alone turns nothing on.
- `DraftState.perspective` has the SDK's `Perspective` type, so it goes to `client.fetch` as is, release stacks included.

Answer draft pages with `Cache-Control: private, no-store`. [Connect any frontend: draft mode](../../guides/frontend-integration.md#draft-mode-and-previews) has the framework rules (CSRF checks, framing).

## Live content and the query cache (any framework)

`separe/live` listens to the [live content stream](../../guides/live-content.md) without React, and caches query results by cache tag. It is for servers that render pages themselves.

```ts
import { createQueryCache, startLive } from 'separe/live'

export const cache = createQueryCache({ max: 500 })
// tagged with the response's cacheTags
const posts = await cache.fetch(client, '*[_type == "post"]{_id, title}')

// a long-running server: drop entries the moment content changes
const stop = startLive({
  client,
  revalidate: (tags) => cache.invalidate(tags),
  onError: console.error,
})
```

In-memory caches live in one process. With several instances or serverless functions, keep the [webhook](#webhooks-any-framework), and use a shared cache or your CDN with the same tags.

### createQueryCache

`createQueryCache({ max = 500, maxAge?, tagPrefix? })` returns an in-memory cache.

- **`cache.fetch(client, query, params?, { tags?, ...queryOptions })`** runs `client.fetch` with `filterResponse: false`. It stores the result under the response's `cacheTags` plus `tags`. It is meant for published reads, so pass no token.
- **`cache.get(key, load)`** caches any `load()` that resolves to `{ result, tags }`.
- **`cache.invalidate(tags)`** drops the entries carrying one of the tags, and queries still in flight. A project's root tag (`separe:<projectId>`, or `tagPrefix` when set) drops everything.
- **`cache.clear()`**, **`cache.size`**.

Details:

- With `tagPrefix`, stored `cacheTags` have their `separe:<projectId>` part replaced by it.
- Least recently used entries go first beyond `max`. `maxAge` (seconds) also expires entries.
- Failed loads are never cached.
- Typed `defineQuery()` queries return their generated result type.

### startLive

```ts
startLive({
  client, includeDrafts?, token?, tagPrefix?,
  revalidate?, refresh?, onChange?, onError?,
  debounceMs = 150, tag = "live",
})
```

`startLive` opens `client.live.events()`. Per burst of changes, it calls `revalidate(tags, { events })` and then `refresh()`. It returns `stop()`.

- `events` are the signed events behind the tags, for a public endpoint that must check them. See [Verified revalidation](../../guides/live-content.md#verified-revalidation).
- Tags are the events' own: `separe:<projectId>:…` for the client's project. With `tagPrefix`, it replaces `separe:<projectId>`.
- A `restart` means changes were missed. It revalidates the root tag `separe:<projectId>` (or `tagPrefix`), which means everything. It throws when the client has no `projectId` and no `tagPrefix` is given.
- `goaway` ends the stream and calls `onError`.
- The client reconnects on its own.

### Other live exports

**`liveTagsFor(event, tagPrefix?)`** returns the tags for a change event: its tags without the dataset tag `separe:<projectId>:ds:*`. A dataset-wide change or a `restart` gives the root tag `separe:<projectId>` alone. With `tagPrefix`, `separe:<projectId>` is replaced by it.

**`proofOf(event)`** returns the signed fields of a change or restart event: `{ type, id, at, scope?, tags, sig }` or `{ type, lastEventId, at, tags, sig }`. Check them on the server with `verifiedLiveTags` from `separe/next/live`.

## Visual-editing overlay

`separe/visual-editing` is the dependency-free overlay for [visual editing](../../guides/visual-editing.md). `<VisualEditing/>` from `separe/next/visual-editing` wraps it for Next.js.

```ts
import { enableVisualEditing } from 'separe/visual-editing'

const disable = enableVisualEditing({
  studioUrl: 'https://cms.example.com',
  refresh: 'reload',
  navigate: (path) => location.assign(path),
})
```

- **`studioUrl`** (default: the `studioUrl` in the stega markers): The CMS. Messages are only exchanged with its origin. Pass it when pages also show text from other sources.
- **`refresh`** (default: `'reload'`): What the Studio's refresh does after an edit: a function (your framework's data refresh), `'reload'` or `false`.
- **`navigate(path)`** (default: `location.assign`): How the Studio's address bar navigates the page.
- **`overlays`** (default: `true`): Start with outlines on. Hold **Alt** (Option) to click through.
- **`zIndex`** (default: `2147483000`): Stacking order of the outline layer.

It returns a function that turns it off. Other exports: `findAnnotations`, `isTrustedMessage`, `fieldLabel`, `studioEditUrl`.

**Messages.** Both sides check every message. It must come from an allowed origin and from the expected window (the Studio's frame, or the page's parent), and carry the envelope `{ source, version: 1, type }`. Everything else is ignored.

| Direction | `type` | Payload |
|---|---|---|
| site → Studio (`source: "separe-visual-editing"`) | `ready`, `navigate` | `url`, `path`, `title`, `documents?` (`[{ id, type }]`) |
| | `documents` | `documents` |
| | `focus` | `id`, `docType`, `path`, `projectId`, `dataset` |
| Studio → site (`source: "separe-studio"`) | `refresh` | `reason?` |
| | `navigate` | `path` (same-site relative paths only) |
| | `overlays` | `enabled` |
| | `ping` | the site answers with `ready` |

The site posts only to the Studio's origin (from `studioUrl`, or from the stega markers), and only when it is framed. The Studio posts only to the origin its frame reported.

## Next.js helpers

`separe/next` needs `next` as a dependency of your app. It loads `next/headers` lazily.

### defineLive

`defineLive` from `separe/next/live`, named and shaped like `next-sanity`'s, binds a client to everything a Next site reads with: `separeFetch`, `getDictionary`, `isDraftMode`, the [profile helpers](client.md#profiles), the route helpers and the `SepareLive` server component.

```ts
// lib/separe.ts
import { defineLive } from 'separe/next/live'

export const { separeFetch, getDictionary, SepareLive } = defineLive({
  client,
  // server only: drafts in draft mode, published queries otherwise
  serverToken: process.env.SEPARE_READ_TOKEN,
  // optional, content:read only: draft events in the browser
  browserToken: process.env.SEPARE_BROWSER_TOKEN,
})

const post = await separeFetch<Post>({
  query: POST,
  params: { slug, lang },
  tags: [`post:${slug}`],
})
```

`DefineLiveOptions`:

- **`client`** (required): a client from `createClient`.
- **`serverToken`**: a server-only token with `content:read`. Draft mode needs it: without one, `separeFetch` throws in draft mode.
  - Outside draft mode, `separeFetch` sends it with published queries too, with `visibility: "public"`. The site's rendering and builds then do not spend the [anonymous query budget](../http-api/querying.md#querying) of the web server's address.
  - The server answers with the public view, so drafts and private documents the token may read never reach a public page. The answer carries the header `Separe-Visibility: public`.
- **`browserToken`**: a token with only `content:read`, sent to the browser in draft mode only, so `SepareLive` refreshes on draft edits.
- **`revalidate`** (default `undefined`): seconds for time-based revalidation. `0` disables caching. `undefined`/`false` caches until a tag is revalidated.
- **`tagPrefix`**: replaces the `separe:<projectId>` part of the cache tags. By default tags are `separe:<projectId>…` for the client's project, as the server sends them. It must match the revalidate handler.
- **`draftMode`** (default `next/headers`): override for tests.
- **`perspective`** (default `previewPerspective`): the draft-mode perspective. By default, the one the Studio picked (the `separe-preview-perspective` cookie the enable route sets), else `drafts`.
- **`missingKeys`**: a [`createMissingKeyReporter`](client.md#missing-dictionary-keys) result. `t()` from `getDictionary()` then registers keys it cannot find.

#### separeFetch

`separeFetch({ query, params?, tags?, perspective?, revalidate?, requestTag? })`:

- **Draft mode on:** it fetches with the draft-mode perspective, the `serverToken` and `cache: 'no-store'`. The perspective is `drafts`, unless the Studio chose `published` or a release; the call's own `perspective` is not used. With the client's `stega` on, results carry stega in every perspective while draft mode is on.
- **Otherwise:** it fetches the `published` perspective.
  - With a `serverToken`, it sends the token and `visibility: 'public'`. A `perspective` other than `published` is sent without the token, so the server refuses it.
  - Caching: `cache: 'force-cache'`, or `next.revalidate` for a number above 0, or `cache: 'no-store'` for `revalidate: 0`.
  - It sets these `next.tags`:
    - `separe:<projectId>`;
    - `separe:<projectId>:type:<type>` for each type the query filters on. `_type == $type` and `_type in $types` take their types from `params`;
    - `separe:<projectId>:untyped` when `isTypedQuery(query, params)` is false. That is a subquery without a type filter, a type filter only inside a projection, a type test under `!` or beside an untyped `||` branch, a type parameter missing from `params`, a `->` dereference, or more than 32 types (the query then gets no type tags);
    - your `tags`.
- **`requestTag`** (next-sanity's name) is the [request tag](client.md#request-tags) of the query, after the client's `requestTagPrefix`. `tags` are Next cache tags.

Related helpers:

- **`isDraftMode()`** tells whether the current request has draft mode on.
- **`inferTypes(query, params?)`** (from `separe/next`) returns the types found in `_type == "x"`, `"x" == _type` and `_type in [...]`, and the types `params` gives `_type == $type` and `_type in $types`.
- **`isTypedQuery(query, params?)`** (from `separe/next`) is true when every subquery is restricted by type and nothing is dereferenced. A type test counts when it is a top-level `&&` condition of the filter, or in every branch of an `||`.

#### getDictionary

`getDictionary(locale, { prefix?, revalidate?, requestTag? })` reads the UI dictionary and returns `{ locale, tag, dir, messages, missing, t }`.

- It uses the tags `separe:<projectId>` and `separe:<projectId>:dictionary`. In draft mode it reads with the `serverToken` and no cache.
- Type the keys with the generated `DictionaryKey`: `getDictionary<DictionaryKey>(lang)`.

```tsx
const { t } = await getDictionary(lang)
// "Contact", links to /contact. A German page with pathnames: "Kontakt", /de/kontakt
return <Link href={localePath(routing, lang, '/contact')}>{t('nav.contact')}</Link>
```

#### Route helpers

These come from the same `defineLive` call. See [URLs and routing: Next.js](../../guides/urls-and-routing.md#9-nextjs).

- **`resolveRoute`**, **`separeStaticParams`**: the document of a path, and the paths to build.
- **`separeFeed({ path })`** answers a feed route handler. **`separeFeedAlternates({ path })`** gives `generateMetadata` its feed links ([Next.js: Feeds](../../guides/frameworks/nextjs.md#feeds)).
- **`separeSitemap()`** returns one file of the sitemap (`id` or `page`, else the first). **`separeSitemapPages({ sites })`** gives `generateSitemaps` its ids. **`separeSitemapXml({ base: '/sitemap' })`** is the index for a route that `/sitemap.xml` rewrites to ([Next.js: Sitemap](../../guides/frameworks/nextjs.md#sitemap)).

Details:

- They take a `requestTag` too. For `resolveRoute` it is a string, or a function of the resolved route that tags the document query ([per-page tags](../../guides/frameworks/nextjs.md#request-tags)).
- `createRouteHelpers({ client, serverToken?, tagPrefix? })` from `separe/next` builds them alone. They tag with `separe:<projectId>` and `separe:<projectId>:routes`, and send no tags for a client without a project id.
- `createSepareProxy` applies managed redirects from the snapshot first, then the `?lang=` strategy and `pathnames`. The `redirects` or `loadRedirects` options refresh the redirects.
- `createSepareProxy` picks the site by the `Host` header. `trustForwardedHost: true` reads the last entry of `X-Forwarded-Host` instead, only behind a proxy you run ([the host behind a proxy](../../guides/urls-and-routing.md#the-host-behind-a-proxy)).

#### SepareLive

**`SepareLive`** renders the client component with the project's coordinates and the `revalidateSepareTags` action. In draft mode it also passes `browserToken` and listens to draft changes; draft reads are not cached, so it only refreshes the route. See [Live content: Next.js](../../guides/frameworks/nextjs.md#live-content).

```tsx
// app/layout.tsx
<body>{children}<SepareLive /></body>
```

#### Exports of separe/next/live

- **`defineLive(options)`**: above.
- **`SepareLiveClient`**: the `'use client'` component. It renders nothing. Props:
  - `apiHost`, `useProjectHostname?`, `projectId`, `dataset`, `apiVersion?`;
  - `includeDrafts?`, `token?`, `tagPrefix?`;
  - `requestTagPrefix?`. `defineLive` passes the client's;
  - `revalidate?` (a server action), `refresh?` (default `true`), `debounceMs?` (default 150);
  - `onChange?`, `onError?`.
- **`revalidateSepareTags(tags, proof?)`**: the `'use server'` action. It expires up to 64 tags of the form `separe:<projectId>…` (or under `SEPARE_LIVE_TAG_PREFIX` when set) via `updateTag`.
  - with `SEPARE_LIVE_SECRET` or `SEPARE_PREVIEW_SECRET` set, it expires the tags of the validly signed events in `proof.events` (each event once per process) and nothing else. It returns `{ revalidated, rejected? }`. `rejected` counts requested tags that no event proves.
  - Without a secret (or with `SEPARE_LIVE_SECRET=off`), it expires the requested tags, at most 20 calls per second per process. Beyond that it returns `{ revalidated: [], throttled: true }`.
- **`verifiedLiveTags(events, secret, { prefix?, now? })`**: a `Set` of the tags (with `prefix`) that signed live events prove.
  - An event proves its tags when it has a valid `sig` for the project's preview secret, is at most 5 minutes old, and was not used before in this process. One call reads at most 64 events.
  - A `restart` proves the project's root tag `separe:<projectId>` (signed in its `tags`).
  - Tags are as Separe sends them, or with `prefix` in place of `separe:<projectId>`.
  - It has no Next dependency, so use it in other frameworks' endpoints too.
- `startLive`, `liveTagsFor` and `proofOf` are in [`separe/live`](#live-content-and-the-query-cache-any-framework).

**`createMissingKeysHandler({ client, token, enabled, lang? })`** (`separe/next`) returns a route handler for browser reporters (`endpoint`):

```ts
export const POST = createMissingKeysHandler(…)
```

- It adds the server-side `dictionary:register` token.
- It accepts at most 100 keys per request.
- It answers `404` unless `enabled`.
- It passes the server's answer or error through.
- It is rate-limited, because the route is public and spends the server's token: 20 requests a minute per client address and 200 in all, in memory per server instance. Over the limit it answers `429 rate_limited` with `Retry-After: 60`, and the reporter tries again later. Change it with `rateLimit: { perClient, total }`, or turn it off with `rateLimit: false`. The address is `X-Real-IP` or the first `X-Forwarded-For` entry, as your host sets them.

### defineEnableDraftMode

```ts
// app/api/draft-mode/enable/route.ts
import { defineEnableDraftMode } from 'separe/next'
import { client } from '@/lib/separe'
export const { GET, POST } = defineEnableDraftMode({ client, secret: process.env.SEPARE_PREVIEW_SECRET })

// app/api/draft-mode/disable/route.ts
import { defineDisableDraftMode } from 'separe/next'
export const { GET, POST } = defineDisableDraftMode()
```

Options:

- **`secret`**: the project's preview secret. A missing secret refuses every request.
- **`client`**: its `projectId` and `dataset` scope the Studio tokens.
- **`projectId`**, **`dataset`**: override the client's.
- **`redirectTo`**: default `/`.
- **`draftMode`**: for tests.

`defineDisableDraftMode({ redirectTo?, draftMode? })`.

The enable route runs the steps of [`enableDraftMode`](#draft-mode-any-framework), with two differences:

- It turns on Next's draft mode (`draftMode().enable()`) instead of setting the `separe-draft` cookie.
- It redirects to `redirect`, else to `redirectTo`.

The Studio's Preview and Presentation POST the token, so the routes export `POST`.

The disable route turns draft mode off, clears the perspective cookie and redirects the same way.

`previewPerspective()` (`separe/next`) returns the perspective of the current draft-mode request (from the cookie), or `drafts` when none was set.

### VisualEditing

```tsx
import { VisualEditing } from 'separe/next/visual-editing'
{(await draftMode()).isEnabled && <VisualEditing studioUrl={process.env.SEPARE_URL} />}
```

A client component that renders nothing and runs the [visual-editing overlay](../../guides/visual-editing.md). Props:

- **`studioUrl`**: default, the `studioUrl` in the stega markers. Messages are only exchanged with its origin.
- **`refresh`**: what the Studio's refresh does. Default `router.refresh()`, or a function, or `false`.
- The Studio's address bar navigates with `router.push(path)`.
- **`overlays`**: default `true`.
- **`zIndex`**.

The framework-free version is [`enableVisualEditing(options)`](#visual-editing-overlay).

### withSepareFirewall

Runs the project's website firewall rules in `proxy.ts` / `middleware.ts`, with no round trip per request. See [Firewall: on your website](../../self-hosting/firewall.md#on-your-website-nextjs).

```ts
withSepareFirewall(handler?, {
  apiUrl, projectId, token,   // a read token; or `snapshot` for a static rule set
  fallbackSnapshot?,          // bundled rules (`separe firewall pull`) until and whenever the CMS is unreachable
  revalidate?: 60,            // seconds between snapshot revalidations (ETag)
  timeoutMs?: 1500,           // wait for the first snapshot; fails open until then
  report?: true, reportInterval?: 30,
  getIp?, getCountry?, skip?, onDecision?, blockedResponse?, fetch?,
}): (request, event?) => Promise<Response>
```

With `fallbackSnapshot`, the rules apply from the first request (no wait for the CMS), and stay when the CMS cannot be reached. Fresh snapshots from the CMS replace them. See [Bundled snapshots](../../self-hosting/firewall.md#bundled-snapshots-for-static-and-edge-sites).

- Blocks answer `403`, and rate limits `429` with `Retry-After` (plain text). Override them with `blockedResponse`.
- In monitor mode nothing is blocked. Decisions are still counted and reported.
- Paths under `/_next/static/` are never checked.
- `firewallDecision(request, compileSnapshot(snapshot), { buckets })` is the pure decision, for custom middleware or tests.

Other frameworks: [createSiteFirewall](#website-firewall-any-framework), which `withSepareFirewall` is built on.

## Revalidation webhook handler

```ts
// app/api/revalidate/route.ts
import { createRevalidateHandler } from 'separe/next/revalidate'

export const POST = createRevalidateHandler({
  secret: process.env.SEPARE_WEBHOOK_SECRET!,
  tags: (body) => (body._type === 'post' && body.slug ? [`post:${body.slug}`] : []),
})

// or, reading SEPARE_WEBHOOK_SECRET at request time:
export { POST } from 'separe/next/revalidate'
```

`RevalidateHandlerOptions`:

- **`secret`** (required): Webhook secret, or a function returning it. A missing secret answers `500 missing_secret`.
- **`tags`**: Extra tags for a webhook body.
- **`projectId`** (default: `separe-project-id` header): The project whose tags (`separe:<projectId>:…`) the handler revalidates. Pin it when one site receives webhooks of several projects.
- **`tagPrefix`**: Replaces `separe:<projectId>`. Must match `defineLive`.
- **`revalidateTag`** (default: `next/cache`): Override (tests, custom caches). Called as `revalidateTag(tag, 'max')`.
- **`toleranceSec`** (default: `300`): Maximum signature age.

The handler verifies `separe-signature`, then revalidates the tags of [`webhookTags`](#other-webhook-exports) and your extra tags. It answers `{ "revalidated": [...] }`.

Errors:

- invalid signatures get `401 invalid_signature`;
- non-JSON bodies get `400 invalid_json`;
- a delivery without a project id (no `projectId` option, no header) gets `400 missing_project_id`.

Other frameworks import the same check from [`separe/webhooks`](#webhooks-any-framework). This module holds a lazy `import('next/cache')` that Vite-based builds cannot resolve, so import `separe/webhooks` outside Next.js. See [Webhooks](../../guides/webhooks.md#verifying-signatures).
