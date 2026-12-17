---
updated: 2026-12-17
---

# HTTP API: querying and live content

GROQ-lite queries, search, live events, presence, previews and visual editing.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Querying](#querying)
- [Search](#search)
- [Passages and file text](#passages-and-file-text)
- [Knowledge bases](#knowledge-bases)
- [Live content](#live-content)
- [Presence](#presence)
- [Preview and visual editing](#preview-and-visual-editing)

## Querying

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/data/query/:dataset` | A, S, T | `?query=<GROQ-lite>&$<param>=<JSON>&perspective=published\|drafts\|raw\|release:<id>\|<id>,drafts`, `&resultSourceMap=true` |
| POST | `/p/:projectId/v1/data/query/:dataset` | A, S, T | `{ query, params?, perspective?, resultSourceMap? }`, for long queries. `perspective` may also be an array stack, e.g. `["<releaseId>", "drafts"]`. |

Anonymous callers may only use `published` on public datasets. Any other combination needs `content:read`.

[Private fields](../schema/fields.md#private-fields) need `content:private-fields` as well. Without it they do not exist in the query: projections return `null`, filters and `order()` see nothing, and `...` leaves them out.

The perspective can be a release. See [Releases](../../guides/releases.md#previewing-a-release-release-perspectives).

- `release:<id>` lays the release's versions over published.
- A stack lays releases over drafts over published: `["a", "b", "drafts"]` in POST bodies, `a,b,drafts` in query strings. The first release is on top, and a stack holds at most 10.
- Versions keep the base `_id` and get `_originalId: "versions.<releaseId>.<id>"`.
- Unknown releases return `404 release_not_found`. A malformed stack returns `400 bad_request`.

```bash
curl -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post"] | order(publishedAt desc)[0...2]{
    "title": separe::locale(title, $lang), "slug": slug.current }' \
  --data-urlencode '$lang="en"'
```

```http
HTTP/1.1 200 OK
Cache-Control: public, max-age=60, s-maxage=60, stale-while-revalidate=600
ETag: "hErybfwEHvs_8-vZNqXP7xSG2x-"
Cache-Tag: separe:38mtb72w,separe:38mtb72w:ds:production,separe:38mtb72w:type:post
Surrogate-Key: separe:38mtb72w separe:38mtb72w:ds:production separe:38mtb72w:type:post
Vary: Authorization, Cookie

{ "query": "…", "result": [{ "title": "Connect an AI agent", "slug": "connect-an-ai-agent" },
  { "title": "Readable type for long articles", "slug": "readable-type-for-long-articles" }],
  "ms": 1.67, "cacheTags": ["separe:38mtb72w:type:post"] }
```

Caching (details in [Performance and caching](../../self-hosting/performance-and-caching.md)):

- **Results** come from the in-process query cache when possible.
  - Every content change invalidates the dataset's entries.
  - `ms` is the evaluation time of the computation that produced the result.
  - For callers with `content:read`, `X-Separe-Cache` says `HIT`, `MISS` or `BYPASS` (cache off), and `Server-Timing` gives the time of this request.
  - Anonymous callers do not get these two headers. A hit turning into a miss would reveal that the dataset changed, for example by a private form submission.
- **ETag** (GET and HEAD) is strong: a hash of the schema version, the query, the result and the cache tags. `If-None-Match` with a matching tag (weak comparison, lists and `*` work) returns `304` with no body. It stays the same when a write does not change this result (a draft edit, a publish of another type) and is stable across restarts.
- **Anonymous GET of `published` on a public dataset**:
  - `Cache-Control: public, max-age, s-maxage, stale-while-revalidate`, from `settings.cache`, or the defaults (60, the max-age and 600 seconds).
  - `Cache-Tag` (comma-separated) and `Surrogate-Key` (space-separated) for CDNs. The tags are `separe:<projectId>`, `separe:<projectId>:ds:<dataset>`, the SDK tags `separe:<projectId>:type:<type>` and `separe:<projectId>:doc:<id>`, and `separe:<projectId>:untyped` when the result can depend on documents of any type. `_type == $type` takes its type from the params.
  - Every tag starts with the project. So projects that share a CDN zone never purge each other's answers ([Cache tags carry the project](../../self-hosting/performance-and-caching.md#cache-tags-carry-the-project)).
- **Everything else** (tokens, sessions, `drafts`, `raw`, private datasets, POST): `Cache-Control: private, no-store`, no CDN tags (browsers and CDNs store nothing authenticated). GET still gets an `ETag`, so API clients that keep their own copy (the SDK, a server) can revalidate with a cheap `304`. POST responses have no `ETag`.
- Responses vary on `Authorization` and `Cookie`.

**Content source maps**: with `resultSourceMap`, the response also has `resultSourceMap: { documents, paths, mappings }`; see [Content source maps](#content-source-maps) below.

Limits: the query text is at most 10,000 characters, each parameter at most 64 KB of JSON (`400 param_too_large`); evaluation stops at the `SEPARE_QUERY_BUDGET` and results are capped at `SEPARE_QUERY_MAX_RESULT_MB` (`422 query_too_expensive`), for cached and uncached queries alike.

**Anonymous query budget**: queries without a token or session spend a budget of evaluation time per network.

- A network is an IPv4 address or an IPv6 /64, across the whole server.
- The budget is 10 seconds of evaluation, refilled at 100 ms a second (6 seconds a minute).
- Only cache misses and errors spend it, by the time they take from before the query is parsed, and at least 2 ms each. Cache hits and `304` answers cost nothing, so a busy website whose queries repeat is not limited.
- An empty budget answers `429 query_rate_limited` with `Retry-After`. `details` has `retryAfter`, `budgetMs` and `refillMsPerSecond`.
- Tokens, Studio sessions and signed-in callers that read the dataset are never limited. A token without `content:read` (a forms token) counts as anonymous.
- A website that queries from its server (server-side rendering, a build) should send a read token with `visibility: "public"` (below). The Next.js helpers do when `serverToken` is set ([separeFetch](../sdk/frameworks.md#separefetch)). Without one, all its visitors share the server's one budget. Behind a reverse proxy, set [`SEPARE_TRUSTED_PROXIES`](../configuration.md), or every visitor counts as the proxy's address.

The query cache keeps the results of anonymous callers (and of tokens that read through the public view without `content:read`) in **their own segment**: at most a quarter of its entries and bytes, with its own LRU, and no result over an eighth of that quarter. They push out only each other, never a result stored for a token or a session.

**Public view** (`visibility: "public"`): the query is evaluated with the visibility an anonymous reader gets, whatever else the token may read.

- Send it as the query parameter `visibility=public` (GET) or the body field `"visibility": "public"` (POST). The SDK option is `client.fetch(query, params, { visibility: 'public' })`.
- The result has the published perspective without private types or private documents, even for an admin token. On a public dataset it is exactly an anonymous caller's.
- Whether the dataset may be read at all is the token's: a token that reads a private dataset (a members-only site) gets the public view of it. Anonymous callers and tokens without `content:read` on a private dataset are refused as before (`401`, `403`).
- Another perspective answers `400`, and so does any other value.
- The response carries `Separe-Visibility: public` when the public view was applied.
- The token still identifies the caller: a token with `content:read` is not charged to the anonymous budget. The response stays `private, no-store`.
- Use it for public pages rendered with a token. `separeFetch` sends it outside draft mode, so a token that previews drafts and private pages never puts them on a public page.

Errors: `400 query_parse_error` (see [GROQ-lite errors](../groq-lite.md#errors)), `400 bad_request` without `query`, `400 param_too_large`, `400 param_reserved` (a parameter named `identity`), `401` for private datasets or non-published perspectives without a token, `404` for an unknown project, dataset or API version, `422 query_too_expensive`, `429 query_rate_limited` (anonymous callers only).

### Content source maps

`?resultSourceMap=true` on GET, `"resultSourceMap": true` in a POST body, `resultSourceMap: true` in the MCP `query` tool, or `client.fetch(q, params, { resultSourceMap: true, filterResponse: false })` in the SDK. [Stega](../../guides/visual-editing.md#stega-and-stegaclean) is built on it.

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/query/production" -H 'content-type: application/json' \
  -d '{ "query": "*[_id == \"hello-world\"]{ title, \"writer\": author->name, body[0...1] }", "resultSourceMap": true }'
```

The response, shortened (the map also lists every intermediate path, such as `body` and the block itself):

```json
{
  "result": [{ "title": "Hello world", "writer": "Ada Lovelace", "body": [{ "_key": "nI7tTcPi",
    "children": [{ "_key": "6sxCRllN", "text": "Welcome", … }], … }] }],
  "resultSourceMap": {
    "documents": [{ "_id": "hello-world", "_type": "post" }, { "_id": "ada-lovelace", "_type": "author" }],
    "paths": ["title", "name", …, "body[_key==\"nI7tTcPi\"].children[_key==\"6sxCRllN\"].text", …],
    "mappings": {
      "$[0].title": { "document": 0, "path": 0 },
      "$[0].writer": { "document": 1, "path": 1 },
      "$[0].body[0].children[0].text": { "document": 0, "path": 8 },
      …
    }
  }
}
```

- `documents` and `paths` are tables. `mappings` maps a **result path** (`$`, then `.key`, `[index]` or `['odd key']`) to indexes in them.
- **Field paths** use `.` for object keys, `[n]` for array items without a key, `[_key=="…"]` for keyed items, and the language for localized values (`title.en`).
- Document ids are those of the perspective, with no `drafts.` prefix. In a release perspective, the base id.
- Mapped: projected and renamed fields, values from references (`author->name`), localized values picked with `separe::locale()` or `coalesce()`, array items and Portable Text spans. Computed strings (concatenation, `upper()`, counts) are not mapped.
- The map costs one more evaluation of the query and is `null` if that would exceed the query budget. The response gets its own `ETag`. It follows the same perspective and read rules as the result: anonymous callers only get published maps of public datasets.

## Search

Full-text search. Guide: [Search](../../guides/search.md).

The routes:

- **`GET /p/:projectId/v1/search/:dataset`** (A, S, T): `?q=` and the options below; lists comma-separated, `params` as JSON.
- **`POST /p/:projectId/v1/search/:dataset`** (A, S, T): the same as a JSON body, `{ q, types?, languages?, site?, terms?, … }`.
- **`GET /v1/search`**, **`POST /v1/search`** (S, T): every project and dataset the caller may read, grouped per project and dataset (see [Every project at once](#every-project-at-once)).
- **`GET /v1/projects/:projectId/search/status`** (S, T with `content:read`): the index of each dataset the caller may see, and the engine's `features` (`stemming`, `fuzzy`, `substring`). Each dataset has a `state` (`ready`, `building`, `indexing`, `stale`, `failed`, `not_built`), `builtAt` and, while it works, `progress: { done, total }`. Callers who read the whole dataset also get `documents` and `rows`. Admins also get the database's message when pg_trgm is missing (`features.degraded`) or a rebuild failed (`error`).
- **`POST /v1/projects/:projectId/search/reindex`** (S, T with `admin`): `{ dataset? }` starts rebuilding the index of one dataset, or of every dataset, and answers `202` at once: `{ ok, started: [names], engine, features, datasets }` (the status of those datasets). Follow it with the status route.

The search options:

- **`q`** (required): the words, at most 200 characters (10 words count).
- **`types`** (or `type`): only these document types.
- **`languages`** (or `language`): only documents in these languages. An unknown language is `400 bad_request`.
- **`site`**: one site's documents (site-scoped documents of the site, and documents of types that are not site scoped). An unknown site is `400 bad_request`.
- **`terms`**: documents that reference every one of these taxonomy term ids.
- **`perspective`**: `published` (default) or `drafts`. Drafts needs `content:read`.
- **`visibility`**: `public` keeps the search to public, published documents, whatever the caller may read: the hits, the `filter`, the `projection` (references and `*[…]` reach nothing private) and the term titles of the facets. It reads the published perspective (`drafts` with it is a `400`). For a website that searches with a read token.
- **`facets`**: any of `type`, `language`, `site`, `terms` (at most two without a token). Disjunctive: a facet counts as if its own filter were not set.
- **`filter`**: a GROQ-lite condition each match must pass (the best 1,000 matches; `capped: true` when there were more). `params` holds its `$parameters`. At most 4,000 characters.
- **`projection`**: a GROQ-lite projection in braces, applied to each hit's document as the caller reads it (`hit.document`). At most 4,000 characters. The filter and the projection share one query budget for the whole search.
- **`typos`**: `false` turns typo corrections off.
- **`passages`**: `true` adds each hit's `passage`, the passage that matched best: `{ key, path, heading, lang, start, end, rev, snippet, text }`. Cite it with the hit's id, `rev` and `key` ([Passages and file text](#passages-and-file-text)).
- **`updatedFrom`**, **`updatedTo`**: documents last changed in this range (`_updatedAt`, filtered by the index).
- **`dateField`** with **`dateFrom`**, **`dateTo`**: documents whose date or datetime field is in this range (a GROQ condition next to `filter`). Bounds are a date (`2026-01-31`) or a datetime with a zone; both ends are inclusive, a date as the end counts its whole UTC day.
- **`page`**, **`pageSize`** (default 20, at most 100), **`sort`** (`relevance`, `updatedAt`, `title`), **`order`**: the [paging contract](../http-api.md#paged-lists). Pages reach the first 10,000 matches.

The answer: `{ query, perspective, matched, corrections?, capped?, hits, page, pageSize, total, pages, sort, order, facets?, indexing?, ms }`.

- **`matched`**: `words`, `typos` (some words were corrected; `corrections: [{ word, matches }]` names the words of the hits they matched), `substring` (words inside words, in fields of weight 2 and more), or `none`.
- **`capped`**: `total` is a lower bound. Anonymous totals stop at 1,000, totals with a token or a session at 10,000 (as far as pages reach); a `filter`, or a search while the index is being updated by a caller who does not read everything, looks at the best 1,000 matches.
- **`hits`**: `{ id, type, lang, title, score, updatedAt, highlights: [{ path, snippet }], document? }`. `id` is the document's id (without `drafts.`), `lang` the language it matched in, `score` higher for better matches. A snippet is HTML escaped with the matched words in `<mark>…</mark>`. A document whose text is being reindexed has no highlights until it is done.
- **`facets`**: `{ type: [{ value, count, title?, capped? }], … }`. Without a token a facet counts the first 1,000 matching documents; `capped: true` marks a count that stopped there.
- **`indexing`**: while the dataset's index is being built or caught up (results can be incomplete until then): `{ done, total }` for callers who read everything, `true` for others.

Read rules are those of queries:

- Anonymous callers get the published, public documents of public datasets (`401` for drafts and private datasets).
- Type scopes narrow the types; write-only tokens get `403 write_only_token`.
- Hits, totals and facet counts count only documents the caller may read. Typo corrections of a caller who does not read everything come from words of published, public documents, and whether a word needs correcting is a match with the caller's own filters.
- Anonymous callers may run 120 searches a minute per address and project; an IPv6 /64 is one address (`429 rate_limited` with `Retry-After`).
- Anonymous GETs of a public dataset are cached like queries (`Cache-Control` from `settings.cache`, an `ETag`, the project's CDN tags), except while the index is being updated.

```bash
curl "$SEPARE/p/$PROJECT/v1/search/production?q=harbor&language=en&facets=type&pageSize=5"
```

### Every project at once

`GET /v1/search` (query string) and `POST /v1/search` (JSON body) search every project and dataset in the caller's reach with its own access: a session or personal agent token the projects of its person, an organization token its organization's projects, a project token its project, an instance read token the projects in its reach. Anonymous callers get `401 unauthorized`.

The options are those above except `site`, `terms`, `facets`, `projection` and `page` (`400`), plus:

- **`projects`**: only these project ids; one out of reach is `404 not_found`, the same as one that does not exist.
- **`datasets`**: only datasets with these names.
- **`pageSize`**: hits per project and dataset, default 5, at most 50.
- **`archived`**: `true` adds archived projects.

The answer: `{ query, perspective, groups: [{ project: { id, name }, dataset, total, capped?, matched, hits, indexing? }], total, searched, skipped: [{ project, dataset?, reason }], truncated?, ms }`. Groups come best first (by their best hit, or their newest with `sort=updatedAt`); a group without matches is left out. Private datasets the caller cannot read are not in its reach and not listed in `skipped`. At most 50 datasets are searched (`truncated: { datasets, hint }` beyond). A credential runs at most 60 searches a minute (`429 rate_limited`).

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$SEPARE/v1/search?q=harbor&projects=8f2k1q0a,p0lk2m3n&dateField=publishedAt&dateFrom=2026-01-01"
```

Errors:

- `400 bad_request`, with the parameter named in the message:
  - no `q`, or `q` over 200 characters; a `filter` or `projection` over 4,000 characters; a `projection` without braces;
  - an unknown language, site, facet, sort or visibility; a perspective other than `published` and `drafts`;
  - a page beyond the first 10,000 matches; more than two facets without a token;
  - a date bound that is not a date or a datetime with a zone, an end before the start, `dateFrom`/`dateTo` without `dateField`, or `dateField` without a bound.
- `400 query_parse_error` and `422 query_too_expensive`: `filter` or `projection`.
- `401`, `403 write_only_token` and `429 rate_limited`.

## Passages and file text

The text of documents and uploaded files, cut into passages with their place ([Knowledge bases: passages and citations](../../guides/knowledge.md#passages-and-citations)). Core: no module switch.

The routes:

- **`GET /p/:projectId/v1/passages/:dataset/:id`** (S, T with `content:read`): the passages of a document or a file asset.
- **`GET /p/:projectId/v1/file-text/:dataset`** (S, T with `content:read`): the passages of the dataset's files that hold every word of `q`.

The options of `…/passages/:dataset/:id`:

- **`key`**: only this passage (a citation). An unknown key is `404 passage_not_found`. The key of a block joined into an earlier passage answers that passage, with `joinedKey` (the key asked for); cite the passage's `key`.
- **`rev`**: the revision a citation was made at. The answer says `changed: true` when the source is different now.
- **`q`**: only the passages with these words, each with a `snippet`.
- **`filePage`**: only this page of a file.
- **`perspective`**: `drafts` (default: the draft when there is one) or `published`.
- **`page`**, **`pageSize`** (default 20, at most 50).

The answer:

```text
{ id, type, title, dataset, version: "draft" | "published", rev, changed?,
  file?: { status, pages, chars, truncated, error, extractedAt },
  passages: [{ key, path, heading, lang, page, start, end, text, snippet? }],
  total, page, pageSize, pages }
```

- `key` stays the same while the text around it stays: `body#<block key>`, `summary@0`, `page:3#0`. A long block is cut in pieces (`body#<key>~1`).
- `rev` is the document's revision; for a file, its content hash.
- `file.status`: `pending` (not read yet), `ok`, `empty` (no text, such as a scanned PDF), `unsupported`, `too_large` (over 50 MB) or `failed` (`error`).

The options of `…/file-text/:dataset`: `q` (required, at most 200 characters: exact words, the last one a prefix) and `limit` (default 10, at most 50; at most 3 passages per file). The answer: `{ query, hits: [{ id, title, mimeType, passage: { key, page, heading, snippet, text }, score }], pending? }`. `pending` counts the files not read yet; they are queued.

Both routes answer only what the caller may read: a document of a type it may not read, or a private file without access, is `404 not_found`, like a missing one.

```bash
curl "$SEPARE/p/$PROJECT/v1/passages/production/handbook-alt-text?q=characters" -H "Authorization: Bearer $TOKEN"
```

## Knowledge bases

The bases of the knowledge module, their outlines, entries and search ([Knowledge bases](../../guides/knowledge.md)). While the module is off for the project, the routes answer `404 module_disabled`. Every answer has `Cache-Control: private, no-store`.

The routes:

- **`GET /v1/projects/:projectId/knowledge`** (S, T with `content:read` in a dataset): `{ bases, entryType, limits, datasets }`. Each base: `{ id, name, purpose, dataset, sources: [{ dataset, filter? }], entries }`; `entries` is `null` when the caller may not read its dataset.
- **`PUT /v1/projects/:projectId/knowledge`** (S, T with `admin`): `{ bases, dryRun? }` replaces the list and answers like the GET. `dryRun: true` checks it and saves nothing (`dryRun: true` in the answer).
- **`GET /v1/projects/:projectId/knowledge/:base/outline`** (`content:read` in the base's dataset): `?limit=` (1–500).
- **`GET /v1/projects/:projectId/knowledge/:base/entries/:entry`**: one entry, by id or outline path (`…/entries/writing/numbers`).
- **`GET /v1/projects/:projectId/knowledge/:base/search`**: `?q=` (required, at most 200 characters), `limit` (1–25, default 10), `sources=true`.
- **`POST /v1/projects/:projectId/knowledge/:base/builds`** (`content:write` in the base's dataset): start a [build](../../guides/knowledge.md#build-the-entries). Body `{ dryRun?, full?, budgetUsd?, wait? }`.
  - `dryRun: true` (or `?dryRun=true`) answers `200 { dryRun: true, report }`: no model call, nothing written.
  - Otherwise `202` with the build (`status: "running"`). `wait: true` answers `200` when it ends, at most two minutes later.
  - `full: true` rewrites every entry a build wrote. `budgetUsd` (above 0, at most 1,000) caps its cost.
- **`GET /v1/projects/:projectId/knowledge/:base/builds`** (`content:read`): `{ builds }`, newest first. `?limit=` (1–100, default 20).
- **`GET /v1/projects/:projectId/knowledge/:base/builds/:id`** (`content:read`): one build with its report.
- **`POST /v1/projects/:projectId/knowledge/:base/builds/:id/cancel`** (`content:write`): `202 { …build, cancelling: true }`. The build stops before its next model call and keeps what it wrote.

The outline:

```text
{ base: { id, name, purpose, dataset },
  entries: [{ id, path, depth, title, tag: "core" | "peripheral" | null, summary, stale, children }],
  total, truncated, stale }
```

An entry adds:

```text
{ dataset, status: "draft" | "published" | "changed", updatedAt, body (Markdown), critical,
  citations: [{ dataset, document, revision?, passage?, note?, title }], builtFrom, builtAt,
  freshness: { state: "fresh" | "stale" | "unknown", changed, missing, checked },
  parent, childEntries }
```

The search: `{ query, hits: [{ kind: "entry" | "source", id, dataset, type, title, path?, summary?, score, passage? }], indexing? }`. Entries come first; `sources=true` adds hits of the base's sources.

A build:

```text
{ id, base, dataset, status: "running" | "succeeded" | "failed" | "cancelled", full, runId, releaseId,
  startedBy, costUsd, createdAt, finishedAt, error: { code, message, hint? } | null, report }
```

Its report (a dry run's too):

```text
{ base: { id, name, dataset }, dryRun, full,
  sources: { read, new, truncated },
  topics: [{ path, title, entryId, action: "create" | "update",
             reason: "new" | "changed" | "sources_added" | "sources_gone" | "resolution" | "full" | "group",
             sources, written?, error? }],
  unchanged, left: [{ dataset, document, title, reason }],
  issues: [{ id, kind: "conflict" | "gap", topic, title }], outdated: [{ id, topic, title }],
  release: { id, title, reused } | null,
  estimate: { calls, inputTokens, outputTokens, usd, maxUsd, priced, model },
  ai?: { canUse, reason, message }, model, calls, costUsd,
  stopped?: { code, message } }
```

- `runId` is the AI run (`GET /v1/projects/:projectId/ai/runs/:id`), `releaseId` the release the entries are in.
- `stopped.code` says why a build ended early and kept what it wrote: `knowledge_build_budget` (its `budgetUsd`), `ai_agent_disabled`, `ai_budget_exceeded`, or `cancelled` (status `cancelled`).
- A build the server stopped while it ran is `failed` with `error.code: "knowledge_build_interrupted"`.
- Issues are tasks of the kind `knowledge_issue` ([Tasks](automations-and-webhooks.md#tasks)).

Read rules:

- Entries are of the private type `knowledgeEntry`. A token reads them only with it in `types.read`, or with every type.
- A cited document the caller may not read has `title: null` and counts as missing in `freshness`.
- An entry the caller may not read is `404 knowledge_entry_not_found`, like a missing one.

```bash
curl -X PUT "$SEPARE/v1/projects/$PROJECT/knowledge" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "dryRun": true, "bases": [{ "name": "Support", "dataset": "production", "sources": [{ "dataset": "production", "filter": "_type == \"guide\"" }] }] }'
```

Errors: `400 invalid_knowledge_settings`, `404 knowledge_base_not_found`, `404 knowledge_entry_not_found`, `404 knowledge_build_not_found`, `409 knowledge_build_running`, `409 knowledge_build_finished`, `409 knowledge_base_invalid`, `403 ai_agent_disabled` ([Error codes: knowledge bases](error-codes/content-features.md#knowledge-error-codes)).

## Live content

A Server-Sent Events stream of content changes. It sends cache tags and document ids, never document content: clients refetch what changed. `client.live.events()` in the SDK, `<SepareLive/>` for Next.js and the MCP tool [`wait_for_changes`](../mcp-tools/core-tools.md#live-content) use it. Guide: [Live content](../../guides/live-content.md).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/data/live/:dataset` | A, S, T | `?perspective=published\|drafts\|raw` (or `includeDrafts=true` for `drafts`), `?lastEventId=` (or the `Last-Event-ID` header), `?tag=` (request tag for logs), `?presence=1` or `?presence=dataset`, and `?session=` ([Presence](#presence)). |

- **GET `/p/:projectId/v1/data/live/:dataset`**: Response: `text/event-stream`.

Access is the query endpoint's:

- anonymous callers get `published` on public datasets;
- `drafts` and `raw` need `content:read`;
- write-only tokens get `403 write_only_token`.

Each subscriber only hears about documents it could read. Private types (form submissions) reach only principals that may read them. Custom roles and tokens with a type scope only hear about what it lets them read, on every perspective.

Credentials are checked again at every ping. A revoked token or ended session gets a `goaway` event, and the stream closes.

```bash
curl -N "$SEPARE/p/$PROJECT/v1/data/live/production"
```

```text
retry: 3000

event: welcome
data: {"type":"welcome","projectId":"38mtb72w","dataset":"production","perspective":"published","lastEventId":"mw6ftjzq0mop-41","at":"2026-11-07T13:26:55.094Z","pingSeconds":25}

id: mw6ftjzq0mop-42
data: {"type":"change","id":"mw6ftjzq0mop-42","tags":["separe:38mtb72w:ds:production","separe:38mtb72w:untyped","separe:38mtb72w:type:post","separe:38mtb72w:doc:hello-world","separe:38mtb72w:routes"],"documentIds":["hello-world"],"perspective":"published","at":"2026-11-07T13:27:01.305Z"}

event: ping
data: {"type":"ping","at":"2026-11-07T13:27:20.094Z"}
```

**Events.** The format is a stable contract; fields may be added, never removed or renamed.

| Event | `data` | Meaning |
|---|---|---|
| `welcome` | `{ type, projectId, dataset, perspective, lastEventId, at, pingSeconds }` | First frame. `lastEventId` is the newest event id at connect time (a cursor). |
| `message` (no `event:` line) | `{ type: "change", id, tags, documentIds, perspective, at, scope?, transactionId?, author?, sig? }` | One committed write. The SSE `id:` equals `data.id`. |
| `ping` | `{ type, at }` | Keep-alive every `pingSeconds` (25). |
| `restart` | `{ type, reason, lastEventId, at, tags, sig? }` | The missed events cannot be replayed (`server_restarted`, `history_too_old`, `invalid_event_id`): refetch everything, continue from `lastEventId`. |
| `reconnect` | `{ type, reason, at }` | The server ends the stream (`shutdown`, `max_age` after an hour, `slow_consumer`): reconnect with `Last-Event-ID`. |
| `goaway` | `{ type, reason, at }` | The credentials are no longer valid (`unauthorized`, `forbidden`): do not reconnect with them. |
| `presence` | `{ type, documentId, presence, at, scope? }` | Only with `?presence=1` or `?presence=dataset`: who is in a document changed ([Presence](#presence)). Never replayed. |

- **`restart`**: `tags` is the project's root tag, `["separe:<projectId>"]`.

**Change event fields.**

| Field | Description |
|---|---|
| `id` | Event id `<boot>-<seq>`, increasing within one server process. Send it back as `Last-Event-ID`. |
| `tags` | Cache tags to revalidate. |
| `documentIds` | Changed ids as stored: drafts keep their `drafts.` prefix. Empty when `scope` is `dataset`. |
| `perspective` | `published` when at least one published document changed (every perspective is affected); `drafts` when only drafts changed. |
| `scope` | `dataset` for changes the server noticed without a document list (bulk import, snapshot restore). |
| `transactionId`, `author` | Only for principals with `content:read` on the dataset. `author` is `{ id, name, kind }`, `kind` one of `user`, `token`, `agent`, `system`. |
| `fields` | Only for principals with `content:read`: `{ "<document id>": ["title", "body"] }`, the top-level fields each changed document had changed. Updates of existing documents in writes of up to 50 documents; a new draft of a published document is compared with the published version. |
| `sig` | On change and `restart` events when the project has a preview secret. |

- **`tags`**: the same tags as query `cacheTags`, the CDN `Cache-Tag` header and `separeFetch`:
  - `separe:<projectId>:ds:<dataset>`;
  - `separe:<projectId>:untyped`, on every change, because queries without a type filter may be affected;
  - `separe:<projectId>:type:<type>` and `separe:<projectId>:doc:<id>` (the id without `drafts.`) per changed document;
  - `separe:<projectId>:routes` when a published document changed (route resolver responses).
- **`perspective`**: `published` subscribers only receive `published` events.
- **`scope`**: The tags then include the project's root tag `separe:<projectId>`: refetch everything. Also for one write that touched more than 1,000 documents (e.g. a large release): the tags then name the changed types but no documents.
- **`sig`**: a Base64url HMAC-SHA256. Websites check it before expiring cache tags ([Verified revalidation](../../guides/live-content.md#verified-revalidation)). The MCP tool `wait_for_changes` does not include it.
  - The key is `HMAC-SHA256(previewSecret, "separe-live-v1")`.
  - A change event signs the JSON array `["separe-live-v1", "change", id, at, scope or null, tags]`.
  - A restart signs `["separe-live-v1", "restart", lastEventId, at, tags]`.

**Resume.** Each dataset keeps its last 500 events in memory. A reconnect with `Last-Event-ID` (header, or `?lastEventId=` because `EventSource` cannot set headers on its first request) replays the events after it that the subscriber may see, in order; when they are no longer all in the buffer, or the id comes from an earlier server process, the stream sends `restart` instead.

**Limits.**

- At most `SEPARE_LIVE_MAX_PER_CLIENT` open streams (default 20) per token, user or, for anonymous callers, client IP (an IPv6 /64 is one client).
- At most `SEPARE_LIVE_MAX_CONNECTIONS` (default 2000) per instance.
- Anonymous callers together hold at most 90% of the instance limit (1800 of 2000). The rest stays free for members and tokens.
- Beyond that: `429 too_many_connections` with `Retry-After: 10`.
- MCP `wait_for_changes` calls that are waiting count against the same caps.
- The firewall applies to the request like any other. Analytics counts one request per connection, not per event.
- A reader that stops reading is dropped (`reconnect`, `slow_consumer`) once more than 1 MB is queued for it, instead of buffering without bound.

An open stream costs a socket and a few kilobytes, and does no work until something changes. It never touches the query path. Each change is matched against every subscriber's read rules once, after the write has returned.

**Headers.** `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-store, no-transform`, `X-Accel-Buffering: no` (nginx does not buffer the stream). Browsers on other origins need a [CORS origin](projects.md#cors-origins); the preflight allows `Last-Event-ID`.

**Processes.** The event hub lives in memory, like the content mirror and the query cache, so one Separe process serves both the writes and the streams (see [Deployment](../../self-hosting/deployment.md)).

Errors: `400 bad_request` for an unknown perspective, `401 unauthorized` for drafts or private datasets without a token (and for `presence=1` or `presence=dataset` without one), `403 forbidden` / `403 write_only_token`, `404` for an unknown project, dataset or API version, `429 too_many_connections`.

## Presence

Who has a document open, and in which field. The Studio shows it as avatars in the editor; agents read it before they write. Guide: [Collaboration](../../guides/collaboration.md).

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/p/:projectId/v1/data/presence/:dataset` | S, T | Announce the caller in a document, or leave it. |
| GET | `/p/:projectId/v1/data/presence/:dataset` | S, T | `?documentId=`: who is in that document. Without it: every document of the dataset with someone in it. |

- **POST `/p/:projectId/v1/data/presence/:dataset`**: Body `{ session, documentId, path?, state?, selection? }`.
  - `session`: a random id per browser tab or agent run, 8 to 64 letters, digits, `_` or `-`.
  - `path`: the field the caller is in (`title`, `seo.title`, `body`, `body.en`, `body[_key=="a1"].text`), or none. It must start with a field of the document's type, at most 120 characters (others see it as "In <field>"): anything else is `400 bad_request`.
  - The Studio names list items by `_key`, not by index, so everyone agrees on the place while a list moves. It sends nested paths too: a field of an object, of a list item, or of a block in rich text.
  - `state`: `viewing` (default) or `editing`.
  - `selection`: the caret or selection inside the Portable Text field at `path` (see below), also a nested one such as `body[_key=="t1"].body` (a toggle's content). Only with a `path`; anything but keys and offsets is `400 bad_request`.
  - Answer: `{ documentId, presence, heartbeatSeconds, ttlSeconds }`. Send it again every `heartbeatSeconds` (15) to stay listed.
  - `{ session, leave: true, documentId? }` leaves the document, or every document of the session: `{ left }`.
- **GET `/p/:projectId/v1/data/presence/:dataset`**: `?documentId=` answers `{ documentId, presence }`. Without it: `{ documents: [{ documentId, type, presence }] }`, only documents the caller may read.
  - Who is there, everywhere. Where they are (`path`, `selection`) only in a document the caller is in: pass `?session=<your session>`, announced there with POST. Elsewhere `path` is `null` and there is no `selection`, as in the live stream's list events.
  - MCP `get_document` lists `path` (an agent checks which field someone is in before it writes), never `selection`.

A presence entry:

```json
{ "session": "tab_k3j4h5g6f7d8a9s0", "kind": "user", "id": "usr_…", "name": "Anna Schmid", "path": "title",
  "state": "editing", "at": "2026-11-25T09:12:03.120Z", "self": true }
```

- `kind` is `user`, `token` or `agent`.
- `selection` (only while the caller is in a Portable Text field) is where their caret or selection is. Each point names the block's `_key`, the span's `_key` (none on a block object) and the offset in the span's text, so it stays in place when others edit elsewhere:

  ```json
  { "anchor": { "block": "a1b2c3", "child": "s1", "offset": 4 }, "focus": { "block": "a1b2c3", "child": "s1",
    "offset": 11 } }
  ```

  Keys are 1 to 64 letters, digits, `_` or `-`; offsets whole numbers from 0 to 1,000,000. Leaving the field (another `path`, or none) drops it.
- An agent's write adds an `agent` entry at the first field it changed, for 20 seconds. Agents are tokens with an agent tag, the assistant and AI actions.
- `self` marks the caller's own entries (its other tabs).
- Entries carry no email address.

**Rules.**

- Presence needs `content:read` on the dataset and read access to the document (type scope, private types and documents, templates).
  - Anonymous: `401 unauthorized`. Write-only tokens: `403 write_only_token`.
  - A document the caller may not read answers `404 not_found`, as a missing one does.
- Who an entry is comes from the credential, never from the body. A session belongs to the credential that announced it: another one cannot move or end it.
- "See as another user" reads presence but never announces it.
- An entry expires `ttlSeconds` (45) after its last heartbeat. When the live stream that carried `?session=` closes, its entries end after five seconds, unless the tab reconnects.
- A credential holds at most 5 sessions in one document and 50 entries in all; the oldest go.
- A credential sends at most 60 heartbeats in 10 seconds (the Studio sends one every 15 seconds, and when the field or the resting caret changes, about once a second while someone types). More is `429 presence_rate_limited` with `Retry-After` and `details: { limit, windowSeconds, retryAfterSeconds }`. Leaving is never limited.
- Presence requests do not count toward the organization's `apiRequestsPerMonth`.

**Live events.** Open the live stream with `?presence=1&session=<the same session>`. It then also sends `event: presence` with the whole list of a document whenever it changes:

- only for the documents that session is in (it announced itself there and has not left), and only while the stream's credential may read them;
- at most one event per document every 300 ms; changes in between arrive together.

Without `session` the stream sends no presence events for documents. Closing the stream ends the session's presence.

**Document lists.** `?presence=dataset&session=<…>` sends the same events for the documents the session is in, and for every other document of the dataset the credential may read an event with `"scope": "dataset"` when the people in it change:

- entries without `path` (`null`) and without `selection`;
- a new field or caret position is no news; someone arriving or leaving is (an empty `presence` list when the last one left);
- the Studio reads `GET /data/presence/:dataset` when the stream (re)connects and every 30 seconds while a list or a view (table, board, gallery) is open, and applies the events in between. Each row follows its own document: an event re-renders only the rows of that document.

```json
{ "type": "presence", "scope": "dataset", "documentId": "post-1", "presence": [{ "session": "tab_…",
  "kind": "user", "id": "usr_…", "name": "Anna Schmid", "path": null, "state": "editing",
  "at": "2026-11-25T09:12:03.120Z" }], "at": "2026-11-25T09:12:03.400Z" }
```

**Processes.** Entries live in the database (`presence` table), so every process on one database answers the same list.

- On Postgres every change is also announced on the channel `separe_presence` (`NOTIFY`: the project, the dataset and the sending process, no document ids). The other processes re-read that dataset's presence from the table and tell their streams about the documents that changed, at once. Re-reads are coalesced: at most 4 datasets every 250 ms. Every role of the database can see the channel, so give Separe a database of its own ([Storage: Hardening](../../self-hosting/storage.md#hardening-postgres-and-s3)).
- SQLite is one process: nothing to announce.

## Preview and visual editing

The website preview behind the Studio's Preview menu and Presentation tool. Guide: [Visual editing](../../guides/visual-editing.md).

- All of these routes need `content:read` on the dataset: `401` anonymous, `403` otherwise.
- They answer `Cache-Control: private, no-store`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/preview/:dataset/config` | S, T | `{ origins, targets: [{ site, label, url, origin }], token: { available, ttl }, studioUrl }`. |
| GET | `/p/:projectId/v1/preview/:dataset/doc/:id` | S, T | `?site=&lang=`. |
| POST | `/p/:projectId/v1/preview/:dataset/token` | S, T | `{ token, expiresAt, ttl, method: "POST", field: "secret" }`. |
| POST | `/p/:projectId/v1/preview/:dataset/check` | S, T | `{ site?, path? }` (or the same as query parameters; default: every site, path `/`). |

- **GET `/p/:projectId/v1/preview/:dataset/config`**: The preview origins the Studio may frame, one target per site (or the project preview URL), whether draft-mode tokens can be issued. Never the secret.
- **GET `/p/:projectId/v1/preview/:dataset/doc/:id`**: the document's page on every site it appears on (drafts perspective, through the route index), and its draft-mode URL.

  ```text
  { id, type, targets: [{ site, label, lang, path, pageUrl, previewUrl, reason? }] }
  ```

  - `previewUrl` is `null` when the site has no preview URL.
  - `path` is `null`, with a `reason`, when the document has no page.
  - `404` for unknown documents, or types outside the read scope. `400 preview_unavailable` for private types.
- **POST `/p/:projectId/v1/preview/:dataset/token`**: a draft-mode token, `tsp1.<payload>.<HMAC-SHA256>`.
  - It is signed with the preview secret, valid for 5 minutes, and bound to the project and dataset.
  - POST it to the site's draft-mode route as `secret`. Never put it into a URL.
  - `409 preview_secret_missing` without a preview secret. `403 preview_not_allowed` for roles and tokens limited to some document types.
- **POST `/p/:projectId/v1/preview/:dataset/check`**: calls each site's draft-mode route from the server, the way Presentation does. MCP: `check_preview`. Guide: [Check the preview connection](../../guides/visual-editing.md#check-the-preview-connection).
  - Each call is a `POST` with a fresh draft-mode token as `secret` and `redirect=<path>`, with an 8 s timeout.
  - It returns `{ ok, checks: [{ site, label, url, status, httpStatus?, response?, notRunning?, message, hint? }], docs, demoWebsite? }`.
  - `demoWebsite` (`{ command, docs }`) is there for a project with the demo's content model: the [`separe demo website`](../cli/server.md#demo-website) command that starts the demo's website. The hint of a website that is not running names it.
  - `status` is `ok` (a redirect or `2xx`), `invalid_secret` (`401`/`403`), `not_found` (`404`), `method_not_allowed` (`405`), `site_error`, `unreachable`, `blocked` (a private address while `SEPARE_ALLOW_PRIVATE_NETWORK` is off), `no_preview_url` or `no_secret`.
  - `response` is the first 200 characters of the site's answer, as text.
  - `notRunning: true` comes with `unreachable` when a loopback address (`localhost`, `127.0.0.1`) refused the connection: nothing runs there, for example the demo's example website.
  - It never returns the token or the secret.
  - `404 not_found` for an unknown `site`. `403 preview_not_allowed` for roles and tokens limited to some document types.

Settings:

- `settings.preview` is `{ url?, secret?, origins? }`.
- `origins` (at most 20, `scheme://host[:port]`) adds origins the Studio may frame, besides the preview URL's and every site's.
- Only admins see `secret` in project responses. Members and API tokens never do.
- The Studio's `Content-Security-Policy` adds the preview origins of the signed-in user's projects to `frame-src` and `form-action`.
