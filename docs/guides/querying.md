---
updated: 2026-12-24
---

# Querying cookbook

Ready-made GROQ-lite queries for websites: listings, detail pages, navigation, page builders, search, SEO, sitemaps and translations. Use this page when you write the queries for your front end.

The queries use the types and documents of the demo project that `npm run demo` creates. Paste one into the Studio's query playground to run it. Results are trimmed with `…`. The language is specified in the [GROQ-lite reference](../reference/groq-lite.md).

**On this page**

- [Running queries](#running-queries)
- [The query playground](#the-query-playground)
- [Build a query without writing GROQ](#build-a-query-without-writing-groq)
- [The demo content](#the-demo-content)
- [Listings](#listings)
- [Detail pages](#detail-pages)
- [References and joins](#references-and-joins)
- [Navigation and settings](#navigation-and-settings)
- [Page builder](#page-builder)
- [Images](#images)
- [Search](#search)
- [SEO, sitemaps and feeds](#seo-sitemaps-and-feeds)
- [Translations](#translations)
- [Sites](#sites)
- [Drafts and previews](#drafts-and-previews)
- [Content audits](#content-audits)
- [Performance tips](#performance-tips)

## Running queries

Anonymous readers can query the published content of a public dataset. The demo's `production` dataset is public:

```bash
curl -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post" && _lang == $lang]{ title }' \
  --data-urlencode '$lang="en"'
```

With the [SDK](../reference/sdk.md), where `client` comes from `createClient`:

```ts
const posts = await client.fetch('*[_type == "post" && _lang == $lang]{ title }', { lang: 'en' })
```

With [GraphQL](graphql.md), an optional module, the same content answers GraphQL queries. GROQ can ask for more.

Always pass user input as **parameters** (`$slug`, `$lang`), never by string concatenation.

- In GET requests, parameter values are JSON, so strings need quotes: `$lang="en"`.
- POST takes a JSON body:

  ```json
  { "query": "…", "params": { "lang": "en" }, "perspective": "drafts" }
  ```

**Start from the Studio.** Every document, list, database view and taxonomy has **How to get** in the Studio. It shows the query for that content, the URL, the token it needs and code for the SDK, Next.js and MCP. See [How to get this content](studio/editor.md#how-to-get-this-content).

## The query playground

The Studio has a playground for trying queries. Open **Query** in the sidebar's **Developer** section. Everyone with `content:read` can use it.

1. Choose the **Dataset** and the **Perspective** at the top.
2. Write the query in the editor, which highlights GROQ-lite.
3. Fill **Parameters** with a JSON object, such as `{ "slug": "hello-world" }`. When the query uses a `$name` without a value, **Add $name** fills in a placeholder.
4. Run it with **Run** or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>.

What else the playground has:

- **Builder | GROQ** above the editor switches between the [visual builder](#build-a-query-without-writing-groq) and writing GROQ by hand. The page remembers your choice.
- **GraphQL**, next to them while the module is on, runs [GraphQL](graphql.md#the-query-screen).
- **Perspectives**: `published` (what websites see), `drafts` (drafts in place of their published versions), `raw` (every document as stored, `drafts.*` ids included) and every open [release](releases.md) (the site as it will look once the release publishes).
- **Functions** inserts a function call at the cursor.
- **The result** shows as a collapsible tree, a table (for lists of objects) or raw JSON. Above it are the number of results, the time the server spent, the round trip, the [query cache](../self-hosting/performance-and-caching.md) status (`HIT`, `MISS`, `BYPASS`) and the response size. Run the same query twice to see it answered from the cache.
- **Copy link** shares exactly this run. Query, parameters, perspective, dataset and the builder's form are kept in the URL, and a link opens with the query already run.

The playground calls the same query API as your website, with your session:

```http
POST /p/<project>/v1/data/query/<dataset>
```

So it sees what your role may read. Private datasets, the drafts and raw perspectives and private types need `content:read` on the dataset.

In [Analytics](../self-hosting/analytics.md#the-studio), **Run against …** on a query opens its sample here.

## Build a query without writing GROQ

The **Builder** tab of the playground is a form that writes the GROQ for you.

1. Pick a **Type**.
2. Add **Filters**, then set **Order and limit**.
3. Choose the **Fields** each result contains.
4. Run the query. Copy it into your website code, or switch to **GROQ** to keep editing it by hand.

The builder reads the project's schema, so it only offers fields that exist. It shows the query it writes in the editor below, and that query is what runs.

### The parts of the form

- **Type**: one document type, or **Any type**. Writes `*[_type == "post"]`.
- **Language**: the language of localized fields and image alt text. Shown in projects with more than one language. Writes `title.en` in filters and sorting, and `separe::locale(title, $lang)` in fields.
- **Filters**: rows of field, operator and value. A document must match every row. The fields include nested object fields (`seo.metaTitle`), slugs (`slug.current`) and the system fields `_id`, `_createdAt` and `_updatedAt`. With **Any type** there is also `_type`. In projects with more than one language there is also `_lang`, for [one-document-per-language types](localization.md). The operators are [below](#operators).
- **Order and limit**: sort fields with a direction, a limit and an offset. The default sort is `_updatedAt`, newest first. An empty limit returns every match. Writes `| order(publishedAt desc) [0...10]`.
- **Fields**: what each result contains. The default is the ID and the title, or the type for any type. Choose **All fields** (`...`) or any top-level field. A reference can be expanded to fields of the document it points to, such as `author->{_id, name}`. An image can give its URL and alt text:

  ```groq
  mainImage{"url": asset->url, "alt": separe::imageAlt(@, $lang)}
  ```

- **Use parameters**: on by default. Values go into **Parameters** as `$names`, and the query text stays the same for every value. The [query cache](../self-hosting/performance-and-caching.md) and your website code can then reuse it. With it on, the builder writes `title match $title` with `{ "title": "hello" }`. Off, values are written into the query: `title match "hello"`.

### Operators

The operators depend on the field type:

- **Text** (`string`, `text`, `url`, `email`, `slug`): is, is not, contains, is set, is not set. Written as `==`, `!=`, `match`, `defined()` and `!defined()`. `match` matches whole words. End a word with `*` to match a prefix.
- **Text with a list of options**: is, is not, is set, is not set. The value is picked from `options.list`.
- **`number`, `date`, `datetime`**: =, ≠, less than / before, at most / on or before, more than / after, at least / on or after, is set, is not set. Written as `==`, `!=`, `<`, `<=`, `>` and `>=`. Dates and times are entered in your local time and written in UTC.
- **`boolean`**: is true, is false, is set, is not set. Written as `featured == true`.
- **`reference`**: is and is not (pick the document), is set, is not set. Written as `author._ref == $author`.
- **Array of references or strings (tags)**: includes, does not include, is set, is not set. Written as `$categories in categories[]._ref`, `!($tags in coalesce(tags, []))` and `count(coalesce(tags, [])) > 0`: a document without the list does not include the value, and an empty list is not set.
- **Anything else** (images, objects, Portable Text): is set, is not set. Written as `defined(mainImage)`.

For example, posts whose title contains "hello", newest first, five at most, with the author's name:

```groq
*[_type == "post" && title match $title] | order(publishedAt desc) [0...5] {
  _id,
  title,
  author->{_id, name}
}
```

with the parameters:

```json
{ "title": "hello" }
```

### Editing by hand

The builder only writes GROQ. It does not read it back. When you change the query in the **GROQ** tab and return to **Builder**, it says *The query was edited by hand*:

- **Start over from the builder** replaces the query with the builder's.
- **Keep editing GROQ** goes back to the editor.

For anything the builder does not offer (`||` conditions, `score()`, sub-queries, `select()`), start from the builder and finish the query in GROQ.

Agents do not need the builder. They write GROQ directly with the MCP `query` tool or the query API.

## The demo content

The demo project has two sites (`main`, `blog`) and two languages: English (`en`, the default) and German (`de`).

- **`post`**: document-level translations. There is one document per language with `_lang`, linked by `_translationOf`. `title`, `excerpt` and `body` are plain fields. Posts are site scoped (`_sites`). The `author` field is a [byline](content-modeling/fields.md#authors-and-bylines): people with roles.
- **`author`, `category`**: shared across languages. `category.title` is a localized field (`{ "en": "Guides", "de": "Anleitungen" }`).
- **`page`**: a site-scoped page builder with `sections` (hero, features, rich text, call to action and more), variants and hidden or scheduled sections.
- **`siteSettings`**: a per-site singleton: `siteSettings--main` and `siteSettings--blog`.

## Listings

**1. Latest posts in one language**

```groq
*[_type == "post" && _lang == $lang] | order(publishedAt desc)[0...10]{
  _id, title, "slug": slug.current, publishedAt
}
```

One item of the result:

```json
{
  "_id": "hello-world",
  "title": "Hello world",
  "slug": "hello-world",
  "publishedAt": "2026-11-01T09:00:00.000Z"
}
```

**2. Pagination with a total count**

```groq
{
  "items": (*[_type == "post" && _lang == $lang] | order(publishedAt desc))[$start...$end]{ title, "slug": slug.current },
  "total": count(*[_type == "post" && _lang == $lang])
}
```

```text
params { "lang": "en", "start": 0, "end": 10 }
→ { "items": [{ "title": "…", "slug": "…" }, …], "total": … }
```

`$end` is exclusive with `...`.

> [!IMPORTANT]
> Inside a projection or a function call, wrap `| order(...)` in parentheses as shown. See [Ordering](../reference/groq-lite.md#ordering).

**3. Posts in a category, by id**

```groq
*[_type == "post" && _lang == $lang && references($categoryId)] | order(publishedAt desc){ title }
```

```text
params { "lang": "en", "categoryId": "news" }
→ [{ "title": "…" }, …]
```

**4. Posts in a category, by the category's slug**

```groq
*[_type == "post" && _lang == $lang && $slug in categories[]->slug.current]{ title }
```

```text
params { "lang": "en", "slug": "guides" }
→ [{ "title": "Connect an AI agent" }, { "title": "Readable type for long articles" }, …]
```

**5. Posts with a tag**

```groq
*[_type == "post" && "mcp" in tags]{ title, tags }
```

**6. Only posts whose publish date has passed**

```groq
*[_type == "post" && _lang == "en" && publishedAt <= now()] | order(publishedAt desc){ title, publishedAt }
```

Useful for scheduled articles. Combine it with a time-based `revalidate` on the site, because nothing changes in Separe at that moment.

## Detail pages

**7. A post by slug**

```groq
*[_type == "post" && slug.current == $slug][0]{ _id, _lang, title, publishedAt, body }
```

`[0]` returns one object, or `null` when nothing matches. In Next.js, call `notFound()` on `null`.

**8. All slugs, for `generateStaticParams`**

```groq
*[_type == "post" && defined(slug.current)]{ "slug": slug.current, "lang": _lang }
```

```json
[{ "slug": "hello-world", "lang": "en" }, { "slug": "hallo-welt", "lang": "de" }, …]
```

**9. Previous and next post**

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "previous": (*[_type == "post" && _lang == ^._lang && publishedAt < ^.publishedAt]
    | order(publishedAt desc))[0]{ title, "slug": slug.current },
  "next": (*[_type == "post" && _lang == ^._lang && publishedAt > ^.publishedAt]
    | order(publishedAt asc))[0]{ title, "slug": slug.current }
}
```

```text
params { "slug": "hello-world" }
→ { "title": "Hello world", "previous": …, "next": { "title": "…", "slug": "…" } }
```

`^` refers to the post of the outer query. `previous` or `next` is `null` when there is none.

## References and joins

**10. Dereference the authors**

The demo's `author` field is a byline, a list of people with roles:

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "authors": author[role == "author"].person->{ name, role, "avatar": avatar.asset->url }
}
```

For a plain `reference` field, write `author->{ name, role }`.

**11. Dereference an array of references, with a localized field**

```groq
*[_type == "post" && _lang == $lang]{
  title,
  "categories": categories[]->{ "title": separe::locale(title, $lang), "slug": slug.current, color }
}
```

```text
params { "lang": "en" }
→ [{ "title": "Readable type for long articles",
     "categories": [{ "title": "Guides", "slug": "guides", "color": "#16a34a" }] }, …]
```

`separe::locale(field, $lang)` picks one language from a localized field, with the project's fallbacks.

**12. Reverse lookup: count posts per author**

```groq
*[_type == "author"]{ name, "posts": count(*[_type == "post" && _lang == "en" && references(^._id)]) }
```

```text
→ [{ "name": "Ada Lovelace", "posts": … }, …]
```

**13. Related posts sharing a category**

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "related": *[_type == "post" && _lang == ^._lang && _id != ^._id
               && count(categories[@._ref in ^.^.categories[]._ref]) > 0][0...3]{ title, "slug": slug.current }
}
```

```text
params { "slug": "connect-an-ai-agent" }
→ { "title": "Connect an AI agent", "related": [{ "title": "…", "slug": "…" }, …] }
```

Inside `categories[...]`, `@` is the reference being tested, `^` the candidate post and `^.^` the current post.

## Navigation and settings

**14. A menu with resolved links**

The demo's header menu is a document of the [Menus plugin](menus.md). `separe::href` resolves each item's link for the language and site:

```groq
*[_type == "menu" && "header" in locations && $site in _sites][0]{
  title,
  "items": items[]{
    "label": separe::locale(label, $lang),
    "href": separe::href(link, $lang, $site),
    "children": children[]{ "label": separe::locale(label, $lang), "href": separe::href(link, $lang, $site) }
  }
}
```

With the params `{ "site": "main", "lang": "en" }`:

```json
{
  "title": "Main menu",
  "items": [
    { "label": "About", "href": "/about", "children": [
      { "label": "Team", "href": "/about/team" },
      { "label": "Careers", "href": "/about/careers" }
    ] },
    { "label": "Services", "href": "/services", "children": [
      { "label": "Book a consultation", "href": "/services/consultation" },
      { "label": "Metrology", "href": "/services/metrology" }
    ] }
  ]
}
```

The plugin's location route does more: it picks the menu that wins the location, uses the page title for an item without a label, and leaves out items whose page was deleted or unpublished ([Menus: On the website](menus.md#on-the-website)).

Site settings are a singleton per site. Read one with:

```groq
*[_id == "siteSettings--" + $site][0]{ "siteName": separe::locale(siteName, $lang), "tagline": separe::locale(tagline, $lang) }
```

For a plain singleton (`"singleton": true`), use:

```groq
*[_id == "siteSettings"][0]
```

## Page builder

**15. A page with its visible sections**

```groq
*[_type == "page" && slug.current == $slug && $site in _sites][0]{
  "title": separe::locale(title, $lang),
  "sections": separe::visible(sections)[]{
    _type, _key, variant,
    "heading": separe::locale(heading, $lang),
    image,
    "items": items[]{ _key, "title": separe::locale(title, $lang), icon }
  }
}
```

- `separe::visible()` drops hidden sections and sections outside their schedule window. The demo home page has one hidden section and one that shows only in December 2026. To see another day, pass a date: `separe::visible(sections, "2027-01-02T00:00:00Z")`.
- Every section keeps its `_type` and `variant`, so your renderer can switch on them.
- One projection covers all section types. Keys that do not apply are `null`.

To fetch fields per section type, use conditional projections. The object after `=>` is merged in only when the condition is true:

```groq
*[_type == "page" && slug.current == "home"][0]{
  "sections": separe::visible(sections)[]{
    _type, _key,
    _type == "hero" => { image },
    _type == "features" => { items }
  }
}
```

`select(cond => value, …)` does the same for a single value.

See the [Page builder guide](page-builder.md) for variants and scheduling.

## Images

**16. Image with placeholder, dimensions and colour**

```groq
*[_type == "post" && slug.current == $slug][0]{
  mainImage{
    ...,
    asset->{ url, "lqip": metadata.lqip, "width": metadata.dimensions.width,
             "height": metadata.dimensions.height, "color": metadata.palette.dominant.background }
  }
}
```

```json
{
  "mainImage": {
    "_type": "image",
    "alt": "…",
    "asset": {
      "url": "http://localhost:4400/images/…-1200x800.jpg",
      "lqip": "data:image/webp;base64,UklGR…",
      "width": 1200,
      "height": 800,
      "color": "#…"
    }
  }
}
```

- Keep `mainImage` itself (with `asset._ref`, `crop` and `hotspot`) if you build URLs with the SDK's image builder. It needs no dereference.
- `alt` here is only the field's own text. `"alt": separe::imageAlt(mainImage, $lang)` falls back to the asset's alt text from the media library ([Alt text](images-and-media/images.md#alt-text)).

See [Media library](images-and-media.md).

**17. Where is an asset used?**

```groq
*[_type == "separe.imageAsset"]{ _id, originalFilename, "usedBy": *[references(^._id)]._id }
```

## Search

**18. Word-prefix search across fields and rich text**

```groq
*[_type == "post" && _lang == $lang && [title, excerpt, pt::text(body)] match $q]{ title }
```

```text
params { "lang": "en", "q": "agent*" }
→ [{ "title": "Connect an AI agent" }, …]
```

`match` is case-insensitive and word-based. `*` makes the last word a prefix. Several words must all match.

**Ranked search.** `score()` gives every post a `_score`, where title hits count three times. Then sort and keep the hits:

```groq
*[_type == "post" && _lang == $lang]
  | score(boost(title match $q, 3), excerpt match $q, pt::text(body) match $q)
  | order(_score desc)[_score > 0][0...10]{ title, _score }
```

```text
params { "lang": "en", "q": "agent*" }
→ [{ "title": "Connect an AI agent", "_score": … }, …]
```

**Near a place.** With a `geopoint` field `location`, distances are in metres:

```groq
*[_type == "store" && geo::distance(location, $here) < 5000]
```

```json
{ "here": { "lat": 48.15, "lng": 17.11 } }
```

`geo::contains($area, location)` tests a GeoJSON polygon, such as an area map field. See [Geo functions](../reference/groq-lite.md#geo-functions) and [Maps](maps.md#query-map-fields).

**In a country.** A `country` field stores the ISO code, so filter by the code:

```groq
*[_type == "store" && country == "SK"]
*[_type == "store" && country in ["SK", "CZ", "AT"]]
*[_type == "product" && "DE" in markets]
```

The name in a language is the website's job: `countryName(store.country, lang)` from [`separe/countries`](../reference/sdk/media-and-rich-text.md#countries).

**The signed-in caller.** `$identity` is your user or token id, or `null` without a token:

```groq
*[_type == "task" && assignee == $identity]
```

See [Identity](../reference/groq-lite.md#identity).

## SEO, sitemaps and feeds

**19. Metadata with fallbacks**

```groq
*[_type == "post" && slug.current == $slug][0]{
  "title": coalesce(separe::locale(seo.metaTitle, _lang), title),
  "description": coalesce(separe::locale(seo.metaDescription, _lang), excerpt),
  "ogImage": coalesce(seo.ogImage, mainImage)
}
```

`separe::locale(…, _lang)` picks the post's own language from a localized SEO field, and returns a plain value unchanged.

**20. Sitemap entries for one site**

```groq
{
  "posts": *[_type == "post" && $site in _sites]{ "slug": slug.current, _lang, _updatedAt },
  "pages": *[_type == "page" && $site in _sites]{ "slug": slug.current, _updatedAt }
}
```

**21. Plain-text excerpt for feeds or meta descriptions**

```groq
*[_type == "post" && _lang == "en"]{ title, "text": pt::text(body) }
```

## Translations

The demo post "Hello world" has a German translation (`hallo-welt`). Example 23 also needs Czech (`cs`), falling back to German. Add it under **Settings › Languages & URLs** and set its fallback to German.

**22. hreflang alternates for a post**

```groq
*[_type == "post" && slug.current == $slug][0]{
  "alternates": separe::translations(_id){ "lang": _lang, "slug": slug.current }
}
```

```text
params { "slug": "hallo-welt" }
→ { "alternates": [{ "lang": "en", "slug": "hello-world" }, { "lang": "de", "slug": "hallo-welt" }] }
```

It works from any member of the translation group.

**23. The best translation for a language, with fallbacks**

```groq
*[_type == "post" && slug.current == $slug][0]{ "cs": separe::translation(_id, "cs"){ _lang, title } }
```

There is no Czech post, so the `cs → de` fallback returns the German one:

```json
{ "cs": { "_lang": "de", "title": "Hallo Welt" } }
```

**24. Source posts without a German translation**

```groq
*[_type == "post" && _lang == "en" && !defined(separe::translation(_id, "de"))]{ _id }
```

**25. Field-level translations that are missing**

```groq
*[_type == "category" && !defined(title.cs)]{ _id, "title": title.en }
```

More patterns are in the [Localization guide](localization.md#querying-translations).

## Sites

**26. Content for one site**

```groq
*[_type == "post" && $site in _sites && _lang == $lang]{ title }
```

```text
params { "site": "main", "lang": "en" }
→ [{ "title": "Hello world" }, { "title": "Readable type for long articles" }, …]
```

"Connect an AI agent" is only on the `blog` site, so it is not in the result. See [Multisite](multisite.md).

## Drafts and previews

**27. The draft overlay**

```groq
*[_id == "connect-an-agent"][0]{ _id, _originalId, excerpt }
```

With `perspective=drafts` and a token with `content:read`:

```json
{
  "_id": "connect-an-agent",
  "_originalId": "drafts.connect-an-agent",
  "excerpt": "…"
}
```

Anonymous readers get `401` for this perspective.

**28. List every pending draft**

```groq
*[string::startsWith(_id, "drafts.")]._id
```

With `perspective=raw` and a token:

```json
["drafts.connect-an-agent", …]
```

## Content audits

**29. Counts for a dashboard**

```groq
{
  "posts": count(*[_type == "post" && _lang == "en"]),
  "authors": count(*[_type == "author"]),
  "images": count(*[_type == "separe.imageAsset"])
}
```

**30. All distinct tags**

```groq
array::compact(array::unique(*[_type == "post"].tags[]))
```

`array::compact` drops the `null` from posts without tags.

**31. Fetch several documents by id**

```groq
*[_id in $ids]{ _id, _type }
```

**32. Recently edited documents of several types**

```groq
*[_type in ["post", "page"]] | order(_updatedAt desc)[0...5]{ _type, "title": separe::locale(title, "en") }
```

`separe::locale` returns plain values unchanged. It works on both localized (`page.title`) and plain (`post.title`) fields.

## Performance tips

- **Filter on `_type` or `_id` first.** `*[_type == "post" && …]` and `*[_id == "…"]` use an index. A bare `*[…]` scans every document.
- **Project only what you render.** Smaller results are faster to serialize, cache and send.
- **Fetch a page in one query.** A top-level object (`{ "settings": …, "page": …, "posts": … }`) replaces several round trips.
- **Prefer GET for public queries.** Anonymous GET responses are cacheable and answer `304` to `If-None-Match`. The SDK switches to POST automatically for very long queries.
- **Include `_id` in projections** when you use per-document cache tags. `cacheTags` only lists ids it sees in the result. See [Performance and caching](../self-hosting/performance-and-caching.md).
- **Check the time.** The `ms` field in each response shows the evaluation time.
