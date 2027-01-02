---
updated: 2027-01-02
---

# Performance and caching

Put a CDN in front of Separe, for the API and for media (like Sanity's `cdn.sanity.io`), size a server and tune slow queries. The page also explains how Separe's caches work and expire.

The measured numbers at 1,000, 10,000 and 50,000 documents, on SQLite and Postgres, are in the [benchmarks reference](../reference/benchmarks.md). To choose between SQLite and Postgres, read [Storage: which backend for which site](storage.md#which-backend-for-which-site).

**On this page**

- [How a read is served](#how-a-read-is-served)
- [Configuration](#configuration)
- [CDN setup](#cdn-setup)
- [Media CDN](#media-cdn)
- [Image delivery without a CDN](#image-delivery-without-a-cdn)
- [Tuning](#tuning)
- [Capacity guidance](#capacity-guidance)
- [Monitoring](#monitoring)
- [The query result cache](#the-query-result-cache)
- [HTTP caching](#http-caching)
- [Query limits](#query-limits)
- [Studio at scale](#studio-at-scale)

## How a read is served

```mermaid
flowchart LR
  R[GET /data/query] --> A{Access check}
  A -- denied --> E[401 / 403]
  A --> V[View for this principal<br/>dataset · generation · perspective · scope]
  V --> C{Query cache}
  C -- hit --> H[Headers: ETag, Cache-Control, tags]
  C -- miss --> Q[Evaluate on the in-memory view] --> S[Store result] --> H
  H --> N{If-None-Match?}
  N -- matches --> X[304]
  N --> B[200 + body]
```

1. **Access.** The principal (anonymous, API token, Studio session) is resolved and checked first. A request that would be refused is refused before any cache is consulted.
2. **View.** Every dataset is mirrored in memory. The principal reads a *view* of it: the perspective (`published`, `drafts`, `raw` or a release), filtered to what it may see.
   - Anonymous callers and other non-readers never see private types. Custom roles see their types.
   - A view belongs to one *generation* of the dataset. Every commit starts a new generation.
   - A commit does not make the next read build the views again. The views of the new generation are made from the previous ones and the documents the commit changed, with the indexes queries built on them. Changes the server does not follow document by document build the views again on the next read: a large write (more than 4,096 documents or a quarter of the dataset, as most imports and restores are), a dataset copy, a write by another process, a write that was rolled back, and more than 32 writes with no read between them.
   - What follows a commit: the views of every reader (custom roles with a type scope too), release views, the counts per type, the page trees, term hierarchies and translation groups, and the value, reference, word and sorted indexes.
   - A few views are built again after some commits:
     - views that show or hide private files, after a commit that changes a note, a private file or a reference to one;
     - release views, after a commit that changes a document the release holds or a document with its own visibility setting;
     - a page tree or a term hierarchy, after a commit that changes a document of its type.
3. **Query cache.** The result is looked up by the view it would be computed on, plus the query, the parameters and the settings that influence evaluation ([The query result cache](#the-query-result-cache)).
4. **Evaluation** (on a miss) runs in memory. `_type` filters only scan that type. Equality filters on fields use a value index. `order(...)[0...n]` keeps only the first `n`, and a list of one type sorted by its own fields reads its documents in sorted order from a sorted index.
5. **Headers.** A strong `ETag`, `Cache-Control` and CDN tags ([HTTP caching](#http-caching)). A matching `If-None-Match` returns `304` without a body.

## Configuration

Each project sets its caching in `settings.cache`. The server has one variable for the query cache's memory, `SEPARE_QUERY_CACHE_MAX_MB` (default 64; `0` turns the cache off for the whole server). See the [configuration reference](../reference/configuration.md#limits).

- **`query`** (default `true`): the in-process result cache for the project. `false` turns it off.
- **`ttl`** (default 300): the longest life of a cached result, in seconds. A project can only shorten it.
- **`maxAge`** (default 60): the browser lifetime of public responses, in seconds.
- **`sMaxAge`** (default: the value of `maxAge`): the CDN lifetime of public responses. Raise it when the purge hook is set up.
- **`staleWhileRevalidate`** (default 600): how long a stale response may be served while it is refreshed, in seconds.
- **`purge`**: the CDN purge on publish. See [CDN setup](#cdn-setup).

The defaults suit most sites, so the Studio has no form for them. A project whose `maxAge`, `sMaxAge` or `staleWhileRevalidate` is not the default shows the times in **Settings › API › Connections**.

Set a project's values with a `PATCH`:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "settings": {
      "cache": {
        "maxAge": 30,
        "sMaxAge": 3600,
        "staleWhileRevalidate": 86400,
        "purge": {
          "provider": "cloudflare",
          "zoneId": "023e105f4ecef8ad9ca31a8372d0c353",
          "apiToken": "env:CF_PURGE_TOKEN"
        }
      }
    }
  }'
```

`settings.cache` deep-merges like every setting:

- Send only the keys you change.
- `null` clears one key: `{ "cache": { "sMaxAge": null } }`.
- `{ "cache": null }` removes it all.
- Invalid values return `400 invalid_cache_settings` with a hint.

## CDN setup

Without a CDN, Separe answers every request itself. The query cache makes repeated queries cheap, and `stale-while-revalidate` lets browsers reuse responses. A CDN adds geographic caching and absorbs traffic spikes.

Point the CDN at the Separe origin, then:

1. **Cache the API paths** according to the origin's `Cache-Control`. The CDN lifetime is `s-maxage`. The paths:

   ```text
   /p/*/v1/data/query/*
   /p/*/v1/data/doc/*
   /p/*/v1/routes/*
   ```

2. **Bypass** the cache when the request has an `Authorization` header or a `Cookie`. Separe marks those responses `private`, but bypassing keeps tokens and sessions away from the cache entirely.
3. **Cache `/images/*` and `/files/*` for a year.** Add `Accept` to the cache key for plain image URLs ([optimized delivery](#image-delivery-without-a-cdn)) and for `auto=format` image URLs. Better: give media a host of its own, as Sanity does ([Media CDN](#media-cdn)).
4. **Optionally let Separe purge on publish** (below). Then raise `sMaxAge`, for example to an hour or a day.

**Next.js sites.** Next's data cache, with tag revalidation through a [webhook](../guides/frameworks/nextjs.md#cache-tags-and-revalidation), already caches every query at the site. A CDN in front of Separe then mainly helps other clients (mobile apps, other sites) and build-time bursts. Both use the same tag names.

### Purge on publish

Set `settings.cache.purge` ([Configuration](#configuration)). Every publish, unpublish or delete of a non-private document in a public dataset then triggers a purge.

- Commits within 250 ms are combined into one request.
- Failures are retried after 1, 4 and 10 seconds, and shown in the [cache status](#monitoring).
- A purge never delays or fails a write.
- Draft edits and private documents (form submissions) never purge.

**Secrets are never stored in settings**, because project members can read settings. `apiToken` and secret-looking headers must be `env:NAME` references to variables in the server environment.

- **Only instance admins** set or change an `env:` reference (`403 env_reference_forbidden` for everyone else, also in a [settings file](../guides/settings-as-code.md) push). A purge request sends the variable's value to the URL in the settings, so a project admin must not choose which variable that is. Project admins can still change the other purge settings, and imports and restores never bring in new references.
- **Only purge variables resolve:** names that start with `CDN_`, `PURGE_`, `SEPARE_PURGE_`, `CF_`, `CLOUDFLARE_` or `FASTLY_`, or contain `_PURGE`. Any other name is refused (`400 invalid_cache_settings`), and Separe's own variables (`SEPARE_SECRET_KEY`, `SEPARE_DATABASE_URL`, …) are never sent.

The `scope` decides which tags are purged:

- **`dataset`** (default): purges `separe:<projectId>:ds:<dataset>`. Always correct, and every publish empties the dataset's cached responses. Right when publishes are rare.
- **`tags`**: purges these tags of the changed documents. It keeps unrelated responses cached.

  ```text
  separe:<projectId>:type:<type>
  separe:<projectId>:doc:<id>
  separe:<projectId>:untyped
  ```

  A response that shows another type through `->`, such as an author's name on a post list, is tagged `separe:<projectId>:untyped`. So it is purged on every change.

### Purge with Cloudflare

1. Create an API token with the *Cache Purge* permission for the zone.
2. Set it as `CF_PURGE_TOKEN` in the server environment.
3. Set the purge settings:

   ```json
   {
     "provider": "cloudflare",
     "zoneId": "023e105f4ecef8ad9ca31a8372d0c353",
     "apiToken": "env:CF_PURGE_TOKEN"
   }
   ```

4. Add a Cache Rule for the API paths:
   - *Eligible for cache*;
   - *Edge TTL: use cache-control header*;
   - a bypass when `http.request.headers.names` contains `authorization`, or the request has a cookie.

Separe calls `POST https://api.cloudflare.com/client/v4/zones/<zoneId>/purge_cache` with `{ "tags": [...] }`, 30 tags per request.

Purging by `Cache-Tag` must be available on your plan. If it is not, use a generic webhook (for example a Worker) that purges everything, or rely on a short `sMaxAge`.

### Purge with Fastly

1. Make sure requests with credentials are passed. For example, in `vcl_recv`:

   ```vcl
   if (req.http.Authorization || req.http.Cookie) { return(pass); }
   ```

2. Set the purge settings:

   ```json
   {
     "provider": "fastly",
     "serviceId": "SU1Z0isxPaozGVKXdv0eY",
     "apiToken": "env:FASTLY_PURGE_TOKEN",
     "scope": "tags"
   }
   ```

Fastly reads `Surrogate-Key` from the response. Separe calls `POST https://api.fastly.com/service/<serviceId>/purge` with `Fastly-Key` and a `Surrogate-Key` header listing the tags, up to 256 per request.

### Purge with a generic webhook

For any other CDN, a reverse proxy cache or your own worker. Separe POSTs JSON to `url`, with the configured headers.

The purge settings:

```json
{
  "provider": "generic",
  "url": "https://purge.example.com/separe",
  "headers": { "X-Purge-Key": "env:PURGE_KEY" }
}
```

The body it sends:

```json
{
  "event": "purge",
  "projectId": "k3v9x2ab",
  "dataset": "production",
  "tags": ["separe:k3v9x2ab:ds:production"],
  "surrogateKeys": ["separe:k3v9x2ab:ds:production"],
  "documents": [{ "_id": "post-1", "_type": "post" }],
  "at": "2026-11-06T12:00:00.000Z"
}
```

## Media CDN

Sanity serves assets from a separate CDN host:

```text
https://cdn.sanity.io/images/<projectId>/<dataset>/<hash>-<w>x<h>.<ext>
```

They are transformed on the fly from URL parameters, and cached at the edge for good, because a changed file gets a new URL.

Separe produces the same URLs, served by the Separe server. They can live on a host of their own (`SEPARE_MEDIA_URL`), which you put behind any pull CDN. Separe stays the origin: it stores the files, transforms images and answers cache misses. The CDN does the edge caching.

### Setting it up

1. Pick a host name for media, for example `cdn.example.com`, and set it on the server. Set `SEPARE_MEDIA_HOSTS` only when the CDN pulls from an origin name of its own ([Bunny](#bunny), [CloudFront](#cloudfront)).

   ```bash
   SEPARE_MEDIA_URL=https://cdn.example.com
   SEPARE_MEDIA_HOSTS=media-origin.example.com
   ```

   Restart Separe. New uploads get `https://cdn.example.com/images/…` URLs. `separe-server doctor` checks the value.
2. Set up the CDN ([Cloudflare](#cloudflare), [Bunny](#bunny), [CloudFront](#cloudfront)), so that the media host reaches the Separe server.
3. Rewrite the URLs of assets uploaded before. Old URLs keep working on the CMS address in the meantime.

   ```bash
   # The plan
   npx separe api POST media/rewrite-urls --data '{"dryRun": true}' \
     --url https://cms.example.com --project <id> --token <admin token>

   # Rewrite
   npx separe api POST media/rewrite-urls \
     --url https://cms.example.com --project <id> --token <admin token>
   ```

   Over HTTP, this is `POST /v1/projects/<id>/media/rewrite-urls`. Agents call it with `call_api`.
4. In the website, add `mediaUrl: 'https://cdn.example.com'` to `createClient(...)`, or `baseUrl` to `createImageUrlBuilder`. Then URLs built from a raw `asset._ref` use the CDN too. URLs from dereferenced assets (`asset->url`, `separe::imageUrl()`) already do.
5. Check it. The first request should answer `200` with `cache-control: public, max-age=31536000, immutable`, `vary: Accept` and no `set-cookie`, and your CDN's HIT header on the second request. The second command should print `404`, because the media host serves nothing else.

   ```bash
   curl -sI "https://cdn.example.com/images/<projectId>/production/<file>?w=400&auto=format" \
     -H 'Accept: image/avif,image/webp'
   curl -s -o /dev/null -w '%{http_code}\n' https://cdn.example.com/admin/
   ```

### What the media host does

Separe recognises the media host by the `Host` header: the host of `SEPARE_MEDIA_URL`, plus `SEPARE_MEDIA_HOSTS`.

- It serves only `GET` and `HEAD` of `/images/…`, `/files/…` and `/thumbs/…`.
- The Studio, API, MCP, OAuth, sign-in, `/llms.txt` and signed private files answer `404`.
- It reads no cookie or `Authorization` header, never sets a cookie, and adds `Access-Control-Allow-Origin: *`.
- These hosts pass the `SEPARE_ALLOWED_HOSTS` check.
- The CMS host keeps serving the same paths.

### What every CDN needs

- **Reach the media host, not the CMS host.** There are two ways:
  - the CDN sends the visitor's host name to the origin (`Host: cdn.example.com`), as Cloudflare does;
  - or it pulls from an origin name of its own, such as `media-origin.example.com`, that points at the same server and is listed in `SEPARE_MEDIA_HOSTS`. Bunny and CloudFront send the origin's name.

  Do not use the CMS host name (`cms.example.com`) as the origin. The CDN would then proxy every path, the Studio and the API included, under `cdn.example.com`. If you must, allow only `/images/*`, `/files/*` and `/thumbs/*` at the CDN.
- **The reverse proxy accepts the name.**
  - Caddy: list it next to the CMS host (`cms.example.com, media-origin.example.com {`). Caddy passes the `Host` header through, and gets a certificate for both.
  - nginx: add it to `server_name`, and keep `proxy_set_header Host $host`.
- **Cache key: the full URL, query string included.** Every size and format is its own URL (`?w=800&h=450&fit=crop&auto=format`). Do not sort, strip or ignore query parameters.
- **Respect `Cache-Control`.**
  - Originals and transforms are `public, max-age=31536000, immutable`.
  - A WebP answer while the AVIF of a size is made is `public, max-age=60` with `X-Image-Fallback: webp` ([Under load](../guides/images-and-media/images.md#under-load)). A fallback under load is `no-store`. Keep both short or not at all.
  - PDF and video previews (`/thumbs/…?v=<hash>`) are `max-age=86400`.
  - Errors are not cacheable for long. Set a short negative-cache TTL (a minute), so a 404 for a file that is uploaded a moment later does not stick.
- **`auto=format` needs `Vary: Accept`.** Separe picks AVIF or WebP from the `Accept` header, and says `Vary: Accept`.
  - This also applies to plain image URLs without parameters, which serve an optimized rendition ([Image delivery without a CDN](#image-delivery-without-a-cdn)).
  - A CDN that ignores `Vary` would hand AVIF to browsers that cannot show it.
  - Either let the CDN vary on `Accept` (ideally normalised to `avif`, `webp` or other), or build URLs with an explicit `fm=webp` instead of `auto=format`.
- **No cookies.** The media host never sets one. Configure the CDN not to forward cookies, so they cannot split the cache.
- **Purging.** Asset URLs are content hashes. A new file (also **Replace file**) gets a new URL, so nothing has to be purged.
  - When a file is deleted, its cached copies stay at the edge until they expire.
  - Every asset response carries `Cache-Tag` and `Surrogate-Key: separe:<projectId>:asset:<sha1>`.
  - When [`settings.cache.purge`](#cdn-setup) is configured, Separe purges that tag as soon as the file itself is deleted. That works with Cloudflare where purge by tag is available, with Fastly, or with a generic webhook whose `tags` your worker maps to the paths `/images/<projectId>/<dataset>/<sha1>*`, `/files/…` and `/thumbs/…`.
  - Otherwise, purge those paths by hand when a file must disappear at once (a takedown).

### Cloudflare

1. **DNS.** Add `cdn` as an A/AAAA record (or a CNAME to the CMS host) pointing at the Separe server, **Proxied**. Cloudflare sends `Host: cdn.example.com`, so `SEPARE_MEDIA_HOSTS` is not needed.
2. **TLS.** Set the SSL/TLS mode to *Full (strict)*. The origin needs a certificate for `cdn.example.com`: a Cloudflare Origin CA certificate in the reverse proxy, or Caddy with the DNS challenge. An HTTP challenge cannot pass the proxy reliably.
3. **Cache Rule** for *Hostname equals `cdn.example.com`*:
   - *Eligible for cache*;
   - *Edge TTL: use cache-control header if present*;
   - *Browser TTL: respect origin*;
   - a cache key with the whole query string (the default).
4. **Formats.** Cloudflare does not vary its cache on `Accept` unless *Vary for Images* is turned on for your image extensions (paid plans). Without it, use `fm=webp` (or `fm=avif`) in your image URLs instead of `auto=format`. Leave Cloudflare's own image resizing off, because Separe already did it.
5. **Purge.** `settings.cache.purge` with `provider: "cloudflare"` ([CDN setup](#cdn-setup)) purges `separe:<projectId>:asset:…` tags on delete.

### Bunny

1. **Origin name.** Add `media-origin.example.com` pointing at the Separe server. Put it in `SEPARE_MEDIA_HOSTS`, and next to the CMS host in the reverse proxy.
2. **Pull zone.** Set the origin URL to `https://media-origin.example.com`, with *Forward Host Header* off. Add the custom hostname `cdn.example.com` with Bunny's free certificate, and set `SEPARE_MEDIA_URL=https://cdn.example.com`.
3. **Caching:**
   - *Cache expiration time: Respect origin cache-control*;
   - *Query string vary* on. *Query string sort* off is fine, because Separe's builder writes a fixed order;
   - *Disable cookies* on;
   - for `auto=format`, turn on Bunny's vary by WebP/AVIF support, or use `fm=webp`;
   - leave Bunny Optimizer off for this zone.
4. **Purge.** Bunny has no tags. Purge URLs with a wildcard through its API, by hand or from a generic purge webhook:

   ```text
   https://cdn.example.com/images/<projectId>/<dataset>/<sha1>*
   ```

### CloudFront

1. **Origin name.** As for Bunny, put `media-origin.example.com` in `SEPARE_MEDIA_HOSTS` and in the reverse proxy. Set the CloudFront origin to that name, *HTTPS only*.
2. **Distribution:**
   - alternate domain name `cdn.example.com`, with an ACM certificate (us-east-1);
   - viewer protocol *Redirect HTTP to HTTPS*;
   - allowed methods *GET, HEAD*, plus *OPTIONS* for CORS preflights.
3. **Cache policy** (custom):
   - minimum TTL 0, default 86400, maximum 31536000, so the origin's `Cache-Control` decides;
   - query strings *All*;
   - cookies *None*;
   - headers *None*, or `Accept` when you use `auto=format`. Normalise it with a CloudFront Function to `image/avif`, `image/webp` or nothing, so the cache does not split per browser.

   Do not attach an origin request policy that forwards `Host` (the origin name is what Separe recognises) or cookies.
4. **Purge.** CloudFront has no tags. When a file must disappear, create an invalidation for `/images/<projectId>/<dataset>/<sha1>*`, and for `/files/…` and `/thumbs/…`.

### How Separe maps to Sanity's asset CDN

- **Upload.** Sanity uses the Assets API (`POST /assets/images/<dataset>`). Separe uses `POST /p/<projectId>/v1/assets/images/<dataset>` (and `/files/`, `/import/`), or MCP `upload_asset`.
- **Asset documents.** Sanity has `sanity.imageAsset` and `sanity.fileAsset` with metadata. Separe has `separe.imageAsset` and `separe.fileAsset`, with the same metadata ideas: dimensions, palette, LQIP.
- **Ids.** Sanity derives the id from a content hash (`image-<hash>-<w>x<h>-<ext>`), and the same bytes are one asset. Separe uses `image-<sha1>-<w>x<h>-<ext>`, deduplicated per dataset.
- **URLs.** Sanity serves `https://cdn.sanity.io/images/<projectId>/<dataset>/<file>` and `/files/…`. Separe serves `<SEPARE_MEDIA_URL>/images/<projectId>/<dataset>/<file>` and `/files/…`. Without a media URL, they are on the site address.
- **The `url` field.** Both put an absolute `url` on the asset document. Separe builds it from `SEPARE_MEDIA_URL`. Rewrite the stored URLs after a change ([Setting it up](#setting-it-up), step 3).
- **Transforms in the URL.** The same names: `w`, `h`, `fit`, `rect`, `fm`, `q`, `auto=format`, `blur`, `dpr`, `dl` ([Transform parameters](../guides/images-and-media/images.md#transform-parameters)).
- **Caching.** Sanity caches at the edge forever (immutable URLs). Separe sends `Cache-Control: public, max-age=31536000, immutable`, and your CDN caches it.
- **Custom CDN domain.** An Enterprise add-on at Sanity. In Separe, `SEPARE_MEDIA_URL=https://cdn.example.com`.
- **URL builder.** Sanity's `@sanity/image-url` with `baseUrl`. Separe's `separe/image` with `baseUrl`, or `mediaUrl` on the client.
- **Privacy.** Sanity's dataset assets are always public, with signed URLs only in Media Library. In Separe, assets are public in public datasets. Files held only by a private dataset, and form uploads, are served behind signed, expiring URLs on the CMS address.

## Image delivery without a CDN

Without a CDN, Separe still keeps images light. The settings are in **Settings › Media** ([Image optimization](../guides/images-and-media/delivery.md#image-optimization)).

- **Plain image URLs** serve an optimized rendition: AVIF or WebP by the `Accept` header (`Vary: Accept`), with the long edge at most 2560 px, at quality 80. `?original=1` serves the stored file.
- **Uploads** larger than 4096 px on the long edge are stored downscaled, so the stored originals stay a few MB.
- **Renditions and transforms** are made once per URL and format, and kept in the transform cache: `data/cache/images`, sized with `SEPARE_IMAGE_CACHE_MB` (default 2048 MB), least recently used first. A full cache only costs CPU. Deleted files are made again on the next request.
- **CPU.** The first request for a size is the expensive one.
  - On one fast CPU core, a 2560 px AVIF from a 4096 px JPEG takes about half a second, and a WebP about a quarter of a second. A small VPS core takes two to three times as long.
  - Transforms run in a pool of half the cores, at least 2, growing to all cores but one for a short burst. Requests for the same new size share one transform.
  - The sizes websites ask for are made in the background when an image is uploaded or a page that uses it is published, so visitors rarely wait. After an import or a restore, warm them ([Sizes before the first visitor](../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
  - An AVIF request for a size that is not made yet gets its WebP at once, and the AVIF follows in the background.
  - A request waits up to 20 seconds for its size. When it is not ready by then, the image URL answers with the stored file (or the cached optimized rendition) and `Cache-Control: no-store`, and the size is still made for the next request. See [Under load](../guides/images-and-media/images.md#under-load).
  - A page with many new large images is fastest when it asks for sized URLs (`w=800`) on the [width ladder](../guides/images-and-media/delivery.md#the-width-ladder), which are much cheaper.
- **A caching reverse proxy or CDN** in front of `/images/` takes the remaining load. Keep `Accept` in its cache key, or let it honour `Vary` ([A CDN in front of images](../guides/images-and-media/delivery.md#a-cdn-in-front-of-images)).

## Tuning

- **Filter by `_type` first**, and add conditions that use indexes: equality on fields (`slug.current == $slug`), `references($id)` or `match` on a field. The indexed condition must be joined with `&&` at the top level of the filter, not inside `||` or `!`. Conditions that only use ranges or functions scan the type.
- **Slice ordered lists**, as in `| order(publishedAt desc)[0...20]`. The server keeps only the first 20 while sorting. When the list is one type sorted by its own fields, it reads the first 20 from a sorted index ([GROQ-lite performance notes](../reference/groq-lite.md#performance-notes)).
- **Project only what the page needs.** Results are serialized once and cached. Smaller results mean more of them fit in the cache.
- **Avoid sub-queries in projections over many documents**, such as `*[_type == "post"]{"related": *[references(^._id)]}`. They multiply. Query related content for the one document you render, or slice both sides.
- **Use parameters**, not string concatenation. The query text stays the same, so it is parsed once, and cache keys stay predictable.
- **Clock-dependent queries** (`now()`, `separe::visible(sections)`) are cached for one second only. On a busy page that is still a hit rate near 100 %. Pass an explicit date (`separe::visible(sections, $today)`) if a coarser value is acceptable.
- **Batch frequent writes.** If publishes are frequent (several per second, for example imports or agents writing in bulk), reads after each write are uncached. Batch writes into one transaction (`mutate` with many mutations), so the cache is invalidated once.
- **Memory.** The dataset mirror is the main cost, and the query cache adds at most `SEPARE_QUERY_CACHE_MAX_MB`. Give the process at least twice the "RSS after first query" figure for your size ([Benchmarks](../reference/benchmarks.md#measured-numbers)).
- **Image transforms** are CPU-bound, and cached on disk afterwards ([Image delivery without a CDN](#image-delivery-without-a-cdn)). After an import, a restore or a promotion, the server makes the sizes websites ask for before the first visitor. To make them at another time, such as before a launch, see [Warm on demand](../guides/images-and-media/delivery.md#warm-on-demand).

## Capacity guidance

These sizes were measured on the benchmark machine ([Benchmarks](../reference/benchmarks.md)), with the load generator and the server on the same machine. A small cloud VPS has 2 to 4 slower vCPUs, so divide throughput by 3 to 6.

| Site | Documents | Traffic at the API | Server |
|---|---|---|---|
| A blog, a company site, landing pages | up to 5,000 | up to a few hundred requests/s | 1 vCPU, 512 MB RAM |
| Several sites or languages | 5,000 to 25,000 | thousands of requests/s | 2 vCPU, 1–2 GB RAM |
| Large catalogue or archive | 25,000 to 50,000+ | thousands of requests/s | 2–4 vCPU, 2–4 GB RAM |
| Very large archive | 50,000 to 200,000 | thousands of requests/s | 4 vCPU, 4–6 GB RAM |

- **Up to 5,000 documents:** the defaults. With a CDN or Next's data cache in front, the API sees a fraction of page views.
- **5,000 to 25,000:** raise `sMaxAge` with a CDN purge hook.
- **Large catalogue:**
  - The mirror needs about 10–12 MB per 1,000 documents of this shape.
  - Writes are 150+/s. Reads stay at about 1 ms.
  - Studio lists load 50 rows at a time. List search scans the type, which takes tens of milliseconds at 20,000+ documents.
- **Very large archive:** measured up to 200,000 documents ([below](#up-to-200000-documents)).
  - The process needs about 3 GB at peak. Set `NODE_OPTIONS=--max-old-space-size=3072` (or more) when the machine has less than 16 GB.
  - Startup loads the mirror in 3 to 6 seconds.
  - Uncached whole-type queries take 20 to 250 ms.
  - News articles of about 500 words fit Node's default heap up to about 280,000 per server. Above that, raise the heap: `separe-server doctor` names the value ([Heap size and large datasets](#heap-size-and-large-datasets)).
  - Above 1,000,000 documents, use Postgres.

What the sizes are based on:

- **Postgres.** Reads perform the same as on SQLite, because they run no SQL. A write waits for one round trip plus the write-behind flush of the request before it. So keep the database close. Sizing per backend: [Storage: which backend for which site](storage.md#which-backend-for-which-site).
- **Cores.** One Node process uses one core for queries and writes. Extra cores serve image transforms (half of them) and the operating system. Throughput per vCPU on a typical cloud VM is roughly a third to a sixth of the figures above.
- **Cost per request.** Cached reads cost about 60 µs of server time. Uncached reads of the benchmark queries cost 0.1–0.5 ms at 10,000 documents, and up to a few milliseconds for aggregates and text search at 50,000. Writes cost 1.5–7 ms each.
- **Memory.** Plan 150 MB, plus 12 MB per 1,000 documents, plus the query cache budget, plus 100–200 MB for image transforms. Then double it for headroom.
  - At 200,000 documents: 0.9 GB of V8 heap for the documents, 1.1 GB with the views and indexes that queries build, and 2.5 to 2.8 GB of RSS at peak.
  - At 50,000: 0.3 GB of heap, and 0.6 to 0.9 GB of RSS.
- **Limits of the in-memory design.** Every dataset a server queries is held in memory as parsed JSON, on SQLite and Postgres alike. Queries never run in the database. That keeps reads at about 1 ms, and it is the reason for the sizes in this table.
  - The V8 heap of one Node process is limited: about 4 GB by default on a 64-bit machine with 16 GB or more, and less on small machines. `--max-old-space-size` raises it ([Heap size and large datasets](#heap-size-and-large-datasets)).
  - The measured numbers are below.

### Heap size and large datasets

The server holds every dataset it reads in memory, and Node limits the memory of one process (the heap limit). A server whose datasets need more heap than that stops with `JavaScript heap out of memory` once it has loaded them. The server never raises its own heap. It tells you how much it needs:

- **At start**, before it loads any dataset. When the datasets need more than 75 % of the heap limit, the log has one warning with the value to set. With room to spare, it says nothing.
- **In `separe-server doctor`**, the `memory` check: the estimate, the limit and the value to set, as ok, a warning (above 75 %) or a failure (above the limit). The same check runs in Server admin › Health, `GET /v1/instance/doctor` and MCP `get_instance_status { part: "health" }`, for instance admins ([Doctor checks](install-and-configure.md#doctor-checks)).

A warning at start looks like this:

```text
  ⚠  Memory: the datasets need about 5.4 GB of heap, more than this process's limit of 4.2 GB.
     The server stops with "JavaScript heap out of memory" once it has loaded them.
     Start the server with NODE_OPTIONS=--max-old-space-size=7680.
     Sizing guide: https://separe.dev/docs/self-hosting/performance-and-caching#heap-size-and-large-datasets
```

Set the value in the server's environment, then restart the server. With Docker Compose or systemd, put it in `.env` (both pass `.env` to the server):

```bash
NODE_OPTIONS=--max-old-space-size=7680
```

When you start the server by hand, set it on the command:

```bash
NODE_OPTIONS=--max-old-space-size=7680 npx separe-server serve
```

Leave memory for the rest of the process. The resident memory (RSS) is about 1.2 to 1.6 times the heap, plus image transforms. When the machine or container is too small for the heap it needs, the warning and the check say so.

How the estimate is made:

- It reads what the database knows, without loading a document: the rows of each dataset (drafts included), their stored JSON bytes, and the stored URLs of each dataset.
- Datasets of up to 2,000 rows are summed exactly. Larger ones use the average size of a random sample of 400 rows.
- The reads take about 60 ms at 200,000 rows and 120 ms at 1,000,000 on SQLite, and 40 ms at 1,000,000 on Postgres. The first start after a reboot, before the database is in the file cache, can take a second or two at 1,000,000 rows.
- Heap: 64 MB for the idle server, plus the query cache budget (`SEPARE_QUERY_CACHE_MAX_MB`, 64 by default), plus 160 bytes per row and 1.6 bytes per byte of JSON, plus 20 % of that for the views and indexes that queries build, plus 1.1 KB per URL. The result is rounded up.
- The value to set keeps the estimate under 75 % of the new limit, in steps of 512 MB.
- Measured on news articles, the estimate is 16 to 19 % above the heap after a round of reads. Documents with many small fields (products, settings) cost more heap per byte than long text. The estimate allows for that: it is 3 % below to 26 % above the measured mirror, depending on the shape.

Measured with `bench/archive.ts` on news articles of about 500 words (5.8 KB of JSON each, 8.4 KB of heap), SQLite, Node 24, with Node's default heap limit of 4.2 GB:

| Articles | Heap after load | Heap after reads | RSS after reads | Estimate | Value to set |
|---:|---:|---:|---:|---:|---:|
| 50,000 | 464 MB | 576 MB | 1.5 GB | 669 MB, ok | none |
| 200,000 | 1.7 GB | 1.9 GB | 3.4 GB | 2.2 GB, ok | none |
| 300,000 | – | – | – | 3.3 GB, warning | 4,608 |
| 500,000 | 4.2 GB | 4.5 GB | 5.2 GB | 5.4 GB, failure | 7,680 |
| 1,000,000 | – | – | about 12 GB | 10.7 GB, failure | 14,848 |

- 500,000 articles ran out of memory after 28 s with the default heap. With an 8 GB heap they started in 19 s; the heap and RSS in the table are from that run.
- 1,000,000 articles need about 10 GB of heap and about 12 GB of RSS: a server with 16 GB of memory or more, and Postgres.
- The URLs of articles with permalinks add about 1.1 KB each: 53 MB at 50,000 URLs.

Sizing for news content, with the `memory` check ok:

- **Node's default heap (4 GB):** about 280,000 articles, and up to about 380,000 with a warning.
- **An 8 GB heap, a 12 GB server:** about 550,000 articles. A cold start takes about 20 s.
- **A 16 GB heap, a 24 GB server:** about 1,100,000 articles. A cold start takes about 1 minute.

### Up to 200,000 documents

Measured with `bench/memory.ts`, one fresh process per column, on the benchmark content (posts with Portable Text bodies, products and pages, drafts included), with the query cache off:

| | 50,000 SQLite | 50,000 Postgres | 200,000 SQLite | 200,000 Postgres |
|---|---:|---:|---:|---:|
| Mirror load at startup | 0.5 s | 0.7 s | 2.3–5.6 s | 3.0 s |
| V8 heap after the load / after queries | 230 / 302 MB | 231 / 303 MB | 869 / 1,088 MB | 870 / 1,089 MB |
| Peak RSS | 642 MB | 906 MB | 2,729 MB | 2,773 MB |
| Post by slug (uncached) | 0.03 ms | 0.03 ms | 0.04 ms | 0.03 ms |
| 20 newest posts (uncached) | 5.2 ms | 5.2 ms | 23 ms | 23 ms |
| Studio list page (count + 50 rows) | 6.8 ms | 7.5 ms | 34 ms | 33 ms |
| Studio search, 300 most recent of 5 types | 44 ms | 44 ms | 189 ms | 193 ms |
| `references($id)` in a type | 0.07 ms | 0.08 ms | 0.07 ms | 0.08 ms |
| `match`, rare term / term in half the posts | 0.01 / 26 ms | 0.01 / 28 ms | 0.01 / 244 ms | 0.01 / 217 ms |
| Every post, projected (27,500 / 110,000 rows) | 12 ms | 13 ms | 56 ms | 56 ms |

- The first run of a query after a publish also builds the per-type lists and indexes it uses. That takes up to about 100 ms at 50,000 documents, and about 450 ms at 200,000.
- Cached results are served in about 60 µs, regardless of size.
- More measurements are in the [benchmarks reference](../reference/benchmarks.md).

### URLs at scale

With [permalinks](../guides/urls-and-routing.md) on, the server keeps the URL of every published document in memory (the route index) and stores it in `route_paths`. Both follow each write:

- A publish, unpublish or delete recomputes the URLs of the documents it touches, and of the documents whose URLs are built from them: child pages of a moved page, translations of a group, articles under a renamed category.
- It reads and writes only the `route_paths` rows of those URLs. The cost of a publish does not grow with the dataset.
- The route index takes about 1 KB of heap per URL: about 55 MB at 50,000 URLs and 215 MB at 200,000.

Every URL is computed and compared with every stored row (a full sync) only when that is needed:

- the first sync of a dataset after the server starts;
- after a change to the URL settings, the sites or the languages, and after a schema deploy;
- after a write the server did not follow: another process wrote the database, a write rolled back, or one write touched more than a quarter of the dataset;
- after an import or a restore, and for `POST /v1/projects/:projectId/routes/rebuild` (`separe api POST routes/rebuild`).

Measured with `bench/archive.ts --routes` on SQLite, on an archive of articles with one URL each, with other work on the machine:

| | 50,000 articles | 200,000 articles |
|---|---:|---:|
| First sync (full) | 0.4 s | 1.8 s |
| Edit + publish | 5–8 ms | 12–17 ms |
| Slug change + publish (old URL redirects) | 4–5 ms | 9–11 ms |
| Resolve a URL after a publish | 0.2–1 ms | 0.2–1 ms |

### Snapshots, exports and restores of large datasets

Snapshots, exports, snapshot downloads, imports and restores read and write a dataset one line of NDJSON at a time. They have no size limit of their own. What limits them:

- **Uploads.** An archive you import is at most `SEPARE_MAX_IMPORT_MB` (default 2048), and it may expand to at most `SEPARE_MAX_EXPANDED_MB` (default 16384). The same expansion limit applies to a snapshot file a restore reads.
- **Memory of a snapshot, an export or a download.** They write from the documents the server holds anyway. They add 100 to 200 MB to the process, at any size.
- **Memory of a restore or an import.** They hold the documents they read until the write is done: about as much again as the dataset's mirror. The write goes to the database in parts, inside one transaction, and adds little. After a restore into a new dataset, the documents it read are that dataset's mirror.
- **Disk.** A snapshot is written to a temporary file before it goes to its target. A download unpacks each dataset to a temporary file. Both need free space for the NDJSON of the largest dataset.

Measured with `bench/archive.ts` on 200,000 news articles (5.8 KB of JSON each, 1.1 GB of NDJSON), SQLite, one fresh process per operation. The mirror alone is 1.7 GB of heap and 2.2 GB of RSS:

| Operation | Time | Peak RSS | Result |
|---|---:|---:|---|
| Snapshot (zstd) | 6 s | 2.3 GB | 252 MB |
| Export (.tar.gz) | 21 s | 2.3 GB | 257 MB |
| Snapshot download | 26 s | 2.4 GB | 257 MB |
| Read the export back, as an import does | 4 s | 3.8 GB | 200,199 documents |
| Restore over the same dataset | 20 s | 3.8 GB | 200,199 unchanged |
| Restore into a new dataset | 39 s | 4.0 GB | 200,199 written |

- Export and download time is mostly gzip.
- The restore into a new dataset runs in the default heap of about 4 GB. At its peak it holds 3.3 GB of heap: the 1.7 GB mirror of the source dataset and the 1.5 GB of documents it read.
- On Postgres the same restore also runs in the default heap. Its peak RSS is 4.7 GB, because the database connection's thread holds memory of its own.
- A restore needs heap for the documents it reads, about one more mirror of the dataset you restore, on top of the datasets the server holds. When that adds up to more than the heap, raise the heap before the restore:

```bash
NODE_OPTIONS=--max-old-space-size=8192 npx separe-server serve
```

## Monitoring

- **`GET /v1/instance/metrics`**, for instance admins, or with `Authorization: Bearer $SEPARE_METRICS_TOKEN` for scrapers. `?format=prometheus` returns the Prometheus text format. It reports:
  - process memory and CPU;
  - query cache counters: hits, misses, bypasses, evictions, expirations, invalidations, entries, bytes and the hit ratio;
  - the image transform pool;
  - CDN purges;
  - the database: read cache hits and misses, and on Postgres, the round trips the server waited for and the time it waited. These are `database.postgres.roundTrips` and `waitMs`, or `separe_database_round_trips_total` and `separe_database_wait_seconds_total` in Prometheus. A rising wait time per request means the database is far away or slow ([Storage: performance and sizing](storage.md#performance-and-sizing)).
  - the [analytics](analytics.md) database: whether it answers, what waits in memory and what is missing. These are `analytics`, or `separe_analytics_available`, `separe_analytics_waiting_requests`, `separe_analytics_lost_requests_total` and `separe_analytics_lost_log_rows_total` in Prometheus. Alert on `separe_analytics_available == 0` when the analytics are in Postgres.
- **`GET /v1/projects/:id/cache`**, for project admins: the project's cache counters, the effective `Cache-Control`, the purge hook and its last result.
- **`POST /v1/projects/:id/cache/invalidate`**, with `{ "dataset"?, "purgeCdn"? }`, drops the project's cached results, and optionally purges the CDN. It is useful after you change settings that affect results. It is never needed after content changes.
- **Agents** with an `admin` token do the same with `call_api`: `GET /v1/projects/<project>/cache`, and `POST …/cache/invalidate` to drop entries.
- **Per-project [analytics](analytics.md)**: latency percentiles and the cache hit rate over time, the slowest and most expensive GROQ queries by fingerprint, and the request log. They are in the Studio (**Analytics**, in the sidebar's Insights section), over HTTP, and through the MCP tool `get_analytics_overview`.

See [HTTP API: caching and metrics](../reference/http-api/operations.md#caching-and-metrics).

## The query result cache

The server keeps recent query results in memory, serialized. A repeated query then costs a map lookup and a string copy, instead of an evaluation and `JSON.stringify`.

### Keys

Each entry is keyed by:

- the view the query ran on, which encodes the dataset, its generation, the perspective and the principal's read scope;
- the read scope again, for `separe::url()`;
- the schema version;
- a hash of the locale and routing settings;
- the query text and the parameters.

A query that reads `$identity` also carries the caller's user or token id, so it is cached per principal. Release perspectives (`release:<id>`) have views of their own, which also change when a version or a release's state changes.

Two principals share an entry only when they would evaluate the query on exactly the same data, with exactly the same settings.

### Search matches

The [search endpoint](../guides/search.md) keeps what a search found in the same cache: the hits of the page and the total, without the snippets.

- The key holds the dataset and its generation, the words, the filters with the caller's access, the page, the schema version and the generation of the search index.
- The entries expire with the dataset's other entries, and follow the same budget and `settings.cache` switches.
- A search with a `filter`, and a search while the index is being updated, is not cached.

Highlights, projections and the check that each hit is readable run on every request.

### Automatic expiry

- **Any commit to the dataset** (publish, draft save, delete, upload, import, restore). The dataset's generation changes, and its entries are dropped the next time the dataset is read.
- **A schema change.** Public and scoped views are rebuilt, so their entries no longer match. Every key also carries the schema version.
- **A change of locale, fallback, site or routing settings.** The settings hash in the key changes.
- **Time.** Entries expire after 300 seconds. Lower it per project with `settings.cache.ttl`. Queries that read the clock (`now()`, `separe::visible()` without a date) expire after 1 second.
- **Memory.** Least recently used entries are evicted beyond 2,000 entries, or beyond `SEPARE_QUERY_CACHE_MAX_MB` (64 MB). Results larger than a quarter of the budget are not cached.

### Guarantees

Each guarantee has a test in `test/cache.test.ts`.

- A cached result is never served to a principal with a different scope: anonymous vs token vs Studio user, full readers vs principals with a type scope (`types.read`), one dataset vs another.
- Private types (`visibility: "private"`) never reach anonymous callers or tokens without `content:read` on the dataset, whether or not a reader cached the same query first.
- Write-only tokens and anonymous callers on private datasets, or on `drafts` and `raw`, get `401` or `403` before any lookup.
- Drafts never appear in `published` results through the cache.
- A result never outlives the content it was computed from.

Errors are not cached. Internal reads (validation, webhooks, the route index) do not use the cache. The MCP `query` tool does, with the same keys.

## HTTP caching

The `Cache-Control`, `ETag` and CDN tags by request:

- **An anonymous `GET` of `published` on a public dataset:**
  - `Cache-Control: public, max-age=60, s-maxage=60, stale-while-revalidate=600`, configurable ([Configuration](#configuration));
  - `ETag` and `304`;
  - CDN tags in `Cache-Tag` and `Surrogate-Key`.
- **A token or a Studio session, `drafts`, `raw` or a release perspective, or a private dataset:**
  - `Cache-Control: private, no-store`;
  - `ETag` and `304` for `GET`;
  - no CDN tags.
- **`POST /data/query`:** `Cache-Control: private, no-store`, no `ETag` and no CDN tags.

The details:

- **ETag** is a hash of the schema version, the query, the result and its cache tags.
  - It is *strong*, and does not depend on the generation. A write that does not change a result (a draft edit, a publish of an unrelated type) keeps the ETag, so clients and CDNs keep getting `304`.
  - It is stable across restarts.
  - `If-None-Match` accepts `W/` tags, lists and `*`.
- **Tags** match the [Next.js helpers](../guides/frameworks/nextjs.md#cache-tags-and-revalidation). `Cache-Tag` is comma-separated (Cloudflare), and `Surrogate-Key` space-separated (Fastly). A response carries:
  - `separe:<projectId>`, the project's root tag;
  - `separe:<projectId>:type:<type>` for every type the query filters on. A parameter such as `_type == $type` or `_type in $types` takes its types from the query's params;
  - `separe:<projectId>:doc:<id>` for documents in the result;
  - `separe:<projectId>:ds:<dataset>`, used by the purge hook;
  - `separe:<projectId>:untyped` when the result can depend on documents of any type. That is a subquery without a type filter, a type filter only inside a projection, a type test under `!` or beside an untyped `||` branch, or a `->` dereference.
- **Every tag starts with the project.** See [Cache tags carry the project](#cache-tags-carry-the-project).
- **Source maps.** A response with `resultSourceMap=true` ([Visual editing](../guides/visual-editing.md#content-source-maps)) has its own `ETag`.
- **Live content** events use the same tag names. So a site that listens to the [live stream](../guides/live-content.md) revalidates its Next.js cache entries by the same tags.
- **Vary.** Responses vary on `Authorization` and `Cookie`, so shared caches keep anonymous and authenticated responses apart.
- **Private responses** are `no-store`. Browsers and proxies keep nothing authenticated. The `ETag` is still sent, so API clients that keep their own copy (the SDK, a Next.js server) can revalidate with `If-None-Match` and get a `304`.
- **Other routes.** `GET /p/:id/v1/data/doc/:dataset/:ids` follows the same rules. Route resolution (`/routes/:dataset/*`) uses the same `Cache-Control` and tags.
- **Media.** Images and files are immutable (`max-age=31536000, immutable`). The exception is the files of private datasets, which are served only with signed URLs and `Cache-Control: private`.
- **Debug headers.** Callers with `content:read` on the dataset and access to all of its private types (Studio sessions, `admin` tokens) also get `X-Separe-Cache: HIT | MISS | BYPASS` and `Server-Timing`. Anonymous callers and tokens limited in their private types do not, because a hit turning into a miss would reveal that something they cannot see changed.

### Cache tags carry the project

Several Separe projects can sit behind one CDN zone: two sites on one Cloudflare account, or a Fastly service in front of a whole Separe server. CDN purges match tags exactly and do not know about projects. So every tag the server sends starts with the project id. A publish in one project then purges only that project's answers, even when both projects have a `post` type and a document `home`.

- **`separe:<projectId>`**: every public answer of the project (query, documents, routes, dictionary, plugin routes). Dictionary and redirect changes purge it.
- **`separe:<projectId>:ds:<dataset>`**: every public answer of one dataset. The `dataset` purge scope purges it.
- **`separe:<projectId>:type:<type>`** and **`separe:<projectId>:doc:<id>`**: queries and documents. The `tags` purge scope purges them.
- **`separe:<projectId>:untyped`**: queries whose result can depend on documents of any type. Every change purges it in the `tags` scope.
- **`separe:<projectId>:routes`**, **`…:redirects`** and **`…:dictionary`**: route resolver and UI dictionary answers.
- **`separe:<projectId>:plugin:<name>`** and **`separe:<projectId>:<tag>`**: plugin routes, and the tags a plugin adds ([plugin API](../reference/plugin-api/routes-and-tools.md#http-caching-for-routes)).
- **`separe:<projectId>:asset:<sha1>`**: images and files ([Media CDN](#media-cdn)).

The same names appear in the query API's `cacheTags`, in live events, and in the tags the SDK gives Next.js and the query cache. So a website revalidates with the same strings the CDN purges.

Separe never purges a tag outside the project's namespace. Project ids contain no `:`, so `separe:p1:…` can never match a tag of project `p10`.

## Query limits

The limits of writes, files and live connections are on [Known limits](known-limits.md).

| Limit | Value | Error |
|---|---|---|
| Query text | 10,000 characters | `400 query_parse_error` |
| Each parameter | 64 KB of JSON | `400 param_too_large` |
| Parameter named `identity` | refused | `400 param_reserved` |
| Evaluation budget | `SEPARE_QUERY_BUDGET`, 20,000,000 steps | `422 query_too_expensive` |
| Result size | `SEPARE_QUERY_MAX_RESULT_MB`, 256 | `422 query_too_expensive` |
| Anonymous evaluation time | 10 s per network, then 100 ms a second | `429 query_rate_limited` |
| Anonymous plugin answers | 10 s per network, then 100 ms a second | `429 rate_limited` |

- **`identity`** is refused because the server binds `$identity` itself.
- **The anonymous budget** is per network: an IPv4 address or an IPv6 /64, across the server. Only queries the cache does not answer, and the check of a new GraphQL operation, spend it, by the time they take (at least 2 ms), so a website whose queries repeat never reaches it. Anonymous results are cached in their own segment (at most a quarter of the entries and bytes) and never push out the results stored for tokens and sessions. Tokens and sessions that read the dataset are not limited. A website that renders on its server should query with a read token and `visibility: "public"` (the Next.js helpers do): without one, its visitors share the server's one address ([Anonymous query budget](../reference/http-api/querying.md#querying)).
- **The evaluation budget** counts expressions evaluated, plus documents scanned or produced. Set `SEPARE_QUERY_BUDGET=0` to remove the limit.

Queries run on the server's single main thread, so the budget keeps one expensive query from blocking the server for everyone else ([Security](security.md)).

- `match`, `score()`, `geo::contains()` and `geo::intersects()` are charged for the words and polygon vertices they compare. So a text search over long bodies or large polygons uses more of the budget.
- The budget applies to every cache miss. A result over the size cap is never cached.
- None of the benchmark queries comes close to it at 50,000 documents.

### Index builds

Filters on a field value, on `references()` and with `match` use indexes of the dataset's views ([GROQ-lite performance notes](../reference/groq-lite.md#performance-notes)). The server builds them when a query first needs them. A write updates them with the documents it changed, so the reader after a publish does not pay for a build. Builds happen again when the views are built again: after a restart, a large write such as an import or a restore, or a write by another process ([How a read is served](#how-a-read-is-served)).

- **A build is not charged to the query's budget.** It is shared by every later query until the views are built again. The query is charged for what it does with the index: the lookups and the documents it reads.
- **When an index is built:** a value index on its second use in the views. A reverse-reference or word index on its second use too, or on its first when it covers 10,000 documents or more: scanning that many documents costs about as much as the build.
- **One build per index.** Queries run on the main thread, so a build runs to the end before the next request is served. Queries that arrive during a build wait for it and then use the index.
- **Word indexes (for `match`) have their own allowance:** four times the evaluation budget for all of them in the views, counted in documents and words (80,000,000 by default, about 1.1 GB of heap at most). A build that would pass it stops, is not tried again until the views are built again, and the query scans instead. If the scan runs over the budget, the `422 query_too_expensive` message says which index was not built. `SEPARE_QUERY_BUDGET=0` removes the allowance too.
- **Anonymous callers** pay the time of a build from their network's evaluation time (the anonymous budget above).
- **Caps per view (a perspective and a kind of reader):** at most 8 word indexes and 32 value indexes. Past them, queries scan.

A build blocks the server while it runs. These are the first queries on new views of a news archive (`bench/archive.ts measure --rebuild`), on a busy machine, so read them as an order of magnitude:

- **Word index for `[title, standfirst] match $q`:** 1.1 to 1.3 s and 113 MB of heap at 200,000 articles; 3 to 4 s (once 6.5 s) and 278 MB at 500,000.
- **Reverse-reference index for an author archive (`references($author)`):** 0.5 s and 21 MB at 200,000 articles; 1.5 to 4.6 s and 48 MB at 500,000.
- After the build, the same queries take 0.4 to 2 ms at 200,000 articles and 1 to 5 ms at 500,000.

On a site that searches with `match` over a large archive, use the search engine ([Search](../guides/search.md)) for visitor search: its index is stored on disk, so a restart or an import does not build it again.

## Studio at scale

The Studio never loads a whole type. Document lists ask the server for one page of 50 rows, ordered and sliced before projecting, with the total from `count()` on the first page:

```groq
{
  "total": count(*[_type in $_types]),
  "items": *[_type in $_types]
    | order(_updatedAt desc, _id asc)[$_from...$_to]
    {_id, _type, _updatedAt, "title": …}
}
```

- Search adds `&& [<title>, slug.current, _id] match $_q`, with each typed word as a prefix (`hel*`).
- Sorting by title, schema orderings and the language filter of translated types are part of the same query.
- The ⌘K palette queries documents only when you type. The search runs on the server, and orders and slices before it projects. The empty palette lists places and your recent documents, not the dataset.

Measured with `bench/studio-lists.ts` on a generated 41,100-document dataset (22,000 posts, 14,355 products, 3,200 pages; `bench/generate.ts --size 40000`). The query cache was off, and the numbers are the median of 5, on the benchmark machine:

| Query | Rows | Response | Server ms |
|---|---:|---:|---:|
| Post list, first page and count | 50 | 21 KB | 5.9 |
| Post list, page 3 | 50 | 22 KB | 3.2 |
| Post list, row 5,000 | 50 | 21 KB | 6.7 |
| Post list sorted by title | 50 | 20 KB | 7.1 |
| Post list, search "alpha" (2,381 matches) | 50 | 21 KB | 34.2 |
| Palette, recent documents | 300 | 47 KB | 13.7 |
| Palette search "alpha" | 50 | 10 KB | 58.7 |

- The browser never downloads a whole type: a list comes one page at a time.
- Opening a list costs a few milliseconds of server time at any size.
- A text search scans the type, because `match` uses no index. So it grows with the type: about 1.5 ms per 1,000 documents searched.
- With the query cache on, repeating a page or a search costs about 60 µs until the next write.

The Studio's JavaScript is split too.

- The first load fetches the shell (providers, routing, project layout; 93 KB, 28 KB gzipped) and long-cached vendor chunks for React, the router and TanStack Query.
- Screens, the document editor, the Portable Text editor, the taxonomy tree, the ⌘K dialog, charts and Mermaid are separate chunks that load on demand.
- The initial JavaScript is 593 KB (192 KB gzipped), of which the main chunk is 93 KB (28 KB gzipped).
