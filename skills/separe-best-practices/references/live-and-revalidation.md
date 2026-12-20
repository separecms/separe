# Caching, revalidation and live content

Published pages are cached; a signed webhook tells the site what changed when something is published, and the live stream updates pages people have open right now. Both speak the same vocabulary: **cache tags** that start with the project id.

**Jump to:** [Pick a strategy](#pick-a-strategy) · [Cache tags](#cache-tags) · [The query cache](#the-query-cache-any-framework) · [The revalidation webhook](#the-revalidation-webhook) · [Live content](#live-content) · [Scheduled content](#scheduled-content) · [Debugging stale content](#debugging-stale-content)

Docs: [Connect any frontend: caching and revalidation](../../../docs/guides/frontend-integration.md#caching-and-revalidation), [Webhooks](../../../docs/guides/webhooks.md), [Live content](../../../docs/guides/live-content.md). Next.js specifics: [nextjs](nextjs.md).

## Pick a strategy

| Strategy | How content updates | Fits |
|---|---|---|
| Framework data cache + webhook | The framework caches `fetch` by tag; the webhook route revalidates the tags | Next.js (`separeFetch`, `createRevalidateHandler`) |
| Query cache + webhook | `createQueryCache` holds results in the server process; the webhook drops entries by tag | Node servers: Astro, SvelteKit, Nuxt, React Router, Angular SSR |
| Query cache + live stream | `startLive` drops entries the moment content changes | Long-running servers (keep the webhook too) |
| CDN cache + purge | The webhook handler purges the CDN by tag or URL | Any host with a purge API |
| Time-based | Cache for N seconds | Simple sites; pages that depend on the clock |
| Static rebuild | The webhook calls the host's deploy hook | Static site generators ([static-sites](static-sites.md)) |

Usually two together: webhooks revalidate what nobody is looking at (and are retried when the site was down); live content refreshes open pages, drafts included.

## Cache tags

Every query response carries `cacheTags`:

| Tag | When |
|---|---|
| `separe:<projectId>:type:<type>` | For each `_type == "x"` or `_type in [...]` in the query |
| `separe:<projectId>:doc:<id>` | For documents near the top of the result (project `_id` to get them) |
| `separe:<projectId>:untyped` | The result can depend on any type (no type filter, a type filter only inside a projection, under `!` or in one branch of an or, a `_type == $param` the params do not give, a `->` join) |
| `separe:<projectId>:routes` | URLs changed (webhooks and the routing helpers) |
| `separe:<projectId>` | Everything (a `restart` of the live stream) |

A page that dereferences another type (the author's name on a post) depends on that type too: add it, e.g. `` tags: [`separe:${projectId}:type:author`] ``.

Incorrect: a tag without the project never matches what the webhook revalidates.

```ts
await separeFetch({ query: POST_QUERY, params, tags: ['separe:type:post'] })
```

Correct: build your own tags with the same prefix (or plain names such as `post:${slug}` that your handler adds).

```ts
await separeFetch({ query: POST_QUERY, params, tags: [`post:${slug}`, `separe:${projectId}:type:author`] })
```

## The query cache (any framework)

```ts
import { createQueryCache } from 'separe/live'

export const cache = createQueryCache({ max: 500 })
// published reads, cached under the response's cacheTags plus yours
const posts = await cache.fetch(client, POSTS_QUERY, { lang }, { tags: [] })
// on a webhook or live event
cache.invalidate(tags)   // the root tag `separe:<projectId>` drops everything
```

It lives in one process. Several instances or serverless functions need a shared cache or a CDN with the same tags. Draft reads never go through it.

## The revalidation webhook

1. **The route.**

   ```ts
   // Next.js: app/api/revalidate/route.ts
   import { createRevalidateHandler } from 'separe/next/revalidate'
   export const POST = createRevalidateHandler({ secret: () => process.env.SEPARE_WEBHOOK_SECRET, projectId: process.env.SEPARE_PROJECT_ID })
   ```

   ```ts
   // Any framework with Web Request/Response
   import { readWebhook } from 'separe/webhooks'

   export async function POST(request: Request) {
     const hook = await readWebhook(request, { secret: process.env.SEPARE_WEBHOOK_SECRET!, projectId: process.env.SEPARE_PROJECT_ID })
     if (!hook.ok) return hook.response   // 401 invalid_signature, 400 invalid_json, 500 missing_secret
     return Response.json({ revalidated: hook.tags, dropped: cache.invalidate(hook.tags) })
   }
   ```

   `readWebhook` verifies the signature against the **raw body** before parsing and refuses timestamps more than five minutes off. Never parse the JSON first and verify afterwards. Purge your CDN in the same handler if you use one.

2. **The webhook.** A person creates it in **Settings › API › Webhooks › New webhook** (a `POST /v1/projects/<project>/hooks` with an API token waits for a person's approval in the Inbox): URL `https://<site>/api/revalidate`, the dataset, events `published`, `unpublished`, `deleted`, projection `{_id, _type, "slug": slug.current}`. The signing secret is shown once; it becomes `SEPARE_WEBHOOK_SECRET` on the site ([Creating a webhook](../../../docs/guides/webhooks.md#creating-a-webhook)). Filters can fire only on relevant changes, e.g. `delta::changedAny(slug)` ([Filter on what changed](../../../docs/guides/webhooks.md#filter-on-what-changed)).

3. **Test it** once the site is deployed: **Send test** on the webhook (a signed `separe.test` body the route accepts) must return 200. **Deliveries** shows each request and the response; failed ones are retried.

Other languages verify the signature by hand: [Webhook verifiers](../../../docs/reference/webhooks.md#verifiers).

## Live content

The stream is Server-Sent Events: tags and document ids of each change, never content. Clients refetch through the normal query API.

| Where | Use |
|---|---|
| Next.js | `defineLive({ client, serverToken, browserToken })` and `<SepareLive />` once in the root layout ([nextjs](nextjs.md)) |
| A long-running server | `startLive({ client, revalidate: (tags) => cache.invalidate(tags) })` from `separe/live`, once per process |
| The browser | `client.live.events({ tags })`, or `EventSource` on `/p/<project>/v1/data/live/<dataset>` (anonymous, published only) |

```ts
const stream = client.live.events({ tags: [`separe:${projectId}:type:post`] })
for await (const event of stream) {
  if (event.type === 'change' || event.type === 'restart') await refresh()   // restart: changes were missed, refetch everything
}
// stream.close() on unmount
```

- The browser needs the site's origin under **Settings › API › CORS origins** (a person adds it, or `npx separe cors add https://www.example.com` with their admin token; that change waits for a person's approval in the Inbox).
- Drafts in the browser (`includeDrafts: true`) need a `content:read` browser token and draft mode only.
- A server-rendered page must drop its server cache entry before the browser refetches, or the browser gets the old page again.
- Limits: 20 open streams per token, user or IP (`429 too_many_connections`); a reverse proxy must not buffer the stream and must keep its read timeout above the 25-second ping.
- Endpoints that expire tags for the browser accept only tags proven by signed events (`verifiedLiveTags` from `separe/next/live`), which needs a preview secret on the project ([Verified revalidation](../../../docs/guides/live-content.md#verified-revalidation)).

## Scheduled content

No webhook fires when a clock passes: scheduled page-builder sections (`separe::visible()`), `publishedAt <= now()` filters and similar. Revalidate such pages on a timer as well (Next.js `export const revalidate = 300`). Scheduled publishing of documents and releases does fire webhooks.

## Debugging stale content

| Symptom | Cause and fix |
|---|---|
| Published, but the page is old | Check the webhook's deliveries; check that the page's tags match the handler's (same project id). |
| The handler returns 401 | `SEPARE_WEBHOOK_SECRET` differs from the webhook's secret, or the body was parsed and re-serialized before verification. |
| Pages refresh but show old content | The query is not tagged with what changed: add the type tags of dereferenced types. |
| Live refresh stopped after an upgrade | The site checks signatures but the project has no preview secret; set one with the same value as the site's. |
| `403 cors` in the console | Add the origin to CORS origins. |
| Empty result | The document is only a draft; run the query with `npx separe documents query` to see what visitors see. |
