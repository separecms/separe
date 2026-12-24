---
updated: 2026-12-24
---

# Benchmarks

Measured throughput and latency of Separe at 1,000, 10,000 and 50,000 documents, on SQLite and Postgres, and how to run the load tests yourself.

To learn how the caches work and how to size a server, read [Performance and caching](../self-hosting/performance-and-caching.md) instead.

**On this page**

- [Running the benchmarks](#running-the-benchmarks)
- [Measured numbers](#measured-numbers)
- [SQLite and Postgres](#sqlite-and-postgres)
- [Large instances and query plans](#large-instances-and-query-plans)
- [Discussions](#discussions)
- [Custom feeds](#custom-feeds)
- [Search](#search)
- [Analytics](#analytics)
- [Validation after an import](#validation-after-an-import)

**What this page covers.** Each section names the scenarios it measured, and only those. Some combinations have no current numbers, and none are implied:

- Write throughput (requests a second under load) against a remote Postgres. [Remote Postgres](#remote-postgres) has read throughput and the time of single writes only.
- Image transforms on Postgres with a cache miss, and the "more read scenarios" table on Postgres.
- Sizes above 50,000 documents in the load tests. [Large instances](#large-instances-and-query-plans) covers per-statement costs at 228,000 documents.

Measure what is missing with the harness below.

## Running the benchmarks

The harness runs in a checkout of the repository.

1. Run every size and every scenario:

   ```bash
   npm run bench    # 1k, 10k and 50k, every scenario, 5 s each
   ```

2. Narrow the run when you measure one change:

   ```bash
   npm run bench -- --sizes 10000 --only q.,doc.    # one size, scenarios by name prefix
   npm run bench -- --repeat 3                      # median of three runs per scenario
   ```

3. Compare the JSON results in `.bench/results/`. Run on an otherwise idle machine and compare medians, because the load generator and the server share the CPU.

### Options

Pass extra server environment, for example with the query cache off (no memory for it):

```bash
npm run bench -- --env SEPARE_QUERY_CACHE_MAX_MB=0
```

Measure another checkout with the same harness:

```bash
npm run bench -- --server-root ../other-checkout
```

Apply instance firewall settings after the server starts:

```bash
npm run bench -- --firewall '{"mode":"enforce","rules":[…]}'
```

### The bench smoke gate

The "bench smoke" gate of `scripts/gates.sh` runs 300 documents and a few scenarios for 1 s each. It fails on errors.

```bash
npm run bench:smoke
```

### Postgres

Install the driver without saving it, then pass a Postgres URL. Each server run gets a fresh database, copied from a template of the dataset.

```bash
npm i --no-save pg
npm run bench -- --pg postgres://user:pass@127.0.0.1:5432/postgres --sizes 10000
```

`SEPARE_BENCH_PG` does the same as `--pg`. To model a managed database, add 1 ms to each round trip:

```bash
SEPARE_BENCH_PG=postgres://… npm run bench -- --env SEPARE_BENCH_DB_LATENCY_MS=1
```

### Single-purpose scripts

Generate a dataset of a given size:

```bash
node --disable-warning=ExperimentalWarning bench/generate.ts --size 40000 --out .bench/data/40000
```

Studio list and palette queries:

```bash
node --disable-warning=ExperimentalWarning bench/studio-lists.ts --dir .bench/data/40000
```

SQL statements per request kind:

```bash
node --disable-warning=ExperimentalWarning bench/statements.ts \
  --dir .bench/data/sqlite-10000 [--pg postgres://…] [--verbose]
```

Round trips and wall time per request with 2 ms added to each round trip:

```bash
SEPARE_BENCH_DB_LATENCY_MS=2 node --disable-warning=ExperimentalWarning bench/statements.ts --dir … --pg postgres://…
```

GROQ hot paths in process. Point `--dir` at a copy of `.bench/data/sqlite-50000`:

```bash
node --disable-warning=ExperimentalWarning bench/groq.ts --dir <copy of .bench/data/sqlite-50000> [--root ../other-checkout]
```

Reads during 500 SSE listeners and a 200-document release:

```bash
node --disable-warning=ExperimentalWarning bench/live-release.ts --size 10000 [--pg postgres://…]
```

Full-text search at 50,000 documents: the index build, the write overhead and the query latency ([Search](#search)):

```bash
node --disable-warning=ExperimentalWarning bench/search.ts --docs 50000 [--queries 400] [--json]
```

The activity log at about 1,000,000 events: the filter bar's counts, filtered totals, list pages and the cost of writing an event ([The activity log at 1,000,000 events](#the-activity-log-at-1000000-events)). It needs an instance filled by `bench/seed-large.ts`:

```bash
SEPARE_DATA_DIR=.bench/large [SEPARE_DATABASE_URL=postgres://…] \
  node --disable-warning=ExperimentalWarning bench/activity.ts \
  [--only facets|count|list|group|write] [--json before.json] [--compare before.json]
```

Analytics at scale: the rollups the collector writes and the reports per period ([Analytics](#analytics)):

```bash
node --disable-warning=ExperimentalWarning bench/analytics.ts \
  [--projects 10] [--days 30] [--history 335] [--requests 20000] [--json]
```

What a write costs the reads after it, in process on a copy of a generated dataset: each delivery query as the first read after a publish and on warm views, and reads a second with no writes, with 5 publishes a second and with one publish per nine reads:

```bash
node --disable-warning=ExperimentalWarning bench/write-views.ts --data .bench/data/sqlite-50000 \
  [--reads delivery|indexes|seo] [--root ../other-checkout] [--seconds 8] [--json]
```

- `--reads indexes` reads through each index a write carries: posts of a category (`references()`), a word in the titles (`match`), a page of the Studio's post list (a sorted index) and a post by slug (a value index). It also times the first two reads on views built from scratch, what they cost after a write the server does not follow.
- `--reads seo` gives a fifth of the posts a focus keyphrase and reads the SEO plugin's keyphrase list.
- `--root` runs the server code of another checkout on the same data, for a before and after ([Reads after a write](#reads-after-a-write)).

The validation pass after a large import: its time and the longest wait of the event loop ([Validation after an import](#validation-after-an-import)):

```bash
node --disable-warning=ExperimentalWarning bench/validation.ts --docs 50000 [--json]
```

Memory and uncached query latency at a size:

```bash
node --expose-gc --disable-warning=ExperimentalWarning bench/memory.ts \
  --dir .bench/data/sqlite-200000 [--pg postgres://…] [--load single]
```

### What the harness does

The harness generates deterministic datasets once into `.bench/data/` and reuses them. It writes them through the normal write pipeline: posts with Portable Text, references, localized fields and images, page-builder pages, products and 5 % drafts.

Each size runs in its own server process on a copy of the data, on ports 4430 and up. The harness writes JSON to `.bench/results/` and reports:

- throughput, and p50, p95 and p99 latency;
- errors;
- server CPU and RSS;
- cache hit rates;
- startup time and the time of the first query (when the dataset mirror is loaded).

`bench/statements.ts` starts the server in process and counts the SQL statements each kind of request runs. On Postgres it counts the round trips the server waited for, and the write-behind statements.

## Measured numbers

How they were measured:

- On an Apple M4 Pro (12 cores, 24 GB), macOS, Node 24, with the load generator on the same machine and nothing else running. Treat the numbers as relative: compare rows, not machines. [A 4-core server](#a-4-core-server) has the same run on a small server.
- With `npm run bench -- --sizes 10000,50000 --repeat 3`: the median of three runs per scenario, after a 1 s warm-up.
- With 16 concurrent keep-alive connections unless noted. Writes use 1 or 16.
- With the query cache on (the default), and Postgres 17 in Docker on the same host (round trip 0.2 to 0.3 ms) for the Postgres column.
- With the search index built before the first scenario. On a fresh dataset the first search builds it in the background.

The datasets:

- 55 % posts (Portable Text body, author and category references, localized title, image).
- 8 % page-builder pages (5 to 6 sections, references to posts, hidden and scheduled sections).
- 1 % authors, 20 categories, 24 images, and the rest products.
- 5 % of posts have a draft. "50k" is 51,375 documents.

Read scenarios rotate parameters (200 slugs, 10 pages, 50 search words), so the cache serves many different keys. No scenario had errors.

Each cell is requests per second, with p99 in milliseconds in parentheses.

### Delivery, the Studio, agents and writes

| Scenario | Size | SQLite | Postgres |
|---|---:|---:|---:|
| Post by slug (cached) | 10k | 20,468 (1.6) | 20,571 (1.6) |
| Post by slug (cached) | 50k | 19,498 (1.7) | 19,213 (1.7) |
| Post by slug, read token | 10k | 17,555 (2.1) | 17,492 (1.8) |
| Post by slug, read token | 50k | 17,018 (1.9) | 16,596 (2.0) |
| `/data/doc/:id` | 10k | 17,471 (2.2) | 18,379 (1.9) |
| `/data/doc/:id` | 50k | 17,376 (2.1) | 16,972 (2.4) |
| Studio list page, session | 10k | 13,662 (1.0) | 14,082 (0.9) |
| Studio list page, session | 50k | 13,117 (1.3) | 12,897 (2.1) |
| Query with `resultSourceMap` | 10k | 15,168 (2.3) | 15,148 (2.1) |
| Query with `resultSourceMap` | 50k | 14,635 (2.3) | 12,905 (3.3) |
| MCP `query` | 10k | 2,985 (9.1) | 3,339 (5.0) |
| MCP `query` | 50k | 3,178 (5.3) | 3,297 (5.4) |
| Create a draft, 1 writer | 10k | 627 (5.2) | 171 (16.9) |
| Create a draft, 1 writer | 50k | 413 (13.6) | 171 (22.2) |
| Edit + publish, 1 writer | 10k | 262 (10.7) | 55 (38.3) |
| Edit + publish, 1 writer | 50k | 204 (16.1) | 56 (34.5) |
| Create drafts, 16 writers | 10k | 357 (87.1) | 199 (148.8) |
| Create drafts, 16 writers | 50k | 357 (114.7) | 200 (165.5) |
| 90 % reads / 10 % publishes | 10k | 1,896 (17.2) | 649 (44.3) |
| 90 % reads / 10 % publishes | 50k | 1,579 (22.1) | 611 (47.8) |
| MCP `create_document` | 10k | 267 (19.9) | 155 (28.4) |
| MCP `create_document` | 50k | 246 (20.0) | 153 (37.9) |
| Image transform, cache hit | 10k | 9,668 (7.2) | 9,934 (7.8) |
| Image transform, cache hit | 50k | 7,837 (14.1) | 7,260 (18.1) |

The mixed scenario depends on how many documents earlier write scenarios created.

### More read scenarios

| Scenario | Size | SQLite | Postgres |
|---|---:|---:|---:|
| Filter + order + page | 10k | 18,510 (1.8) | 18,734 (1.7) |
| Filter + order + page | 50k | 17,655 (1.9) | 17,478 (2.0) |
| Latest 20 posts, 3 derefs each | 10k | 14,612 (2.3) | 15,280 (2.1) |
| Latest 20 posts, 3 derefs each | 50k | 14,284 (2.3) | 14,257 (2.3) |
| Page-builder page | 10k | 18,487 (2.1) | 18,743 (1.8) |
| Page-builder page | 50k | 17,873 (2.1) | 17,723 (2.1) |
| count() + math::avg | 10k | 17,961 (2.3) | 19,493 (1.7) |
| count() + math::avg | 50k | 18,378 (2.2) | 18,387 (1.9) |
| Text `match` + order | 10k | 17,625 (2.0) | 18,236 (1.8) |
| Text `match` + order | 50k | 17,161 (2.2) | 17,067 (2.0) |
| Full scan without `_type` | 10k | 19,838 (1.7) | 20,756 (1.7) |
| Full scan without `_type` | 50k | 19,470 (2.0) | 19,325 (2.0) |
| Studio palette: 300 newest | 10k | 10,574 (1.0) | 10,731 (0.9) |
| Studio palette: 300 newest | 50k | 10,082 (1.1) | 9,721 (1.7) |
| `sitemap.xml` (the index) | 10k | 15,664 (1.9) | 15,965 (1.5) |
| `sitemap.xml` (the index) | 50k | 14,980 (1.6) | 14,743 (1.6) |
| `feed.xml` (site feed, 20 items) | 10k | 13,359 (2.1) | 13,598 (1.6) |
| `feed.xml` (site feed, 20 items) | 50k | 12,890 (1.9) | 13,060 (1.7) |
| A type feed | 10k | 10,426 (2.3) | 10,703 (2.2) |
| A type feed | 50k | 10,447 (1.9) | 10,109 (2.4) |
| Image transform, cache miss | 10k | 133 (123.2) | 131 (134.4) |
| Image transform, cache miss | 50k | 134 (124.7) | 132 (128.3) |

### Requests that work through the dataset

These requests do work for every document they cover, so they slow down as the dataset grows:

| Scenario | Size | SQLite | Postgres |
|---|---:|---:|---:|
| Full-text search, one common word, first time | 10k | 68 (448) | 31 (1001) |
| Full-text search, one common word, first time | 50k | 19 (1397) | 5.0 (2404) |
| Full-text search, one common word, repeated | 10k | 4,832 (6.6) | 279 (185) |
| Full-text search, one common word, repeated | 50k | 4,154 (8.2) | 240 (184) |
| Custom feed of every post | 10k | 1,900 (7.1) | 1,744 (7.7) |
| Custom feed of every post | 50k | 1,003 (11.9) | 910 (14.5) |
| One sitemap file of the index | 10k | 1,644 (9.0) | 1,415 (11.0) |
| One sitemap file of the index | 50k | 1,489 (10.5) | 1,502 (8.3) |
| Issues report | 10k | 19,467 (0.4) | 3,195 (3.2) |
| Issues report | 50k | 16,592 (0.8) | 2,929 (4.0) |
| View with 3 rollups and a formula | 10k | 1,304 (5.8) | 1,236 (6.7) |
| View with 3 rollups and a formula | 50k | 741 (10.6) | 764 (9.7) |
| Every post in one query, unpaged | 10k | 418 (19.6) | 443 (16.2) |
| Every post in one query, unpaged | 50k | 16 (679.0) | 16 (577.6) |

- **Full-text search** is measured with words that almost every post has, 16 searches at a time: the slow case of [Search](#search). A single search of a rare word takes a few milliseconds.
  - "First time" runs with the query cache off (`--env SEPARE_QUERY_CACHE_MAX_MB=0`): every search ranks every match. "Repeated" is the default: what a search found stays in the query cache until the dataset changes, and a repeated search reads only the page's highlights.
  - In process with the cache off, one search of a common word takes 20 ms on SQLite and 108 ms on Postgres at 50,000 documents ([Search](#search)).
- **Every post in one query** is not what the Studio sends: its lists load 50 rows at a time (the "Studio list page" row above).
- **The issues report** reads only the documents that have errors or stray data, through two partial indexes. Its time grows with the number of those documents, not with the dataset.
- **A view with rollups** finds each row's related documents once per version of the dataset, through the equality index of the relation. The first request after a write pays for every row; the next ones reuse the matches ([GROQ at 50,000 documents](#groq-at-50000-documents)).

### Reads after a write

Measured with `bench/write-views.ts` on the 50k SQLite dataset, the code before and after the sorted index and the caches carried over a write, back to back. The machine was the Apple M4 Pro (12 cores), quiet (load average below 3).

The first read after a publish, in milliseconds (uncached):

| Read | Before | After | Warm views |
|---|---:|---:|---:|
| Latest 20 posts, derefs | 4.7 | 0.15 | 0.05 |
| Studio list page (50 of 27,500 posts) | 6.3 | 1.3 | 0.87 |
| Posts of a category (`references()`) | 0.05 | 0.06 | 0.03 |
| A word in the titles (`match`) | 0.05 | 0.05 | 0.02 |
| Post by slug | 0.04 | 0.05 | 0.02 |
| SEO keyphrase list (5,500 keyphrases) | 5.6 | 0.48 | 0.05 |

- **The indexes follow the write.** Built from scratch, the first two reads cost 30 to 50 ms each: the views and the index again. Carried over the write, the reference, word and value index reads cost what they cost on warm views.
- **Sorted lists** read the type in sorted order from a sorted index, and a write moves only the changed documents.
- **The SEO keyphrase list** is kept with the reader's view; after a write only the changed documents are read again.

One publish per nine reads, reads served a second:

| Reads | Before | After |
|---|---:|---:|
| The delivery queries | 1,030 | 2,050 |
| The index reads | 510 | 1,050 to 1,310 |
| The SEO keyphrase list | 210 | 1,840 to 1,900 |

### Startup and memory

| Size | Startup ms | First query ms (mirror build) | RSS idle MB | RSS after first query MB | RSS after all scenarios MB |
|---|---:|---:|---:|---:|---:|
| SQLite 10k | 995 | 156 | 293 | 395 | 614 |
| SQLite 50k | 1047 | 1441 | 285 | 610 | 1280 |
| Postgres 10k | 1071 | 295 | 314 | 469 | 1028 |
| Postgres 50k | 1072 | 1302 | 304 | 840 | 932 |

### A 4-core server

The same run on a small cloud server: 4 shared cores (Intel Skylake, 2.0 GHz), 7 GB of memory, Linux, Node 24, SQLite. The load generator ran on the server too and took a large part of the four cores, so a server with its clients elsewhere answers more.

| Scenario | Size | SQLite |
|---|---:|---:|
| Post by slug (cached) | 10k | 2,152 (16.2) |
| Post by slug (cached) | 50k | 2,105 (16.6) |
| `/data/doc/:id` | 10k | 1,994 (17.5) |
| `/data/doc/:id` | 50k | 1,819 (19.4) |
| Studio list page, session | 10k | 1,201 (11.3) |
| Studio list page, session | 50k | 1,208 (9.2) |
| MCP `query` | 10k | 251 (76.3) |
| MCP `query` | 50k | 196 (84.8) |
| Create a draft, 1 writer | 10k | 125 (30.9) |
| Create a draft, 1 writer | 50k | 72 (53.3) |
| Edit + publish, 1 writer | 10k | 58 (47.8) |
| Edit + publish, 1 writer | 50k | 26 (233.7) |
| Create drafts, 16 writers | 10k | 162 (129.3) |
| Create drafts, 16 writers | 50k | 156 (146.6) |
| Image transform, cache hit | 10k | 788 (82.1) |
| Image transform, cache hit | 50k | 633 (121.0) |

### What the numbers say

- **Delivery reads do not depend on dataset size.** Lookups by slug, lists and full scans use the value index, top-k ordering and lazy views. With the cache, every repeated read is under 1 ms at p50 and about 2 ms at p99 at any size. Throughput is limited by HTTP handling, so it follows the speed of one core.
- **Writes** do more than store the document: validation, history, the search index, the route index and the webhooks' outbox. A single writer creates 400 to 630 drafts a second on SQLite and about 170 on Postgres, and publishes 200 to 260 edits a second on SQLite and about 55 on Postgres. Concurrent writers serialize.
  - The table measures writes after the read scenarios, on a server that holds what those reads warmed (search results, views with rollups). On a server that has served no reads, a single writer creates about 890 drafts a second on SQLite at 10,000 documents.
- **The search index costs writes the most.** SQLite merges its text index between requests, after every 32 small writes or a pause of half a second, never inside a write. A client that writes without a pause waits for those steps. Measured in process on a copy of the 10k and 50k datasets (3,000 writes each, the event loop yielding between writes as it does between requests), a created draft costs 0.9 ms of CPU at 10,000 documents and 1.1 to 1.3 ms at 50,000, and an edit + publish 2.3 ms and 3.9 ms. Merging after every write, and building the dataset's public view for the webhooks on every publish, cost 15 to 20 % more.
- **Mixed traffic** (one publish per nine reads) is bounded by writes. Every publish invalidates the dataset's cached results, so the first read of each query after a write evaluates it again. The dataset's views and their indexes follow the write instead of being built again ([Performance and caching](../self-hosting/performance-and-caching.md#how-a-read-is-served)): a lookup by slug, or the latest 20 posts from a sorted index, right after a publish costs about what it costs on warm views ([Reads after a write](#reads-after-a-write)).
- **Agents.** An MCP `query` is answered about 3,000 times a second, a `create_document` about 250 times on SQLite.
- **Cold image transforms** cost about 60 ms each (pool of 6). Cached transforms are served 8,000 to 10,000 times a second. Warm the sizes your site uses.
- **The Studio's document list** loads 50 rows at a time ([Studio at scale](../self-hosting/performance-and-caching.md#studio-at-scale)). The command palette query is cached.
- **Startup** is about 1 s at any size. The dataset mirror loads on the first query (1.4 s at 50k).
- **Memory** is dominated by the mirror: about 290 MB idle, 400 MB with 10k documents loaded, 610 MB with 50k on SQLite. The query cache adds at most `SEPARE_QUERY_CACHE_MAX_MB` (64 MB). The last column includes image transform buffers from sharp.

## SQLite and Postgres

Both backends answer reads from the same in-memory mirror, and differ in what a write costs:

- **Reads run no SQL.** The project, datasets, schema version, tokens, sessions, memberships, CORS rules and webhooks are cached in the process until one of their tables changes ([Storage: performance and sizing](../self-hosting/storage.md#performance-and-sizing)).
- **A commit is one round trip on Postgres.** It sends its documents, revisions and the transaction row together. Slug and `unique` checks are lookups in a maintained value index. Log-like writes (audit log, activity, last-used stamps) do not make the request wait.
- **Live content and releases.** With 500 SSE listeners and a publish every 50 ms, cached reads run at about 20,000 requests a second. A 200-document release publish takes 14 round trips (153 ms).

Statements per request, at 10,000 documents. For Postgres, the count is the round trips the server waits for. Write-behind statements are sent without waiting.

| Request | SQLite | Postgres | Postgres write-behind |
|---|---:|---:|---:|
| cached query (anonymous) | 0 | 0 | 0 |
| uncached query (anonymous) | 0 | 0 | 0 |
| cached query (read token) | 0 | 0 | 0 |
| GET /data/doc/:id (anonymous) | 0 | 0 | 0 |
| Studio list page (session, cached) | 0 | 0 | 0 |
| Studio list page (admin token, cached) | 0 | 0 | 0 |
| GET /v1/auth/me (session check) | 2 | 2 | 0 |
| GET /v1/projects/:id (session) | 0 | 0 | 0 |
| POST /v1/auth/login | 11 | 9 | 3 |
| create draft (mutate, admin token) | 23 | 1 | 2 |
| edit + publish (actions, admin token) | 32 | 9 | 3 |
| MCP tools/call query (agent token) | 0 | 0 | 0 |
| MCP tools/call create_document | 24 | 3 | 2 |
| query with resultSourceMap (read token) | 6 | 0 | 0 |
| preview config (session) | 6 | 0 | 0 |
| route resolve (anonymous) | 6 | 0 | 0 |
| image, transform cache hit | 0 | 0 | 0 |
| release publish, 200 documents | – | 14 | 201 |

### GROQ at 50,000 documents

Milliseconds per evaluation, measured in process with `bench/groq.ts` and the query cache off:

| Query | Rows | ms |
|---|---:|---:|
| type+field eq | 1 | 0.02 |
| type+range filter | 20 | 0.16 |
| order+slice | 20 | 5.54 |
| order+slice deep | 20 | 18.72 |
| order by 2 keys | 20 | 4.4 |
| references() type | 67 | 0.05 |
| references() count | 1 | 1.61 |
| deref 20 posts | 20 | 3.63 |
| count type+filter | 1 | 1.83 |
| aggregate | 1 | 6.21 |
| geo::distance | 20 | 0.21 |
| untyped field eq | 1 | 0 |
| projection all posts | 27500 | 12.34 |
| sourcemap: type+field eq | 0 | 0.01 |
| sourcemap: order+slice | 0 | 4.48 |
| sourcemap: deref 20 posts | 0 | 4.35 |
| sourcemap: projection all posts | 0 | 24.73 |

- `references($id)` in a filter uses a reverse-reference index of the dataset view, built on its second use (on its first from 10,000 documents of the type).
- A sub-query that compares with the document around it, such as a rollup's `*[_type == "post" && author._ref == ^._id]` once per row of a view, uses the equality index from its first use. Its matches are kept for the dataset version, so the filter, the order and the columns of a view find each row's related documents once. This holds when its condition reads only the document's fields, the outer values and parameters.
- `*[filter][a...b]` without `order` stops after enough matches.
- `match` in a filter uses a token index of the dataset view, built on its second use (on its first from 10,000 documents of the type). This covers `*[_type == "post" && title match $q]` and also `[title, excerpt] match $q`. The cost follows the number of matching documents, not the size of the type. At 50,000 documents:
  - a rare term takes 0.01 ms;
  - a term found in half of the posts takes 26 ms;
  - `match` + `order` + slice takes 2 ms;
  - `score()` takes 4 ms.
- Content source maps (`resultSourceMap`, visual editing) are cached with the query result.

### Remote Postgres

`SEPARE_BENCH_DB_LATENCY_MS` adds a fixed delay to each Postgres round trip, to model a database 0.5 to 2 ms away. This section measures reads under load and single writes. It has no numbers for writes under load or mixed traffic against a remote database.

Reads do not touch the database, so their throughput does not depend on the round trip. Requests per second at 10,000 documents, with p99 in milliseconds, by the measured round trip:

| Scenario | 0.2 ms | 0.9 ms | 1.45 ms | 2.8 ms |
|---|---|---|---|---|
| Post by slug (cached) | 28420 (1.24) | 28777 (1.17) | 28910 (1.22) | 27989 (1.37) |
| Post by slug, read token | 27609 (2.29) | 28419 (1.75) | 28599 (1.55) | 27477 (1.64) |
| Studio list page | 19219 (0.6) | 20176 (0.55) | 16112 (1.42) | 19748 (0.6) |
| MCP `query` | 8300 (2.18) | 8110 (3.17) | 7173 (5.17) | 7597 (3.91) |

A write waits for one round trip. Median wall time of one request on 1,000 documents, from `bench/statements.ts`, on the same host and with 2 ms added to each round trip:

| Request | Round trips | Same host | + 2 ms |
|---|---:|---:|---:|
| Create a draft | 1 | 3.2 ms | 6.2 ms |
| Edit + publish | 1 | 4.0 ms | 6.6 ms |
| MCP `create_document` | 1 | 3.4 ms | 11.0 ms |
| Add 200 versions to a release (one request) | 4 | 21 ms | 63 ms |

## Large instances and query plans

Two more scripts measure what each statement costs when the tables are large, and whether it uses an index.

Fill a new instance. It seeds the demo project and multiplies it: 228,000 documents, 1,000,000 revisions, 1,000,000 activity events over 18 months, 5,000 users, 50,000 sessions, 300,000 webhook deliveries, and the Trash, routes, releases, email, automation runs and AI calls in proportion. It works on both engines and takes five to seven minutes.

```bash
# Postgres
SEPARE_DATA_DIR=.bench/large SEPARE_DATABASE_URL=postgres://… \
  node --disable-warning=ExperimentalWarning bench/seed-large.ts
# SQLite
SEPARE_DATA_DIR=.bench/large-sqlite node --disable-warning=ExperimentalWarning bench/seed-large.ts
# A quick, small set
node --disable-warning=ExperimentalWarning bench/seed-large.ts --scale 0.01
```

Then explain the statements of about sixty common requests: the Trash, the activity log with each kind of filter, document history, users and sessions, profiles, webhook deliveries, releases, routes, email and automation runs.

```bash
export SEPARE_DATA_DIR=.bench/large SEPARE_DATABASE_URL=postgres://…
node --disable-warning=ExperimentalWarning bench/explain.ts --json before.json
node --disable-warning=ExperimentalWarning bench/explain.ts --compare before.json
```

- Each scenario is a real request against the in-process server, so the statements and their parameters are the product's own.
- Per scenario you get the request time (the median of three) and the number of statements. A list that asks the database once per row shows as a large number.
- Per statement you get the time, the rows and the plan: `EXPLAIN (ANALYZE, BUFFERS)` on Postgres, `EXPLAIN QUERY PLAN` and a timed run on SQLite. A scan of a whole large table is marked with `!`.
- `--only activity` runs one area, `--plans` prints the full plan of marked and slow statements.

### Requests on the large instance

Measured on Postgres 17 (default `en_US.utf8` collation, same host) with the data set above, on the Apple M4 Pro with a load average of about 3. The statement counts are exact.

| Request | Statements | Time |
|---|---|---|
| Trash, first page | 4 | 22 ms |
| Profiles of a project with 2,000 members | 7 | 39 ms |
| Activity of one document | 3 | 36 ms |
| Activity, page 200 | 4 | 38 ms |
| Activity, first page | 3 | 24 ms |
| Due webhook deliveries (50) | 5 | 2.3 ms |

- User lookups by id are cached with the other admin rows. The profiles of a project load in two statements. A webhook is read once per batch of deliveries.
- Events over several documents of a project have a partial index on both engines (`audit_bulk_documents`). On SQLite the activity of one document takes 3 ms.

### The activity log at 1,000,000 events

`bench/activity.ts` sends the activity requests of the Studio and the API to an instance filled by `bench/seed-large.ts` (1,010,000 events, 99 % of them in one project). Measured with other work running, Postgres 17 with the `C` collation in Docker, the median of five requests:

| Request | Postgres | SQLite |
|---|---|---|
| Filter bar, every dimension | 630 ms | 1.8 s |
| Filter bar, every dimension, one filter | 630 ms | 1.3 s |
| Filter bar, one dimension (the Studio) | 68 ms | 467 ms |
| Filter bar, organization | 869 ms | 2.0 s |
| Filtered total (category, via, outcome, actor kind) | 5–21 ms | 103–127 ms |
| First page | 18 ms | 28 ms |
| Writing one event | 51 µs | 113 µs |

How the counts stay fast:

- **SQLite reads the table for broad counts.** The store counts the scope's index entries first (up to an eighth of the table, a few milliseconds). When the scope holds more, counts and groupings read the table (`NOT INDEXED`), which is ten times faster than visiting every event through the project's index. A count of the scope alone reads only its index.
- **SQLite counts the dimensions of few values in one pass.** Category, action, via, outcome, actor kind, dataset, document type and target type come from one pass over the matching events, counted in the server. Actor, IP address, client, project and organization can have a value per visitor, so they stay a `GROUP BY` each, which SQLite can spill to disk instead of holding in memory.
- **Postgres has an index for the filters of few values** (`audit_project_dims`: project, category, outcome, via, actor kind). B-tree deduplication keeps it at 7 MB for 1,000,000 events, so filtered totals and the plain total read only it.
- **No separate total.** The facets answer's `total` comes with the first grouping (a window sum), not from a `COUNT(*)` of its own.

The writes on Postgres are write-behind (the request does not wait), and the test container runs with `fsync` off, so its write cost is the server's work, not the disk's.

### One row per request and Who

The Studio's events list asks for one row per request (`group=request`), and **Filter + › Who** counts the people agents acted for. The same data set, where one event in fourteen is an agent acting for a person. Measured on a machine with a load average of about 24, so read the numbers as an order of magnitude; the median of five requests:

| Request | Postgres | SQLite |
|---|---|---|
| One row per request, first page, the whole log | 304 ms | 354 ms |
| One row per request, page 200 | 355 ms | 373 ms |
| One row per request, last 30 days | 8 ms | 12 ms |
| One row per request, one person | 15 ms | 76 ms |
| One person's events (`actor=`), first page | 7 ms | 19 ms |
| Who, one dimension | 206 ms | 0.6–1.5 s |

- **The total of one row per request is a distinct count.** Each request with a matching event is one row and each event without a request id is its own, so the total is `COUNT(DISTINCT request_id)` plus the events without one. Checking every event for a better one in its request took 2.0 s on Postgres and 9.9 s on SQLite at this size. The page itself reads only the events it shows (2 to 25 ms).
- **Who reads the events once.** It groups them by actor and person together, a thousand pairs at this size, and adds each pair to both in the server. Reading the actors and the people as two columns read the events twice (3.3 s on SQLite).
- **The Studio's default period is 7 days**, which these requests answer in a few milliseconds. The whole log is the API's and MCP's default.

### What stays expensive

At 1,000,000 activity events, a few requests still read every event of the project:

| Request | Postgres | SQLite |
|---|---|---|
| The filter bar's counts, every dimension | 0.6–0.9 s | 1.3–2.4 s |
| Text search | 1.3–1.4 s | 0.7 s |
| Sort by actor | 200–250 ms | 1.2–1.4 s |

- Activity is kept for 90 days by default ([Activity: retention](../guides/activity.md)), so a million live events means about 11,000 a day. A site with 500 events a day has 45,000, and these requests take a twentieth of the times above.
- The Studio asks for one dimension at a time, when a filter opens (68 ms on Postgres, 0.5 s on SQLite).

### The collation

The same data in a database created with `LC_COLLATE 'C'` ([Storage: collation](../self-hosting/storage.md#collation)):

| Statement | `en_US.utf8` | `C` |
|---|---|---|
| Count the events of the last 30 days (index-only scan, 55,000 rows) | 54 ms | 7 ms |
| Sort 1,000,000 rows by a text column | 484 ms | 191 ms |
| The sixty requests above, typical | – | 5 to 30 % faster |

## Discussions

Project discussions at 5,000 discussions with 20 posts each (100,000 posts of about 500 characters). Measured on a MacBook (Apple silicon) through the HTTP API as a member, the median of five requests.

Filters, order and paging run in SQL, and only the page's posts are read. The sidebar's unread count is one query.

- **Unread count** (`GET …/discussions/unread-count`): 1 ms on SQLite, 3 ms on Postgres 17.
- **First page of 50**, with the counts of every filter: 45 ms on SQLite, 73 ms on Postgres.
- **Filter Mine:** 45 ms on SQLite, 232 ms on Postgres.
- **Filter Waiting for me:** 58 ms on SQLite, 215 ms on Postgres.
- **Search with no hit** (every post read): 55 ms on SQLite, 271 ms on Postgres.
- **Search with many hits** (it stops at 500 discussions): 41 ms on SQLite, 468 ms on Postgres.

A search reads the text of every post (there is no full-text index for discussions), so its time grows with the forum.

## Custom feeds

The scenario `feed.custom` asks for a [custom feed](../guides/feeds.md#custom-feeds) of every post: 9 fields with a reference, a list of references, a list, the image and the excerpt, in XML, JSON and CSV in turn. Measured on an Apple M4 Pro (12 cores), with other work on the machine, at 10,000 documents (5,500 posts in the feed), SQLite.

```bash
npm run bench -- --sizes 10000 --only feed.
```

- **First build** of one format, after the route index is loaded: 62 ms (XML, 4.1 MB), 42 ms (JSON, 3.3 MB), 39 ms (CSV, 2.7 MB).
- **From memory:** 1,891 requests a second at 8 connections, p50 4.0 ms and p95 6.5 ms. The answer is kept encoded, so a request copies bytes and nothing else.
- **For comparison,** the RSS feeds of 20 items (`feed.site`, `feed.type`) serve 10,500 to 12,400 requests a second.

A custom feed has its own memory budget (128 MB), so large exports never push the other feeds out. A body larger than 48 MB is served but built again on the next request.

## Search

`bench/search.ts` measures the [search engine](../guides/search.md) in process at 50,000 generated posts (a title of 6 words, an excerpt of 25, three paragraphs of 60), with a vocabulary where a few words are in almost every post. Measured on an Apple M4 Pro (12 cores), quiet (load average below 3), as a signed-in reader of everything, with the query cache off (the bench measures the engine).

```bash
node --disable-warning=ExperimentalWarning bench/search.ts --docs 50000
SEPARE_DATABASE_URL=postgres://… node --disable-warning=ExperimentalWarning bench/search.ts --docs 50000
```

Background work (the catch-up after an import, a rebuild) runs in chunks. The bench reports the longest chunk and the longest the event loop waited meanwhile. Right after an import, the content validation runs its own pass over the imported documents, measured apart in [Validation after an import](#validation-after-an-import).

**SQLite (FTS5):**

- Import of 50,000 posts: 1.5 s for the commit, then the index catches up in 19.7 s (0.39 ms per document).
- Full rebuild in place (`database rebuild-search`): 25.8 s (0.52 ms per document).
- Chunks of background work: most under 60 ms. The longest in four runs were 40 to 260 ms: a large merge of the text index or a garbage collection.
- A single-document edit: 2.7 ms with the index, 0.56 ms without (the listener: 0.85 ms, with the vocabulary counts). SQLite merges the text index between requests, never inside a write.
- Queries, p50 / p95: a rare word 4.7 / 19 ms, two words 8.0 / 29 ms, a typo 9.3 / 33 ms, a word in almost every post 20 / 64 ms, a 4-letter prefix 18 / 100 ms, words inside words 17 / 85 ms.

**Postgres 17 (tsvector, pg_trgm), in Docker on the same machine:**

- Import: 10.4 s for the commit, then the index catches up in 106 s (2.1 ms per document). Longest chunk 210 ms.
- Full rebuild in place: 47 s (0.94 ms per document). Longest chunk 144 ms.
- A single-document edit: 9.9 ms with the index, 7.1 ms without. The index write rides with the commit's own statements, so the commit waits for no extra round trip.
- Queries, p50 / p95: a rare word 16 / 108 ms, two words 21 / 85 ms, a typo 156 / 263 ms, a word in almost every post 108 / 215 ms, a 4-letter prefix 88 / 266 ms, words inside words 187 / 416 ms.

What the numbers say:

- A search is as fast as its rarest word. A word that almost every document has is ranked in every document: the slow case. The query cache keeps what a search found until the dataset changes, so a repeated search skips the ranking, and totals with a token stop at 10,000 matches, so the count stops early.
- Writes stay fast, and a large write never waits for the index: a write of more than 500 documents (an import, a restore, a promotion) updates the rows' facts in its transaction and leaves the text to the catch-up.
- A catch-up is slower than a rebuild because every word of a new document is counted into the vocabulary.
- On Postgres the planner prices a prefix query on the GIN index too high and would pick a sequential scan, 20 to 30 times slower. The engine runs the statements of a search in one transaction with `enable_seqscan` off.

## Analytics

`bench/analytics.ts` measures [analytics](../self-hosting/analytics.md) in process, in `analytics.db` or in Postgres. The numbers up to [SQLite and Postgres](#sqlite-and-postgres) are SQLite. It creates 10 projects in a temp data directory and gives each the demo traffic history: a website, the Studio, agents, scripts and bots, over 30 days per minute and 335 older days per hour. That is 51 million requests. `--log-rows` fills the request log to a chosen size; with about 744,000 logged requests `analytics.db` is 1.7 GB.

Measured on the Apple M4 Pro with much other work on the machine, so the numbers are relative: compare them with each other, not with other machines.

```bash
node --disable-warning=ExperimentalWarning bench/analytics.ts --projects 10 --days 30 --history 335 --log-rows 600000
```

**The longest wait** is how long the event loop stood still meanwhile. The server answers no request during a wait.

Writing the rollups:

- **The collector's flush:** 13 ms per 1,000 requests. That covers 20,000 real requests through the in-process server, aggregated into every rollup and written in batches.
- **Filling the history:** 41 s for the 51 million synthetic requests.
- **Rolling the history up into day and month rows:** 15 s in 183 steps of two days, the longest step 302 ms.

Deleting, in small steps:

- **The retention job** with 301,000 logged requests to delete: 20 s, the longest wait 26 ms. Deleting the same rows in one transaction on the server's thread takes 5.6 s, and the server waits all of it.
- **The retention job with nothing to delete:** 5 ms.
- **The size limit** with 162,000 requests to delete: 7.5 s, the longest wait 20 ms.
- **Erasing one project:** 4.4 s, the longest wait 17 ms.

The reports, the median of five, for one project and for the instance (all 10 projects). The timeseries is in UTC (the default zone) and in a zone east of UTC (`tz=Europe/Bratislava`):

| Period | Overview: project | Overview: instance | Timeseries: instance | Timeseries in a zone: instance | Routes: instance | Filtered breakdown: instance |
|---|---|---|---|---|---|---|
| 1 h | 7 ms | 23 ms | 1 ms | 1 ms | 1 ms | 2 ms |
| 24 h | 46 ms | 539 ms | 56 ms | 55 ms | 3 ms | 100 ms |
| 7 d | 70 ms | 186 ms | 26 ms | 27 ms | 4 ms | 61 ms |
| 30 d | 79 ms | 285 ms | 109 ms | 108 ms | 8 ms | 222 ms |
| 90 d | 77 ms | 238 ms | 16 ms | 183 ms | 7 ms | 71 ms |
| 1 y | 78 ms | 280 ms | 52 ms | 539 ms | 9 ms | 159 ms |

- **The longest wait during any report is under 5 ms**, because reports are read in a worker thread. The same reports read on the server's thread make it wait for their whole time: 598 ms for the instance overview of 24 hours, 602 ms for the timeseries of a year in a zone.
- Queries over the instance take 41 ms for a year. One project's timeseries, routes and queries stay under 10 ms for every period in UTC.
- A page of one project's request log over 7 days takes 115 ms.

How the reports stay fast:

- **Day and month rows.** The hourly rollups, routes, queries, filterable rollups, agent tool calls and firewall decisions also keep rows per UTC day and month. A report over a range reads whole months and days from them, and only the hours at the edges per hour. A year of the instance's filterable rollups is about 55,000 rows instead of 1.9 million.
- **Charts by UTC day.** A chart whose points are whole UTC days (90 days and longer, in UTC or a zone at UTC+0 when the range starts) reads the day rows, and the hours at its edges.
- **One grouping for the top lists.** The overview's top sources, origins, clients, tags and document types come from one grouping of the filterable rollups by all five, summed per list.
- **Histogram sums in SQL.** The aggregate adds the latency histograms of the rows into an array as it reads them: totals over a year of the instance's hourly rows take 126 ms.
- **Instance reads per project.** The tables without a bucket index (the filterable rollups, routes, queries, agents, firewall) are read as one key range per project: two hours of the filterable rollups over the instance take 11 ms.

What stays slower, and why:

- **Charts by day in a zone east or west of UTC** read hourly rows (539 ms for a year of the instance). Their days start at midnight in the reader's zone, and such a day holds no whole UTC day, so no day row fits it. Zones with a half-hour offset could not use rows of any whole hour either. Charts in steps under a day (up to 30 days) read hourly rows in every zone.
- **The overview of 24 hours** reads per-minute rows (the rollups and the filterable rollups keep minutes for short ranges): most of its time goes to the breakdowns and the top lists.
- **A year's instance overview** spends about a third of its time in the one grouping for the top lists (about 55,000 rows), and a fifth in the latest errors of the request log (in a profile of three projects).

### SQLite and Postgres

The same data in both engines: 5 projects, 30 days per minute and 150 older days per hour, 12.7 million requests, 200,000 of them in the request log. Postgres 17 in Docker on the same machine, with its default settings. Other work ran on the machine, and the runs were one after the other, so read the numbers as an order of magnitude.

```bash
node --disable-warning=ExperimentalWarning bench/analytics.ts --projects 5 --days 30 --history 150 --log-rows 200000
SEPARE_ANALYTICS_DATABASE_URL=postgres://… node --disable-warning=ExperimentalWarning bench/analytics.ts --projects 5 --days 30 --history 150 --log-rows 200000
```

Postgres writes to a schema of its own, `separe_analytics_bench`, and drops it at the end.

| | SQLite | Postgres |
|---|---|---|
| Size of all analytics | 610 MB | 1,135 MB |
| A row of the request log | 978 bytes | 1,445 bytes |
| Flush, per 1,000 requests | 24 ms | 55 ms |
| Retention, 100,000 log rows | 9.2 s | 0.37 s |
| Size limit, about 90,000 log rows | 3.6 s | 0.22 s |
| Erase one project | 0.88 s | 0.55 s |
| Overview, 24 h, instance | 277 ms | 179 ms |
| Overview, 30 d, instance | 144 ms | 119 ms |
| Queries, 7 d, instance | 10 ms | 55 ms |
| Timeseries in a zone, 1 y, instance | 156 ms | 20 ms |
| Request log, 7 d, one project | 50 ms | 38 ms |

- **Deleting is the large difference.** Postgres drops a day of the request log at once. SQLite deletes its rows in small steps.
- **Writing is slower on Postgres**, and needs about twice the disk space. The longest wait of the event loop in a report was 12 ms on SQLite and 11 ms on Postgres.
- **Reports** are about as fast on both. Large ones gain from Postgres, small ones from SQLite, which has no round trip.

## Validation after an import

`bench/validation.ts` imports generated posts in one quiet dataset import, as the import, restore and promotion routes do, and measures the validation pass that follows. Every tenth post has no title, so it is invalid; each post has a slug (unique) and a reference to one of 50 authors. The search index is off. Measured on an Apple M4 Pro (12 cores), with other work on the machine, and Postgres 17 in Docker on the same machine.

```bash
node --disable-warning=ExperimentalWarning bench/validation.ts --docs 50000
SEPARE_DATABASE_URL=postgres://… node --disable-warning=ExperimentalWarning bench/validation.ts --docs 50000
```

The pass, until the issues report is complete, and the longest the event loop waited meanwhile (the server answers no request during a wait):

- **SQLite, 3,000 posts:** 35 ms, longest wait 12 ms.
- **SQLite, 50,000 posts:** 336 ms, longest wait 38 ms.
- **Postgres, 3,000 posts:** 97 ms, longest wait 27 ms.
- **Postgres, 50,000 posts:** 1.6 s, longest wait 56 ms.

The import's own commit is one transaction and is not part of the pass: 42 ms and 0.6 s on SQLite, 0.26 s and 4.3 to 5.3 s on Postgres.

How the pass stays responsive:

- It validates in chunks of about 30 ms and stores each chunk's results in one batch: one round trip on Postgres, not one per document.
- Between two chunks the server answers requests. A project of up to 500 documents is validated in one step, before the import answers.
- The longest wait is the first chunk (the indexes of the dataset for references and unique values) and, on Postgres, the route index sync that follows every import.
