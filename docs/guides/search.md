---
updated: 2026-12-20
---

# Search

Separe has full-text search built in. It ranks documents by how well their text matches, tolerates typos, finds words as you type them, and highlights where the words matched.

In the Studio: [Find something](../manual/find-something.md).

- The Studio's ⌘K palette and the desk use it.
- Your website calls it over HTTP or with the SDK.
- Agents use the MCP tool `search_documents`.

There is nothing to install. On SQLite the index is FTS5. On Postgres it is the database's full-text search, with `pg_trgm` for typos and words inside words.

**On this page**

- [What search finds](#what-search-finds)
- [Weights in the schema](#weights-in-the-schema)
- [Languages](#languages)
- [Search from a website](#search-from-a-website)
- [Filters and facets](#filters-and-facets)
- [Date ranges](#date-ranges)
- [Highlights](#highlights)
- [Passages](#passages)
- [Drafts and published documents](#drafts-and-published-documents)
- [Who sees what](#who-sees-what)
- [Every project at once](#every-project-at-once)
- [In the Studio](#in-the-studio)
- [Agents](#agents)
- [The index](#the-index)
- [Postgres](#postgres)
- [Performance](#performance)
- [Errors](#errors)

## What search finds

Every word of the search must match. A word matches in three steps, and each step runs only when the one before finds nothing:

1. **Words.**
   - The last word is a prefix, as you type it: `harb` finds "harbor". A one-letter word matches only itself.
   - The other words match whole words and their stems: `to sail` finds "To sailors", not "Today we sail". Stems: see [Languages](#languages).
   - Accents are folded on both sides: `cucoriedka` finds "čučoriedka", `lodz` finds "Łódź".
2. **Typos.** A typed word that matches nothing you may read is corrected.
   - One typo in words of 4 to 7 letters, two from 8 letters. A swap of two letters counts as one typo.
   - The first letter must be right, except on Postgres with `pg_trgm` (similar words of any start).
   - The answer says `"matched": "typos"` and lists the corrections it used in the hits.
   - `typos: false` turns this step off.
3. **Words inside words.** `script` finds "JavaScript". This step looks at titles, strings and short text fields (weight 2 and more), not at rich text. The answer says `"matched": "substring"`.

A search uses the first 10 words of `q`.

Results are ranked by relevance. A match in the title counts more than one in the body ([weights](#weights-in-the-schema)), and rarer words count more than common ones. Ties go to the document edited last.

Document ids are not searched. In the Studio, a document id typed into ⌘K opens that document.

Form submissions (types with a `form` block) are not in the index, because they are personal data. **Submissions** searches them, and the Studio's lists and ⌘K find them by title, slug and id.

## Weights in the schema

Every text field is searched. Its weight says how much a match in it counts:

- **10**: the title field (the type's preview title, else `title`, `name`, `label`, `heading`, `headline` or `siteName`).
- **5**: other top-level `string` fields.
- **2**: top-level `text` fields.
- **1**: rich text (Portable Text, as plain text), lists of strings and fields inside objects and arrays.

Change it per field with `options.search`:

```ts
defineField({ name: 'excerpt', type: 'text', options: { search: { weight: 6 } } })
defineField({ name: 'internalNotes', type: 'text', options: { search: false } })
defineField({ name: 'sku', type: 'string', options: { list: SKUS, search: true } })
```

- **`{ weight }`**: a whole number from 1 to 10. Fields inside an object or array inherit it, unless they set their own.
- **`false`**: the field and everything inside it is not searched.
- **`true`**: searched with the default weight. Slugs, URLs, emails, code, select values (a `string` with `options.list`) and other values that are not prose are only searched this way.

The ranking uses four levels: weights 8–10, 4–7, 2–3 and 1. References are not followed: the referenced document is a search result of its own.

A geopoint field's `options.search` is its address search box. Geopoints are never part of the full-text index.

The demo weights a post's excerpt 6 and its tags 4, a page's sections 2, and leaves the SEO fields out.

## Languages

A document is searched in its language:

- **Document-level translations** (`i18n: "document"`): each translation in its `_lang`.
- **Localized fields**: every language that has a value, with the language's values and the fields that are not localized.
- **Other documents**: the project's default language.

Pass `language` to search one language. Without it, a document appears once, in the language that matched best, and the hit says which (`lang`).

Accents are folded in every language, on both engines: Latin, Greek and Cyrillic accents, Hebrew points and Arabic vowel marks. The vowel signs of Indic scripts are letters and stay. Stemming depends on the engine:

- **SQLite** stems English (the Porter stemmer). The stem of a query word also matches as a whole word in the other languages.
- **Postgres** stems each language with its text search configuration. Other languages, Slovak and Czech among them, use the `simple` configuration: no stems, no stop words. The stemmed languages:

  ```text
  Arabic, Armenian, Basque, Catalan, Danish, Dutch, English, Finnish, French, German,
  Greek, Hindi, Hungarian, Indonesian, Irish, Italian, Lithuanian, Nepali, Norwegian,
  Portuguese, Romanian, Russian, Serbian, Spanish, Swedish, Tamil, Turkish, Yiddish
  ```

## Search from a website

The endpoint is part of the project API:

```bash
curl 'https://cms.example.com/p/<project>/v1/search/production?q=harbor+lights&language=en&pageSize=10'
```

`POST` takes the same options as a JSON body, with arrays for lists.

Without a token it answers what an anonymous query would: the published, public documents of a public dataset. Such searches are limited per address ([Who sees what](#who-sees-what)).

Search from your website's server with a read token and `visibility: "public"`:

- The token stays on the server.
- `visibility: "public"` keeps the search to public documents, whatever the token may read. That holds for the hits, and for what a `filter` or `projection` reads.
- The CMS sees one caller, your server. With the token, it does not limit searches per visitor. Without one, every visitor shares your server's anonymous limit.
- Limit searches per visitor in your route either way. The Next.js example's `lib/search-limit.ts` allows 30 a minute per address (an IPv6 /64 counts as one). Its page shows a short note when a search is refused (`429`, or a page beyond the reach).

With the SDK:

```ts
import { createClient } from 'separe'

const client = createClient({
  projectId: '<project>',
  dataset: 'production',
  apiHost: 'https://cms.example.com',
})
const result = await client.search('harbor lights', {
  token: process.env.SEPARE_READ_TOKEN, // on the server only
  visibility: 'public',
  languages: ['en'],
  site: 'main',
  types: ['post', 'page'],
  projection: '{"url": separe::url(_id, $lang, $site), excerpt}',
  params: { lang: 'en', site: 'main' },
  facets: ['type'],
  pageSize: 10,
})
```

The answer:

```json
{
  "query": "harbor lights",
  "perspective": "published",
  "matched": "words",
  "hits": [
    {
      "id": "harbor-lights",
      "type": "post",
      "lang": "en",
      "title": "Harbor lights",
      "score": 4.12,
      "updatedAt": "2026-11-20T09:12:00Z",
      "highlights": [
        { "path": "title", "snippet": "<mark>Harbor</mark> <mark>lights</mark>" }
      ],
      "document": { "url": "/blog/harbor-lights", "excerpt": "A walk at night" }
    }
  ],
  "page": 1,
  "pageSize": 10,
  "total": 1,
  "pages": 1,
  "sort": "relevance",
  "order": "desc",
  "facets": { "type": [{ "value": "post", "count": 1, "title": "Post" }] },
  "ms": 3.1
}
```

- **`projection`** is a GROQ-lite projection of each hit's document, read with the caller's access. `->` and `separe::url` work as in a query. Without it, hits carry no `document`.
- **Paging** follows the [paging contract](../reference/http-api.md#paged-lists): `page`, `pageSize` (default 20, at most 100), `sort` (`relevance`, `updatedAt` or `title`) and `order`. Pages reach the first 10,000 matches. A page beyond them is a `400` with a hint to narrow the search.
- **`"capped": true`** says that `total` is a lower bound: show it as "1000+".
  - Anonymous totals stop at 1,000.
  - Totals with a token or a session stop at 10,000, as far as pages reach.
  - A `filter` looks at the best 1,000 matches.

`separe/search` has the helpers for a search page:

- `readSearchParams` reads `?q=&page=&type=&language=` from the URL;
- `searchHref` builds the links of facets and pages;
- `highlightParts` splits a snippet into text parts, so you render the marks without HTML.

The Next.js example has a search page at `/search` (`examples/next-site/app/[site]/[lang]/search/page.tsx`).

## Filters and facets

- **`types`**: only these document types.
- **`language`** (or `languages`): only documents in these languages.
- **`site`**: the documents of one site. Site-scoped documents count when their `_sites` has it; documents of types that are not site scoped belong to every site.
- **`terms`**: only documents that reference every one of these taxonomy term ids.
- **`filter`**: any GROQ-lite condition each match must pass, with `params`, for example `publishedAt > $since`.
  - It looks at the best 1,000 matches. When there were more, the answer has `"capped": true`.
  - The filter and the `projection` share one query budget for the whole search.
  - Each is at most 4,000 characters. Pass long lists as `params`.
- **`visibility`**: `public` keeps the search to public, published documents, whatever the caller may read. That holds for the hits, the `filter`, the `projection` (references and `*[…]` reach nothing private) and the term titles of the facets. It reads the published perspective: `drafts` with it is a `400`.

`facets` asks for counts per value: `type`, `language`, `site` and `terms`.

- A facet counts as if its own filter were not set. A type filter still shows the other types and their counts.
- Facet values carry a `title`: the type's title, the language name, the site name or the term's title.
- Without a token, a request takes at most two facets. Their counts stop at 1,000, and a bucket that stopped says `"capped": true`.

## Date ranges

Two kinds of range narrow any search, alone or together:

- **`updatedFrom`**, **`updatedTo`**: when the document last changed (`_updatedAt`). The index filters it, so there is no cap on the matches.
- **`dateField`** with **`dateFrom`**, **`dateTo`**: a date or datetime field of the documents, such as `publishedAt`, `_createdAt` or `event.start`. Documents without the field are left out. It works like a `filter` next to yours, so it looks at the best 1,000 matches.

Each bound is a date (`2026-01-31`) or a datetime with a zone (`2026-01-31T09:00:00Z`). Both ends are inclusive: a date as the end counts its whole UTC day. Leave one end out for an open range.

```bash
curl "$SEPARE/p/$PROJECT/v1/search/production?q=harbor\
&dateField=publishedAt&dateFrom=2026-01-01&dateTo=2026-03-31"
```

A bound that is not a date, an end before the start, `dateFrom` without `dateField` and `dateField` without a bound are `400 bad_request` with a hint.

## Highlights

Each hit has up to three `highlights`: the field (`path`, the top-level field name) and a `snippet` of about 160 characters around the first match. The snippet is HTML escaped, with the matched words in `<mark>…</mark>`. Insert it as HTML, or split it with `highlightParts` from `separe/search`.

## Passages

`passages: true` adds each hit's `passage`: the piece of its text that matched best, about 1,200 characters, with its key, field, heading trail and the document's revision. Cite a hit by its id, `passage.rev` and `passage.key` ([Passages and file text](passages.md#cite-a-passage)).

```bash
curl "$SEPARE/p/$PROJECT/v1/search/production?q=alt+text&passages=true"
```

## Drafts and published documents

`perspective` is `published` (the default) or `drafts`. Drafts shows the draft of a document where there is one, else the published version, as in queries. It needs a token or a session with `content:read`. Release perspectives are not searched.

Search sees a write as soon as it is committed: the index is updated inside the same transaction. A write of more than 500 documents (an import, a restore) updates the documents' visibility and type at once, and their text in the background right after. Meanwhile the answer has `indexing`.

## Who sees what

Search answers with the caller's access, the same rules as queries:

- Anonymous callers and tokens without `content:read` in the dataset get published, public documents of public datasets. They get `401` for drafts and private datasets.
- A type scope (a role or token with `types.read`) only finds the types it reads, and private content only of the types it names.
- Write-only tokens get `403 write_only_token`.

The rules hold for everything in the answer:

- Hits, `total` and facet counts count only documents the caller may read.
- Typo corrections tell nobody what exists. Whether a word needs correcting is a match with the caller's own filters. A caller who does not read everything gets corrections only from words of published, public documents.
- While the index is being updated, such a caller gets totals and facets of the matches its access confirms, no corrections, and `"indexing": true` without numbers (they would count documents it may not read).

Without a token, a search is limited:

- 120 searches per minute per address and project (an IPv6 /64 is one address): `429 rate_limited`, with `Retry-After`.
- `total` and facet counts stop at 1,000 matches (`capped`).
- At most two facets per request.

Every caller's `q` has at most 200 characters.

What is indexed:

- Private types and private documents are indexed, so the people who may read them find them.
- [Private fields](access-control/private-content.md#private-fields) are not indexed. A search finds a document by its public fields only, so its hits never tell anyone what a private field holds.
- [Templates](notion-style-pages/templates.md#templates) are not indexed. Nobody finds them by search.
- A deleted document's words leave the index. After a delete for good (from the Trash, an erasure), SQLite's text index is merged in the background, so no deleted word stays in its pages.

## Every project at once

`GET /v1/search` (or `POST` with a JSON body) searches every project and dataset the caller may read, with its own access in each:

- a Studio session or a personal agent token: the projects of its person, within the token's organizations and projects;
- an organization token: the projects of its organization;
- a project token: its project;
- an instance read token: the projects in its reach.

Anonymous callers get `401`.

```bash
curl "$SEPARE/v1/search?q=harbor&types=post&updatedFrom=2026-01-01" \
  -H "Authorization: Bearer $TOKEN"
```

The options are those of one dataset's search (`q`, `types`, `language`, `perspective`, `visibility`, `filter`, `params`, `typos`, `sort`, `order` and the date ranges), plus:

- **`projects`**: only these project ids. A project out of reach is `404`, the same answer as for one that does not exist.
- **`datasets`**: only datasets with these names.
- **`pageSize`**: hits per project and dataset (default 5, at most 50).
- **`archived`**: `true` searches archived projects too.

`site`, `terms`, `facets`, `projection` and `page` belong to one dataset's search and are `400` here.

The answer groups the hits per project and dataset, because scores of different indexes do not compare:

```json
{
  "query": "harbor",
  "groups": [
    {
      "project": { "id": "8f2k1q0a", "name": "Harbor Times" },
      "dataset": "production",
      "total": 12,
      "matched": "words",
      "hits": [{ "id": "…", "type": "post", "title": "…", "score": 7.2, "highlights": [] }]
    }
  ],
  "total": 12,
  "searched": 4,
  "skipped": [{ "project": "p0lk2m3n", "dataset": "staging", "reason": "unauthorized" }]
}
```

- **`groups`**: best first, by their best hit (by their newest hit with `sort=updatedAt`). Groups without matches are left out.
- **`searched`**: the datasets searched. **`skipped`** names the ones left out and why: no access in the project, a language the project does not have, a dataset the caller may not read.
- **`truncated`**: at most 50 datasets are searched. With more in reach, the answer says so. Narrow the search with `projects` or `datasets`.

A credential runs at most 60 such searches a minute (`429 rate_limited` with `Retry-After`). Agents use `search_everywhere`.

## In the Studio

- **⌘K** searches the documents of the types you may read, with typos and the matched words under each title. Form submissions show under **Submissions** for people who may read them (found by title, slug and id). Type a document id to open it.
- **The desk's search box** ranks the type's documents by relevance, and shows where the words matched under each title, in the list beside a document and in the wide table. The list's other filters (site, language, visibility, date, a structure pane's filter) still apply.
- **A view with a sort of its own** keeps that sort over the best 5,000 matches (a view without one ranks the best 1,000). With more matches, the list says so.
- While the index is being updated, the desk and ⌘K say that some matches may be missing.

## Agents

- **`search_documents`** takes the endpoint's options, with `lang` for its `language`: `q`, `types`, `lang`, `site`, `terms`, `visibility`, `filter`, `projection`, `facets`, the date ranges and paging. Use it to find documents by their text, and `query` for structured filters.
- **`search_everywhere`** searches every project and dataset the credential may read, as [`GET /v1/search`](#every-project-at-once) does.
- **Both** read the drafts perspective by default, and the published one with `visibility: "public"`.
- **`refresh_search_index`** (admins) starts a rebuild and answers with the state of each index.
- **The state of the indexes** is `GET /v1/projects/:pid/search/status`, over MCP with `call_api`.

See [MCP tools](../reference/mcp-tools/core-tools.md#content-tools).

## The index

The index lives in the database (`search_*` tables). Every write updates it, including imports, restores, promotions and the Trash. A failure of the index never fails a content write: the write commits, the error is logged, and the next search repairs the index. A copied dataset is indexed at its first search.

A schema change rebuilds the project's indexes only when it changes what is searched:

- the fields that hold text, their weights and `options.search`, localization;
- the title field, taxonomy fields and sites;
- a type's visibility rules;
- the languages.

A new boolean or number field does not.

The rebuild replaces rows in place, in the background. A dataset of up to 200 documents is rebuilt at once, during the search that finds the change.

- Every search meanwhile finds every document, and says that the index is being updated: `"indexing": { "done": 4000, "total": 50000 }` for callers who read everything, `"indexing": true` for others.
- Visibility changes take effect before the rebuild starts.
- A rebuild that fails is tried again after 30 seconds, then after longer waits, up to 10 minutes.

Rebuild an index by hand:

```bash
npx separe-server database rebuild-search --project <id> --dataset production
```

Without flags it rebuilds every dataset of every project. A server that runs meanwhile notices the rebuild and compares its documents with the index once.

Admins can also start a rebuild over HTTP or with the MCP tool `refresh_search_index`. Both answer `202` at once:

```http
POST /v1/projects/<id>/search/reindex
```

Show the state of each index, with the schema migrations and the maintenance of the database:

```bash
npx separe-server database status
```

`separe-server instance move` and server backups of Postgres do not copy the index. The target rebuilds it from the documents.

## Postgres

Typo tolerance and words inside words use the `pg_trgm` extension. It ships with Postgres.

- The server creates it on start when its role may (`CREATE EXTENSION pg_trgm SCHEMA public`). It builds the trigram indexes with `CREATE INDEX CONCURRENTLY`, so writers are not blocked.
- When it cannot, search still works. Typos are corrected from words with the same first letters, and words inside words are not found. `separe-server doctor` warns (check `search`).

To add the extension, run this as a superuser in Separe's database, then restart the server:

```sql
CREATE EXTENSION pg_trgm SCHEMA public;
```

Accents are folded by Separe itself, so `unaccent` is not needed. Postgres removes deleted rows with autovacuum.

## Performance

The bench measures 50,000 documents:

```bash
# SQLite
node --disable-warning=ExperimentalWarning bench/search.ts --docs 50000

# Postgres
SEPARE_DATABASE_URL=postgres://… \
  node --disable-warning=ExperimentalWarning bench/search.ts --docs 50000
```

The numbers of the last run are in [Benchmarks](../reference/benchmarks.md#search).

- A search of a word that most documents contain is the slowest case: every match is ranked.
- What a search found is kept in the query cache until the dataset changes, so a repeated search costs only its highlights ([Search matches](../self-hosting/performance-and-caching.md#search-matches)).
- Totals with a token or a session stop at 10,000 matches (`capped`), so a common word is not counted in full.
- Background work (a catch-up after an import, a rebuild) runs in chunks of about 30 ms, and requests are served between them.

## Errors

- **`400 bad_request`**: one of these, and the hint says what is allowed:
  - `q` is missing or longer than 200 characters;
  - a filter or projection is longer than 4,000 characters, or has the wrong shape;
  - a page beyond the first 10,000 matches;
  - more than two facets without a token;
  - an unknown language, site, facet or visibility;
  - a perspective other than `published` and `drafts`.
- **`400 query_parse_error`**, **`422 query_too_expensive`**: the `filter` or `projection` is not valid GROQ-lite, or too expensive.
- **`401`**: drafts or a private dataset without a token.
- **`403 write_only_token`**: the token can only create documents.
- **`429 rate_limited`**: too many anonymous searches from one address, or too many searches of every project by one credential.
