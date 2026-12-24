# GROQ-lite queries

Separe queries content with GROQ-lite: Sanity's GROQ with filters, projections, `->` joins, `^` scopes, slices, `order()`, `score()`, `select()`, `coalesce()` and the usual functions, plus Separe functions for languages, URLs, images, taxonomies and page builders. Queries you know from Sanity mostly run unchanged.

**Jump to:** [Rules](#rules) · [Running a query](#running-a-query) · [Parameters](#parameters) · [Perspectives](#perspectives) · [Patterns](#patterns) · [Separe functions](#separe-functions) · [Differences from GROQ](#differences-from-groq) · [Performance and limits](#performance-and-limits) · [Errors](#errors)

Docs: [Querying cookbook](../../../docs/guides/querying.md) (recipes against the demo content), [GROQ-lite reference](../../../docs/reference/groq-lite.md) (grammar, every function).

GROQ is the first choice, for you and for a website. A project can also have a read-only [GraphQL](../../../docs/guides/graphql.md) address (the module `graphql`, off by default): use it when the website already works with GraphQL, or the person asks for it. Get its schema with `npx separe graphql schema --out schema.graphql`; `404 module_disabled` means an instance admin has not turned it on. "Or" in a filter, conditions on referenced documents, reshaped results, live updates and visual editing need GROQ.

## Rules

1. **Filter by `_type` first.** `*[_type == "post" && …]` scans one type, gives the query a result type in [typegen](typegen.md) and a precise cache tag. A filter without `_type` scans everything and tags the result `separe:<projectId>:untyped`.
2. **Project only what the page needs**, and include `_id` (per-document cache tags, visual editing) and `_key` for array items.
3. **Pass values as parameters.** Never interpolate user input or slugs into the query string.
4. **One query per page** (or per component that needs its own data), defined once with `defineQuery()` in a queries module.
5. **Slice lists** (`[0...12]`) and paginate; never fetch a whole type to count or filter it in JavaScript.

## Running a query

```bash
npx separe documents query '*[_type == "post"] | order(publishedAt desc)[0...5]{_id, title}'                 # what visitors see
npx separe documents query '*[_type == "post" && !defined(publishedAt)]{_id}' --perspective drafts            # needs a content:read token
npx separe documents get <id>
```

Draft the query in the terminal (or the Studio's **Query** page) before you write code. In code: `client.fetch(QUERY, params)` from `separe`, or the framework helper (`separeFetch` in Next.js).

Tag each query with what it is for, Sanity's way: `createClient({ …, requestTagPrefix: 'website' })` and `client.fetch(QUERY, params, { tag: 'blog.list' })` send `?tag=website.blog.list`, which Analytics filters on. One tag per page or feature, never an id or a slug; letters, digits, `.`, `_` and `-` only ([SDK reference: Request tags](../../../docs/reference/sdk/client.md#request-tags)).

## Parameters

Incorrect: string building, broken by quotes and open to injection.

```ts
client.fetch(`*[_type == "post" && slug.current == "${slug}"][0]`)
```

Correct:

```ts
const POST_QUERY = defineQuery(`*[_type == "post" && slug.current == $slug][0]{ _id, title, body }`)
client.fetch(POST_QUERY, { slug })
```

- A missing parameter is an error (`Missing parameter $slug`). Pass `null` explicitly when a parameter is optional and test it with `defined($x)`.
- `$identity` is reserved: the caller's user or token id (`null` for anonymous readers); passing `identity` yourself is rejected with `400 param_reserved`.
- Over HTTP GET each parameter is `$name=<JSON>` in the query string; over POST `{ "query", "params" }`.

## Perspectives

| Perspective | Sees | Needs |
|---|---|---|
| `published` (default) | Published documents only | Nothing on a public dataset |
| `drafts` | The draft where one exists, else the published version (base `_id`, plus `_originalId: "drafts.<id>"`) | `content:read` |
| `raw` | Drafts and published with their real ids | `content:read` |
| `release:<id>` or `<releaseId>,drafts` | A release laid over published (or drafts) | `content:read` |

Pages use `published`; draft mode passes the Studio's perspective with a server-side read token ([visual-editing](visual-editing.md)).

## Patterns

```groq
// Listing with a join and a computed slug
*[_type == "post" && defined(slug.current)] | order(publishedAt desc)[0...12]{
  _id, title, "slug": slug.current, publishedAt,
  "author": author->{ name, "image": image },
  "categories": categories[]->{ _id, title }
}

// Detail page by slug
*[_type == "post" && slug.current == $slug][0]{ _id, title, body, mainImage, "author": author->name }

// Back-references: posts by this author
*[_type == "author" && _id == $id][0]{ name, "posts": *[_type == "post" && references(^._id)] | order(publishedAt desc)[0...10]{ _id, title } }

// Rollups and formulas are not stored: project the field's `groq` from the resolved schema (GET …/schema/types/<type>)
*[_type == "project"]{ title, "openTasks": (count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")])) }

// A singleton
*[_id == "siteSettings"][0]{ siteName, navigation[]{ _key, label, "href": separe::href(link, $lang) } }

// Page builder sections, typed per member
*[_type == "page" && slug.current == $slug][0]{
  title,
  "sections": separe::visible(sections)[]{ _key, _type, _type == "hero" => { heading, image }, _type == "features" => { items[]{ _key, title } } }
}

// Search, ranked
*[_type == "post"] | score(title match $q, boost(pt::text(body) match $q, 0.5)) | order(_score desc)[_score > 0][0...20]{ _id, title, _score }

// Count without fetching
{ "total": count(*[_type == "post"]), "page": *[_type == "post"] | order(publishedAt desc)[0...20]{ _id, title } }
```

More, with the demo data: [Querying cookbook](../../../docs/guides/querying.md).

## Separe functions

| Function | Use |
|---|---|
| `separe::locale(field, $lang)` | A localized field in one language, following fallbacks ([localization](localization.md)) |
| `separe::translation(id, $lang)`, `separe::translations(id)` | Document-level translations: one language, or the whole group |
| `separe::url(ref, $lang, $site?)` | The current URL path of a routed document; never build URLs by hand |
| `separe::href(link, $lang, $site?)` | The URL of a `link` field (internal, file, email, phone, anchor, external) |
| `separe::imageUrl(image, { "w": 800, "h": 450, "fit": "crop" })` | An image URL with crop and hotspot applied ([images](images.md)) |
| `separe::visible(sections)` | Page builder items that are not hidden and inside their schedule window |
| `separe::descendants(term)`, `separe::ancestors(term)`, `separe::path(term, $lang)` | Taxonomy trees ([Taxonomies](../../../docs/guides/taxonomies.md#query-terms-with-groq)) |
| `pt::text(body)` | Plain text of Portable Text (excerpts, search) |
| `geo::distance(location, geo::latLng($lat, $lng))` | Metres between points ([Geo functions](../../../docs/reference/groq-lite.md#geo-functions)) |

## Differences from GROQ

| GROQ | GROQ-lite |
|---|---|
| `text::query()`, `text::semanticSimilarity()` | Not supported: use `match` inside `score()` |
| `score()` relevance | Counts matching word occurrences; ranks are similar, absolute `_score` values differ |
| `path("drafts.**")` on ids | `string::startsWith(_id, "drafts.")` with the `raw` perspective |
| `x in 1..5` | `x >= 1 && x <= 5` |
| `dateTime(a) - dateTime(b)` | Compare ISO strings or `dateTime()` values |
| `identity()` for anonymous callers | `null` (Sanity: `"<anonymous>"`) |
| `sanity::*`, `diff::*` | Not available |

Full list: [Differences from GROQ](../../../docs/reference/groq-lite.md#differences-from-groq).

## Performance and limits

- `_type == "x"` scans one type; `_id == "x"` is a lookup; equality on a plain path (`slug.current == $slug`) uses a value index from its second use.
- `references($id)` and `field match $q` joined with `&&` at the top level use indexes; `pt::text(body) match $q` and `match` inside `||` scan.
- `order(...)[0...n]` keeps only the first `n` while sorting: small pages of large lists are cheap.
- A sub-query in a projection over many documents (`*[_type == "post"]{ "related": *[references(^._id)] }`) is the usual cause of `422 query_too_expensive`: filter both sides by `_type` and slice them.
- Limits: 10 KB per query, 64 KB per parameter (`400 param_too_large`), 64 levels of nesting (`422 query_too_deep`).
- Results are cached per caller until the dataset changes; the response's `cacheTags` drive your own caches ([live-and-revalidation](live-and-revalidation.md)).

## Errors

A query that does not parse answers `400 query_parse_error` with `details.pos` (the character offset) and a `hint`. An empty result usually means: the document is only a draft (try `--perspective drafts`), the `_type` or field name is misspelt (check `separe.config.ts`), or a localized field was compared without `separe::locale()`.
