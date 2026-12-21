---
updated: 2026-12-21
---

# Live content

Separe tells clients when content changes, the moment it changes. This page explains the live stream, who sees which changes, and how websites, the Studio and agents use it. For the code in your framework, read [Connect any frontend: live updates](frontend-integration.md#live-updates).

- A website refreshes the page a visitor is looking at, and a preview follows the editor's typing.
- The Studio shows that a colleague just changed the document you have open.
- An agent waits for a reviewer's edit instead of polling.

It works like Sanity's Live Content API: a Server-Sent Events stream of **cache tags and document ids**, never document content. Every client refetches what it needs through the normal, cached query API.

**On this page**

- [How it works](#how-it-works)
- [The stream](#the-stream)
- [Who sees which changes](#who-sees-which-changes)
- [JavaScript client](#javascript-client)
- [Servers in any framework](#servers-in-any-framework)
- [Verified revalidation](#verified-revalidation)
- [Studio](#studio)
- [Agents](#agents)
- [Limits and deployment](#limits-and-deployment)
- [Live content or webhooks?](#live-content-or-webhooks)
- [Troubleshooting](#troubleshooting)

## How it works

Every committed write becomes one change event with the cache tags of the touched documents. A write is a Studio autosave, a publish, an API mutation or an agent's edit. Subscribers receive the event within milliseconds and decide what to refetch.

```mermaid
sequenceDiagram
  participant E as Editor or agent
  participant T as Separe
  participant S as Website (browser)
  participant N as Site server
  S->>T: GET /data/live/production (SSE, stays open)
  E->>T: publish "hello-world"
  T-->>S: change { tags: [separe:k3v9x2ab:type:post, separe:k3v9x2ab:doc:hello-world, …] }
  S->>N: revalidate those tags
  N->>T: GET /data/query (fresh result)
  S->>N: refresh the page
```

The event names the same tags that query responses (`cacheTags`), CDN headers (`Cache-Tag`, `Surrogate-Key`) and `separeFetch` use. One vocabulary covers the in-process query cache, the CDN, Next's data cache and live updates.

## The stream

1. Open the stream. Published changes need no token:

   ```bash
   curl -N "https://cms.example.com/p/$PROJECT/v1/data/live/production"
   ```

   Draft changes need a token:

   ```bash
   curl -N "https://cms.example.com/p/$PROJECT/v1/data/live/production?includeDrafts=true" \
     -H "Authorization: Bearer $TOKEN"
   ```

2. Publish a document in the Studio. A `change` event arrives:

   ```text
   retry: 3000

   event: welcome
   data: {"type":"welcome","projectId":"k3v9x2ab","dataset":"production",…,"pingSeconds":25}

   id: mw6ftjzq0mop-42
   data: {"type":"change","id":"mw6ftjzq0mop-42","tags":[…],"documentIds":["hello-world"],…}
   ```

   The `data` of the change event, formatted:

   ```json
   {
     "type": "change",
     "id": "mw6ftjzq0mop-42",
     "tags": [
       "separe:k3v9x2ab:ds:production",
       "separe:k3v9x2ab:untyped",
       "separe:k3v9x2ab:type:post",
       "separe:k3v9x2ab:doc:hello-world",
       "separe:k3v9x2ab:routes"
     ],
     "documentIds": ["hello-world"],
     "perspective": "published",
     "at": "…"
   }
   ```

### What a change event says

- **`tags`** say what to revalidate:
  - `separe:<projectId>:type:<type>` and `separe:<projectId>:doc:<id>` per changed document;
  - `separe:<projectId>:untyped`, always;
  - the dataset tag;
  - `separe:<projectId>:routes` when published content changed.

  Every tag starts with the project, so sites and CDNs shared by several projects never mix them up ([Cache tags carry the project](../self-hosting/performance-and-caching.md#cache-tags-carry-the-project)).
- **`documentIds`** are the ids as stored, for example `drafts.hello-world` for a draft edit.
- **`perspective`** is `published` when published content changed, and `drafts` when only drafts did.
- **`scope: "dataset"`** marks bulk changes without a document list: an import, a snapshot restore, files edited on disk, or one write that touches more than 1,000 documents. Refetch everything.
- **`sig`** signs the event when the project has a preview secret ([Verified revalidation](#verified-revalidation)).

Besides `change` there are `welcome`, `ping`, `restart`, `reconnect` and `goaway`. `change` is the default `message` event, so `EventSource.onmessage` gets it. Every event and field is in the [HTTP API reference](../reference/http-api/querying.md#live-content). Fields are only ever added.

## Who sees which changes

The stream has the query endpoint's access rules. Every subscriber only hears about documents it could read itself.

- **Anonymous callers** get the `published` perspective of a public dataset. They never hear of draft edits, private types (form submissions) or private assets, not even as a count.
- **`drafts` and `raw`** need `content:read`. Events then also carry `transactionId` and `author`.
- **Tokens whose `types.read` does not name a private type**, and roles with a read list, hear only about what they may read, on every perspective.
- **Write-only tokens** get `403 write_only_token`.

Credentials are checked again at every ping. When a token is revoked, a session ends or a role loses `content:read`, the stream gets `goaway` and closes.

## JavaScript client

Use `client.live.events()` in browsers, Node and edge runtimes:

```ts
for await (const event of client.live.events({ includeDrafts: true })) {
  if (event.type === 'change') await refetch(event.tags)
  if (event.type === 'restart') await refetch()
}
```

- It uses fetch streaming, so a token can be sent. `EventSource` cannot send one.
- It reconnects with `Last-Event-ID` when the connection drops.
- It notices stalled connections from the ping interval.
- Refetch on `change`, and refetch everything on `restart`.
- `tags` narrows the stream to change events that carry one of these cache tags.
- Stop with `stream.close()` or an `AbortSignal` (`signal`).

A browser on another origin needs that origin under **Settings › API › CORS origins**.

The loop, the `EventSource` version and how each framework refreshes the page are in [Connect any frontend: live updates](frontend-integration.md#live-updates). The options are in [SDK: live.events](../reference/sdk/client.md#methods).

## Servers in any framework

A long-running server (Astro, SvelteKit, Nuxt, React Router, Hono) can drop its cached queries the moment content changes. Use `startLive` and `createQueryCache` from `separe/live` ([live invalidation](frontend-integration.md#caching-and-revalidation)). A `restart` drops the whole cache.

Next.js sites use `<SepareLive/>`. It revalidates through a server action and refreshes the page ([Next.js: live content](frameworks/nextjs.md#live-content)).

## Verified revalidation

A public endpoint that expires cache tags for the browser can be called by anyone with any arguments. The Next.js server action is one, and so is a route of your own. So that strangers cannot empty your cache, such an endpoint expires only tags it can prove came from the live stream:

1. **Separe signs events.** When the project has a preview secret (**Settings › Websites › Draft preview**), Separe adds `sig` to every change and `restart` event. It is an HMAC-SHA256 over the event's id, time, scope and tags. The key is derived from the preview secret, so live signatures stay apart from draft-mode tokens ([the algorithm](../reference/http-api/querying.md#live-content)).
2. **The browser sends the signed events with the tags.** `startLive` passes them to `revalidate(tags, { events })`. `proofOf(event)` picks the signed fields of one event.
3. **The endpoint checks them** with `verifiedLiveTags(events, secret, { prefix })` from `separe/next/live`, which has no Next dependency.
   - It returns the tags of each validly signed event at most 5 minutes old.
   - Each event counts only once per server process. Several open tabs send the same event, and the first does the work.
   - The signed events decide what expires, not the requested tags. A replayed event cannot be used up without expiring its tags.
   - A `restart` carries the project's signed root tag `separe:<projectId>`, so everything is fetched again, once per stream position.
4. **Tags no event proves are not expired.** Every signed event works once, so the work stays bounded by real content changes and needs no rate limit.

A site that checks signatures expires nothing for unsigned events. The Next.js settings (`SEPARE_PREVIEW_SECRET`, `SEPARE_LIVE_SECRET`) are in [Next.js: live content](frameworks/nextjs.md#live-content).

## Studio

The Studio keeps one stream per open project and dataset, with perspective `raw` and the session cookie.

Only the browser tab in front holds it. A browser opens at most six connections to a server over HTTP/1.1, shared by all its tabs, so a hidden tab closes its streams. When you come back to it, it connects again and shows what changed meanwhile.

If you work with several Studio windows side by side, serve Separe over HTTPS with HTTP/2 ([Deployment](../self-hosting/deployment.md)): the six-connection limit does not apply there. Each visible window holds two streams, this one and the Inbox's.

- **Lists** refresh when documents of their type change elsewhere: the Content lists, the dashboard overview, the issues report and the history view.
- **The open document** follows edits made in another tab, by another user or by an agent. A quiet bar under the header says who changed it, such as "Jana updated this document · just now" or "You (another tab)". The form shows the new version. The tab's own autosaves never show the bar.
- **Unsaved local edits are never overwritten.** Your edits stay in the form. Fields you did not touch take the other version; a field you are editing gets the other change merged into yours. This includes what you type while the new version is still loading. [Collaboration](collaboration.md) has the rules, presence and conflicts.
- **Presence.** The Studio's stream carries `presence=dataset`: the editor shows who else has the document open, in which field and where their caret is, and document lists show who is in each document ([HTTP API: Presence](../reference/http-api/querying.md#presence)).
- **Media** follows too. Files uploaded, imported, edited or deleted elsewhere appear without a reload in the open media library, a file's page (with its Usage tab), the pickers and image fields. Unsaved edits on a file's page are kept with a "changed elsewhere" note ([Images and media](images-and-media.md)).

## Agents

Agents connect over MCP, which is request/response. Instead of holding a stream, they long-poll with the read-only tool `wait_for_changes`:

```json
{
  "name": "wait_for_changes",
  "arguments": { "since": "mw6ftjzq0mop-42", "types": ["post"], "timeoutSeconds": 30 }
}
```

- It returns as soon as a change the credential may see happens.
- Otherwise it returns after `timeoutSeconds` with `timedOut: true`. The default is 25, at most 55.
- Pass the returned `cursor` back as `since`, and no change is lost between calls.
- `restart` means the cursor is too old or the server restarted. Re-read what you care about.
- It listens to `drafts` by default. Pass `perspective: "published"` for published changes only.
- A waiting call holds one of the credential's live connection slots ([limits](#limits-and-deployment)).

Typical uses: re-check a draft after a reviewer edited it, start a translation when the source is published, or keep a summary up to date.

Agents outside MCP can read the SSE stream directly. Reference: [MCP tools: live content](../reference/mcp-tools/core-tools.md#live-content).

## Limits and deployment

- **Resume.** Every event has an id. After a dropped connection, `EventSource` and `client.live.events()` reconnect with `Last-Event-ID`. The server replays what they missed, filtered for them.
  - Each dataset keeps its last 500 events.
  - A client that was away longer, or across a server restart, gets `restart` instead. Refetch everything, then continue.
  - After an hour, on shutdown, or for a reader that stopped reading, the server sends `reconnect`, and clients resume.
- **Connections.** Waiting `wait_for_changes` calls count as connections. Beyond these limits the answer is `429 too_many_connections`:
  - at most 20 open streams per token, user or anonymous IP (`SEPARE_LIVE_MAX_PER_CLIENT`; an IPv6 /64 is one IP);
  - at most 2000 per instance (`SEPARE_LIVE_MAX_CONNECTIONS`);
  - anonymous readers together get at most 90% of the instance limit, so members and tokens always keep slots for the Studio, presence and agents.

  A Next.js site opens one stream per visitor tab. Size the instance limit for your concurrent visitors: they get 90% of it.
- **Reverse proxies.** The stream sends `X-Accel-Buffering: no` and a `ping` every 25 seconds. Keep the proxy's read timeout above it ([Deployment](../self-hosting/deployment.md#reverse-proxy-and-tls)).
- **One process.** The event hub lives in memory, so the process that takes the writes serves the streams ([Deployment: scaling](../self-hosting/deployment.md#scaling)).

Costs, headers and the exact limits are in [HTTP API: live content](../reference/http-api/querying.md#live-content).

## Live content or webhooks?

Both, usually.

- Signed, retried [webhooks](webhooks.md) revalidate the site's cache when nobody is looking, and purge CDNs.
- Live content updates the pages people have open right now, drafts included. It needs no public endpoint on the site.

## Troubleshooting

- **`401 unauthorized` with `includeDrafts`.** Draft changes need a token with `content:read`. In Next.js, set `browserToken` and enable draft mode.
- **`403 cors` in the browser console.** Add the site's origin under **Settings › API › CORS origins**. A wildcard origin only allows anonymous (published) streams.
- **`429 too_many_connections`.** Too many tabs or processes share one token, user or IP.
  - Share one stream per tab, and close streams you no longer read.
  - Or raise `SEPARE_LIVE_MAX_PER_CLIENT`.
  - For agents: too many `wait_for_changes` calls wait at once with one credential. Run one wait loop per dataset, and pass `cursor` as `since`.
- **Live changes do not refresh cached pages.** The site checks signatures (`SEPARE_PREVIEW_SECRET` or `SEPARE_LIVE_SECRET` is set), but the events carry none. Give the project a preview secret with the same value. `revalidateSepareTags` returns `rejected` for unproven tags.
- **Events arrive in bursts or late.** A proxy buffers the response. nginx honours `X-Accel-Buffering: no`. Other proxies need buffering off for `/p/*/v1/data/live/*`.
- **The stream ends every minute or two.** The proxy's read timeout is below the ping interval of 25 seconds. Raise it.
- **Pages refresh but show old content.** The query is not tagged with what changed.
  - Use `separeFetch`. It adds `separe:<projectId>:untyped` for untyped queries.
  - Or add the tags yourself as `separe:<projectId>:…`. A tag without the project (`separe:type:post`) never matches.
  - A custom `tagPrefix` needs `SEPARE_LIVE_TAG_PREFIX` on the site.
- **A form submission did not trigger an event for the website.** This is by design. Private types never reach callers that cannot read them.
