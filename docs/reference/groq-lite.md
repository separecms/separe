---
updated: 2026-12-14
---

# GROQ-lite reference

GROQ-lite is the query language of Separe. This page is its exact reference. For practical recipes, read the [Querying guide](../guides/querying.md) instead.

The HTTP query endpoint, the SDK's `client.fetch()`, the MCP `query` tool, webhook filters and validation rules all use GROQ-lite. It is a subset of [GROQ](https://www.sanity.io/docs/groq) with the same syntax and semantics for the parts it implements, plus a few `separe::` helpers.

Examples run against the demo project (`npm run demo`).

**On this page**

- [Anatomy of a query](#anatomy-of-a-query)
- [Grammar](#grammar)
- [Operators](#operators)
- [Postfix operations](#postfix-operations)
- [Projections](#projections)
- [Ordering](#ordering)
- [Functions](#functions)
- [Search and scoring](#search-and-scoring)
- [Image URLs](#image-urls)
- [Image alt text](#image-alt-text)
- [Video URLs](#video-urls)
- [Geo functions](#geo-functions)
- [Delta functions (webhooks)](#delta-functions-webhooks)
- [Parameters](#parameters)
- [Identity](#identity)
- [Perspectives](#perspectives)
- [Null and three-valued logic](#null-and-three-valued-logic)
- [Response format and cache tags](#response-format-and-cache-tags)
- [Errors](#errors)
- [Differences from GROQ](#differences-from-groq)

## Anatomy of a query

```groq
*[_type == "post" && defined(slug.current)] | order(publishedAt desc)[0...10]{
  _id,
  "title": separe::locale(title, $lang),
  "slug": slug.current,
  author->{ name }
}
```

1. `*` is every document visible in the current [perspective](#perspectives).
2. `[ ... ]` with a condition filters it.
3. `| order(...)` sorts.
4. `[0...10]` slices (end excluded).
5. `{ ... }` projects each document into a new shape.

## Grammar

```ebnf
query      = expr ;
expr       = pipe ;
pipe       = pair { "|" ( "order" "(" orderTerm { "," orderTerm } ")"
                        | "score" "(" pair { "," pair } ")" ) { postfix } } ;
orderTerm  = expr [ "asc" | "desc" ] ;
pair       = or [ "=>" or ] ;                         (* only inside select() *)
or         = and { "||" and } ;
and        = cmp { "&&" cmp } ;
cmp        = add [ ( "==" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "match" ) add ] ;
add        = mul { ( "+" | "-" ) mul } ;
mul        = pow { ( "*" | "/" | "%" ) pow } ;
pow        = unary [ "**" pow ] ;
unary      = ( "!" | "-" | "+" ) unary | postfix ;
postfix    = primary { "." ident | "[]" | "[" expr "]" | "[" expr ( ".." | "..." ) expr "]"
                     | "->" [ ident ] | projection } ;
primary    = "*" | "@" | "^" { "." "^" } | ident | "$" ident | number | string
           | "true" | "false" | "null" | array | projection | call | "(" expr ")"
           | "(" expr "," expr { "," expr } ")" ;            (* tuple: only a delta:: selector *)
call       = ident [ "::" ident ] "(" [ expr { "," expr } ] ")" ;
array      = "[" [ [ "..." ] expr { "," [ "..." ] expr } ] "]" ;
projection = "{" [ entry { "," entry } ] "}" ;
entry      = "..." [ expr ] | string ":" expr | expr "=>" expr
           | expr ;                          (* a bare expr needs an inferable key *)
```

- Strings use double or single quotes, with `\n`, `\t`, `\r`, `\uXXXX` and `\"` escapes.
- Numbers are decimal, with optional fraction and exponent (`1.5`, `2e3`).
- `//` starts a comment that runs to the end of the line.
- Identifiers are `[A-Za-z_][A-Za-z0-9_]*`. Attribute names in documents follow the same pattern, so no quoting is needed.

## Operators

- **`==`, `!=`**: Equality. Objects and arrays compare by value ([below](#equality-of-objects-and-arrays)). Example: `_type == "post"`.
- **`<`, `<=`, `>`, `>=`**: Ordering of two numbers, two strings or two booleans. Other combinations yield `null`. Example: `publishedAt <= now()`.
- **`&&`, `||`, `!`**: Logical and, or, not ([three-valued](#null-and-three-valued-logic)). Example: `!defined(seo)`.
- **`in`**: Membership in an array, or a match of a [`path()`](#core-functions) glob. Example: `"news" in tags`, `_id in $ids`, `_id in path("drafts.**")`.
- **`match`**: Case-insensitive word matching; a trailing `*` matches a word prefix. Both sides may be arrays. Example: `title match "hel*"`.
- **`+`**: Adds numbers; concatenates strings and arrays; merges objects. Example: `"/blog/" + slug.current`.
- **`-`, `*`, `/`, `%`, `**`**: Arithmetic on numbers. Division or modulo by zero yields `null`. Example: `count(tags) * 2`.
- **`=>`**: Condition/value pair, only inside `select()`. Example: `select(rating > 3 => "good", "bad")`.

Precedence, lowest first:

1. `|`
2. `=>`
3. `||`
4. `&&`
5. comparisons (`==` … `in` `match`)
6. `+ -`
7. `* / %`
8. `**` (right-associative)
9. unary
10. postfix

### Equality of objects and arrays

- Arrays are equal when they have equal items in the same order.
- Objects are equal when they have the same keys with equal values. The order of the keys does not matter, because stored objects come from many writers:

  ```groq
  {"a": 1, "b": 2} == {"b": 2, "a": 1}   // true
  ```

- `in` and `array::unique()` compare the same way.

### Words in `match`

`match` splits text into words (letters and digits). Every term of the pattern must match a word of the text:

- `"separe cms"` requires both words;
- `"sep*"` matches any word starting with `sep`.

## Postfix operations

- **`a.b`**: Attribute access. On an array, maps over the items: `*[_type == "post"].title`.
- **`a[expr]` with a number**: Element. Negative indexes count from the end: `[-1]`.
- **`a[from..to]`**: Slice including `to`. Negative bounds count from the end.
- **`a[from...to]`**: Slice excluding `to`.
- **`a[condition]`**: Filter: keeps items for which the condition is `true`. Inside it, attributes refer to the item.
- **`a[]`**: Flattens one level: `categories[]._ref`.
- **`a->`**: Dereference. Replaces `{ "_ref": id }` with the referenced document in the current perspective, or `null`. Works on arrays of references.
- **`a->name`**: Shorthand for `(a->).name`.
- **`user->`**: On a `user` field value (`{ "_type": "userRef", "id" }`): the person's public [profile](../guides/profiles.md#profiles-in-groq), or `null`. Needs the `profiles` module. Always the public view, whoever runs the query.
- **`a{ ... }`**: Projection; on an array, projects each item.

Slices count a negative bound from the end of the array, then the inclusive form takes one more item:

```groq
[1, 2, 3, 4, 5][-2..-1]   // [4, 5]
[1, 2, 3, 4, 5][0..-1]    // [1, 2, 3, 4, 5]
[1, 2, 3, 4, 5][0...-1]   // [1, 2, 3, 4]
```

## Projections

```groq
*[_type == "post"][0]{
  _id,                      // same as "_id": _id
  title,                    // as stored (a localized field returns the whole map)
  // one language of a localized field
  "metaTitle": separe::locale(seo.metaTitle, $lang),
  "slug": slug.current,
  author->{ name, role },   // key inferred: "author"
  "authorName": author->name,
  "categories": categories[]->{ "title": separe::locale(title, $lang) },
  ...,                      // spread every attribute of the document
  ...seo                    // spread the attributes of an object
}
```

- A bare attribute or path (`title`, `author->{name}`, `body[0]`) uses its leftmost attribute name as the key. Any other expression needs an explicit `"key": expr`.
- `...` spreads `@`, and `...expr` spreads the object `expr`. Later entries override earlier ones.
- `condition => { ... }` is a conditional projection. The object is merged into the result only when the condition is `true`. It is typical for page builder sections:

  ```groq
  sections[]{
    _type, _key,
    _type == "hero" => { heading, image },
    _type == "gallery" => { "count": count(images) }
  }
  ```

- `^` refers to the enclosing scope, and `^.^` to the one above. Use it to correlate subqueries with the current document:

  ```groq
  *[_type == "post" && references(^._id)]
  ```

- **Mentions and links to documents** in rich text store only the document id. Read the title and the URL inside the block ([schema reference](schema/media-and-rich-text.md#mentions-and-internal-links)):

  ```groq
  "body": body[]{...,
    markDefs[]{...,
      _type == "link" && kind == "internal" => {
        "href": separe::url(reference._ref, $lang)
      }},
    children[]{...,
      _type == "mention" => { "title": @->title, "href": separe::url(_ref, $lang) }}
  }
  ```

  Every mentioned document in one sub-query:

  ```groq
  *[_id in ^.body[].children[]._ref]{ _id, title }
  ```

- **The other side of a relation** is never added to a document by itself. Project the expression of the [inverse field](schema/field-types.md#inverse), or count with it:

  ```groq
  *[_type == "author"]{
    name,
    "posts": *[_type == "post" && author._ref == ^._id]{ title },
    "count": count(*[_type == "post" && author._ref == ^._id])
  }
  ```

## Ordering

```groq
*[_type == "post"] | order(publishedAt desc, _id asc)[0...10]{ title }
```

- Terms are any expression, including dereferences: `order(author->name asc)`.
- Default direction is `asc`. `null` and missing values sort last in ascending order.
- Mixed types sort numbers, then strings, then booleans, then objects, then `null`.

A pipe also works inside a projection value or a function argument, without parentheses:

```groq
{ "latest": *[_type == "post"] | order(publishedAt desc)[0...5]{ title },
  "total": count(*[_type == "post"]) }
```

## Functions

Function names may be prefixed with `global::`, as in `global::count(...)`.

### Core functions

- **`count(array)`**: Number of items, or `null` for non-arrays.
- **`defined(expr)`**: `true` when the value is not `null` or missing.
- **`coalesce(a, b, ...)`**: The first argument that is not `null`. Arguments after it are not evaluated.
- **`select(cond => value, ..., fallback?)`**: The value of the first pair whose condition is `true`. A plain argument acts as the default.
- **`references(id | ids[], ...)`**: `true` when the current document contains a `_ref` to any of the ids, anywhere in it.
- **`length(string | array)`**: Character or item count.
- **`lower(string)`, `upper(string)`**: Case conversion.
- **`string(value)`**: Converts a number or boolean to a string. `null` for objects and arrays.
- **`now()`**: Current time as an ISO 8601 string in UTC (one value per query). [`separe::now()`](#separe-functions) gives it in the project's time zone.
- **`dateTime(string)`**: Normalizes a date or datetime string to ISO 8601 UTC, so it compares correctly. `null` when invalid, including a day the calendar does not have (`"2026-02-30T00:00:00Z"`).
- **`round(number, digits?)`**: Rounds to `digits` decimals (default 0).
- **`pt::text(blocks)`**: Plain text of Portable Text: block texts joined with blank lines. Custom members are skipped.
- **`string::split(string, separator)`**: Array of parts.
- **`string::startsWith(string, prefix)`**: Boolean.
- **`path(pattern)`**: A glob over dot-separated ids for the right side of `in`. `*` matches one segment (no dots), `**` any characters. Outside `in` it is the pattern string.
  - `*[_id in path("drafts.**")]` lists the drafts in the `raw` perspective.
  - `_id in path("*")` matches ids without a dot (published documents).
- **`array::join(array, separator)`**: String. `null` items are skipped.
- **`array::compact(array)`**: Array without `null` items.
- **`array::unique(array)`**: Array without duplicates (by value).
- **`identity()`**: Same as [`$identity`](#identity): the caller's user or token id, `null` for anonymous readers.

**`math::sum(array)`, `math::avg(array)`, `math::min(array)`, `math::max(array)`** aggregate over the numbers in the array. Non-numbers are ignored. `sum` of an empty array is `0`, the others `null`.

### Functions with their own section

- **`score(...)`, `boost(predicate, weight)`**: pipe function for relevance. See [Search and scoring](#search-and-scoring).
- **`geo(value)`, `geo::latLng(lat, lng)`, `geo::distance(a, b)`, `geo::contains(a, b)`, `geo::intersects(a, b)`**: see [Geo functions](#geo-functions).
- **`before()`, `after()`, `delta::changedAny(sel)`, `delta::changedOnly(sel)`, `delta::operation()`**: webhook filters and projections only. See [Delta functions](#delta-functions-webhooks).

### Separe functions

Localization:

- **`separe::locale(value, lang)`**: for a localized map, the value for `lang`. Then its fallback chain (`settings.i18n.fallbacks`), then the default locale's value, then the first non-null value. Non-maps are returned unchanged.
- **`separe::translation(id, lang)`**: for document-level i18n, the document of `id`'s translation group in `lang`, following fallbacks. `null` if none.
- **`separe::translations(id)`**: all documents of `id`'s translation group (source and translations).

Taxonomies and [page trees](../guides/knowledge-base.md#query-pages-with-groq):

- **`separe::descendants(term)`, `separe::ancestors(term)`**: the ids of a term (page) and everything below it, or its chain of parents.
- **`separe::path(term, lang?, sep?)`**: a readable path such as `Parent / Child`.

URLs and links:

- **`separe::url(ref, lang, site?)`**: the URL path of a routed document (a reference or an id) in `lang`, from the permalink settings. `null` when it has none. See [URLs and routing](../guides/urls-and-routing.md#7-internal-links-separeurl).
- **`separe::href(link, lang, site?)`**: a `link` field's URL. See [Schema: link](schema/media-and-rich-text.md#link).
  - Internal links resolve to the target document's URL in `lang`, with the same resolver as `separe::url`. `null` when the target has no URL.
  - File links resolve to the asset URL.
  - `email` becomes `mailto:`, `phone` becomes `tel:`, and `anchor` becomes `#id`.
  - External links return `href`.

Images and video:

- **`separe::imageUrl(image, options?)`**: the CDN URL of an image with its crop and hotspot applied, the URL the SDK's image builder makes. See [Image URLs](#image-urls).
- **`separe::imageAlt(image, lang?)`**: the alt text to render. The field's `alt`, else the asset's alt text in `lang` (with fallbacks), else its default. See [Image alt text](#image-alt-text).
- **`separe::videoSrc(video)`**: the URL to play a [video](schema/media-and-rich-text.md#video) field: the file, the stream, or the YouTube or Vimeo player URL. See [Video URLs](#video-urls).
- **`separe::videoPoster(video, options?)`**: a video's poster URL. `options` are `separe::imageUrl`'s.
- **`separe::videoTracks(video, lang?)`**: a video's `<track>` list: `kind`, `srclang`, `label`, `src`, `default`.

Page builder:

- **`separe::visible(array, at?)`**: the items that are not `_hidden` and inside their `_visibleFrom` / `_visibleUntil` window at `now()`, or at the ISO datetime `at`.

Time:

- **`separe::now()`**: the current time in the project's time zone (`settings.timeZone`), with its offset, such as `2026-11-25T00:30:00.000+01:00`. Without a zone it is `now()`.
  - `string::split(separe::now(), "T")[0]` is today in that zone.
  - Compare it with a `datetime` through `dateTime()`, which turns both into UTC.
  - [Formulas](../guides/notion-style-pages/connected-pages.md#today-in-a-formula) use it for `now()`.

## Search and scoring

`| score(...)` gives every element of an array a `_score` and keeps all elements in their order. Sort and cut afterwards:

```groq
*[_type == "post"]
  | score(title match $q, boost(excerpt match $q, 2), boost(featured == true, 0.5))
  | order(_score desc)
  [_score > 0][0...10]{ _id, title, _score }
```

- **`a match b`**: The number of words of `a` that match a term of `b`, `0` when none match. Each occurrence counts, and `"sep*"` prefixes too.
- **`boost(predicate, weight)`**: `weight` × the predicate's score. `weight` is a number of 0 or more.
- **`p && q`, `p || q`**: The sum of both sides' scores.
- **any other expression**: `1` when it is `true`, else `0`.

- An element that already has `_score` (from an earlier `score()`) keeps adding to it.
- Elements are copied, so `_score` never leaks into other queries. Non-object elements pass through unchanged.
- `boost()` outside `score()` is an error.

## Image URLs

`separe::imageUrl(image, options?)` returns an image's CDN URL with the editor's crop and hotspot applied, computed on the server.

Clients in any language (Swift, Kotlin, PHP, Python, templates) get the same URL that `createImageUrlBuilder` from `separe/image` builds. They do not need to port its crop and hotspot math.

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "hero": separe::imageUrl(mainImage,
    { "w": 1200, "h": 630, "fit": "crop", "auto": "format" }),
  "thumb": separe::imageUrl(mainImage,
    { "w": 300, "h": 300, "fm": "webp", "q": 70 })
}
```

The result. Each URL starts with `https://cms.example.com/images/<project>/production/`, shortened here to `…/`:

```json
{
  "title": "Hello world",
  "hero": "…/5c85…-1200x800.jpg?rect=0,85,1200,630&w=1200&h=630&fit=crop&auto=format",
  "thumb": "…/5c85…-1200x800.jpg?rect=200,0,800,800&w=300&h=300&fm=webp&q=70"
}
```

`image` may be:

- an image field (`{ asset: { _ref }, crop?, hotspot? }`);
- the same field with its asset dereferenced;
- an image asset document;
- a reference, or an asset id (`image-<sha1>-<w>x<h>-<ext>`).

The base of the URL is the asset document's `url`. A field without its own `crop` and `hotspot` uses the asset's [default crop and hotspot](../guides/images-and-media/images.md#defaults-on-the-asset), as the SDK builder does for a dereferenced asset. Anything that is not an image, or an asset the reader cannot see, gives `null`.

### Image URL options

- **`preset`** (builder method: `preset()`): A [named preset](../guides/images-and-media/images.md#named-presets), such as `"card"`. The field's crop and hotspot are not added.
- **`w`, `h`** (builder method: `width()`, `height()`): Target size in pixels. With both, the rectangle takes their aspect ratio around the hotspot.
- **`fit`** (builder method: `fit()`): `clip`, `crop`, `fill`, `fillmax`, `max`, `min`, `scale`
- **`fm`** (builder method: `format()`): `jpg`, `pjpg`, `png`, `webp`, `avif`
- **`q`** (builder method: `quality()`): 1–100
- **`auto`** (builder method: `auto()`): `format` (AVIF or WebP by the browser's `Accept` header)
- **`dpr`** (builder method: `dpr()`): Device pixel ratio
- **`blur`** (builder method: `blur()`): Blur radius
- **`crop`** (builder method: `crop()`): See below.
- **`fp-x`, `fp-y`** (builder method: `focalPoint()`): Focal point, 0–1, both or neither
- **`min-w`, `max-w`, `min-h`, `max-h`** (builder method: `minWidth()`, `maxWidth()`, `minHeight()`, `maxHeight()`): Size freedom for `fit: "crop"`
- **`bg`** (builder method: `bg()`): Hex colour: `"f00"`, `"8f00"` (ARGB), `"ff0000"`, `"80ff0000"`
- **`flip`** (builder method: `flipHorizontal()`, `flipVertical()`): `"h"`, `"v"`, `"hv"`
- **`or`** (builder method: `orientation()`): `0`, `90`, `180`, `270` (clockwise)
- **`sharp`** (builder method: `sharpen()`): 1–100
- **`sat`** (builder method: `saturation()`): -100 (greyscale) to 100
- **`invert`** (builder method: `invert()`): `true`
- **`pad`** (builder method: `pad()`): 0–10000 pixels

**`crop`** takes `center`, `focalpoint`, `entropy`, `top`, `bottom`, `left` or `right`, and combinations such as `"top,left"`. `"focalpoint"` without `fp-x`/`fp-y` centres on the hotspot (the field's or the asset's default). See [Focal point cropping](../guides/images-and-media/images.md#focal-point-cropping).

Every option is optional. `options` may be a parameter:

```groq
separe::imageUrl(mainImage, $size)
```

These fail the query with `400 query_parse_error` and a message that names the option:

- an unknown option;
- a `fit`, `fm`, `crop`, `flip` or `or` outside the list;
- a `bg` that is not hex;
- a `sat` outside -100–100, or a `pad` outside 0–10000;
- an `invert` that is not a boolean;
- an `fp-x`/`fp-y` outside 0–1, or without the other;
- a size that is not a positive number.

The image CDN's limits apply when the URL is requested ([transform parameters](../guides/images-and-media/images.md#transform-parameters)). In a [private dataset](../guides/images-and-media/other-files-and-privacy.md#private-datasets), the URL in the response carries `exp` and `sig` for readers.

## Image alt text

`separe::imageAlt(image, $lang)` returns the alt text a website should render for an image. It looks in this order:

1. The image field's own `alt`: a string, or a localized object read like `separe::locale()`.
2. When that is empty, the alt text of its asset in the media library: `altTextI18n[$lang]`, then the language's fallback chain.
3. The asset's `altText` (the default locale).

The result is `null` when neither the field nor the asset has any.

```groq
*[_type == "page" && slug.current == $slug][0]{
  "hero": hero{..., "alt": separe::imageAlt(@, $lang)},
  "gallery": gallery[]{..., "alt": separe::imageAlt(@, $lang)},
  "body": body[]{..., _type == "image" => { "alt": separe::imageAlt(@, $lang) }}
}
```

`image` may be an image field value (no dereference needed), a dereferenced one (`mainImage{..., asset->}`), an asset reference, an asset id or an asset document. Without `lang`, the default locale is used. The rules are in [Media library: alt text](../guides/images-and-media/images.md#alt-text).

## Video URLs

`separe::videoSrc()`, `separe::videoPoster()` and `separe::videoTracks()` resolve a [video](schema/media-and-rich-text.md#video) field on the server. They dereference the assets themselves and run the SDK's `resolveVideo()`, so a query and a website get the same URLs.

```groq
*[_type == "post" && slug.current == $slug][0]{
  "video": intro{
    alt, autoplay, muted, loop, width, height, provider,
    "src": separe::videoSrc(@),
    "poster": separe::videoPoster(@, { "w": 1280, "fm": "webp" }),
    "tracks": separe::videoTracks(@, $lang)
  }
}
```

- **`separe::videoSrc(video)`**: the uploaded file's URL, or the `url` of an HLS, Mux or file source. For YouTube and Vimeo it is the player URL for an `<iframe>` on youtube-nocookie.com or player.vimeo.com, with the playback hints as parameters. Check `provider` to choose the element.
- **`separe::videoPoster(video, options?)`**: the poster image's URL with `options` applied like [`separe::imageUrl`](#image-urls). Without options it is as wide as the video. Without a poster image it falls back to the YouTube or Vimeo thumbnail, then Mux's thumbnail, then the preview frame the media library made for the file.
- **`separe::videoTracks(video, lang?)`**: one object per WebVTT track, named like the `<track>` attributes. A track without `label` gets the language's name in `lang`.

Each returns `null` when the value is not a video. An unknown option of `videoPoster` fails like `separe::imageUrl`.

## Geo functions

Geo functions work on map fields ([`geopoint`](schema/media-and-rich-text.md#geopoint)): a point (`{ "lat": 48.15, "lng": 17.11 }`) and the GeoJSON that fields with `options.geometry` store. They also take GeoJSON geometries passed as parameters or stored in `json` fields.

`geo(field)` returns any map value as GeoJSON for a map library. See [Maps](../guides/maps.md#query-map-fields).

- **`geo(value)`**: The value as a geometry:
  - a geopoint (`lat`, `lng`) becomes a GeoJSON `Point`;
  - GeoJSON `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` and `MultiPolygon` pass through, and rings are closed for you;
  - an array of three or more `{ lat, lng }` points becomes a `Polygon`;
  - anything else is `null`.
- **`geo::latLng(lat, lng)`**: A `Point`, or `null` when the coordinates are out of range.
- **`geo::distance(a, b)`**: Great-circle distance in metres between two points. `null` unless both are points. It uses the haversine formula with an Earth radius of 6,378,137 m, the same numbers as Sanity.
- **`geo::contains(a, b)`**: `true` when every point of `b` lies inside `a` or on its boundary (holes excluded) and no edge of `b` leaves `a`.
- **`geo::intersects(a, b)`**: `true` when the shapes share at least one point.

```groq
// Stores within 5 km, nearest first
*[_type == "store" && geo::distance(location, $here) < 5000]
  | order(geo::distance(location, $here) asc){
      name, "metres": round(geo::distance(location, $here))
    }

// Stores inside a delivery area (a GeoJSON Polygon parameter)
*[_type == "store" && geo::contains($area, location)]{ name }
```

`contains` and `intersects` are planar on longitude/latitude, like GROQ's. They are exact for city- and country-sized shapes, and not meant for shapes that cross the antimeridian.

Every argument is coerced with `geo()`. A non-geometry argument makes the result `null`.

## Delta functions (webhooks)

A webhook's filter and projection run for one change, and can compare the document before and after it. These functions fail with `query_parse_error` everywhere else: queries, MCP, validation rules.

- **`before()`, `after()`**: The published document before and after the change. `before()` is `null` on create. `after()` is `null` when the document is deleted or unpublished.
- **`delta::operation()`**: `"create"`, `"update"` or `"delete"` (unpublishing counts as `"delete"` of the published document).
- **`delta::changedAny(selector)`**: `true` when any selected value differs between `before()` and `after()`.
- **`delta::changedOnly(selector)`**: `true` when the document changed and every change is inside the selected values. `_rev` and `_updatedAt` are ignored.

A selector is a path or a tuple of paths. Examples: `title`, `slug.current`, `(title, slug)`, `authors[].name`, `authors[role == "editor"].name`, `body[0]`.

Selectors are evaluated against `before()` and `after()`, not against the current scope.

```groq
// Rebuild the sitemap only when a URL can change
_type in ["post", "page"]
  && (delta::operation() != "update" || delta::changedAny((slug, parent)))
```

See [Webhooks: filter on what changed](../guides/webhooks.md#filter-on-what-changed).

## Parameters

Reference a parameter as `$name` in the query and pass its value separately, so values never need escaping:

```bash
curl -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post" && slug.current == $slug][0]{ "title": separe::locale(title, $lang) }' \
  --data-urlencode '$slug="hello-world"' \
  --data-urlencode '$lang="en"'
```

- **GET requests**: each parameter is a query string entry named `$<name>`. Its value is **JSON**: `"text"` in quotes, `5`, `["a","b"]`. A value that is not valid JSON is used as a plain string.
- **POST requests**: send `{ "query", "params": { "slug": "hello-world" }, "perspective" }`.
- A missing parameter is an error: `Missing parameter $slug`.
- `$identity` is set by the server (see [Identity](#identity)). Passing a parameter named `identity` is rejected with `400 param_reserved`.

## Identity

`$identity` (and `identity()`) is the id of whoever runs the query:

- the user id for Studio sessions;
- the token id for API tokens and agents;
- `null` for anonymous readers.

Use it for "my documents" lists:

```groq
*[_type == "task" && assignee == $identity] | order(dueAt asc)
```

- It never holds another principal's id. Results that read `$identity` are cached per principal, so one reader never gets another's cached answer.
- Webhook filters and internal evaluations (validation rules, desk structure queries) see `null`.
- Sanity returns `<anonymous>` for anonymous callers. Separe returns `null`, so `defined($identity)` tells signed-in callers apart.

## Perspectives

| Perspective | Who may use it |
|---|---|
| `published` (default) | Anyone on a public dataset; `content:read` on a private one. |
| `drafts` | `content:read` |
| `raw` | `content:read` |
| `release:<id>`, or a stack | `content:read` ([Releases](../guides/releases.md#previewing-a-release-release-perspectives)) |

Which documents each one shows:

- **`published`**: published documents only. No `drafts.*` ids.
- **`drafts`**: for each document, the draft when one exists, otherwise the published version. The result carries the base `_id`, plus `_originalId: "drafts.<id>"` when it came from a draft. Dereferences follow the same overlay.
- **`raw`**: everything, drafts and published, with their real ids.
- **`release:<id>`**: the release's versions laid over published. Versions keep the base `_id` and get `_originalId: "versions.<releaseId>.<id>"`.
- **A stack such as `<releaseId>,drafts`**: releases over drafts over published, first on top, at most 10.

Asset documents (`separe.imageAsset`, `separe.fileAsset`) are ordinary documents and visible in every perspective.

## Null and three-valued logic

- Accessing a missing attribute yields `null`.
- Comparing values of different types yields `null`, not `false`. A filter keeps only items whose condition is exactly `true`.
- `&&` is `false` if either side is `false`, `true` if both are `true`, otherwise `null`. `||` is `true` if either side is `true`.
- `!null` is `null`. Use `!defined(x)` to test for missing values.

## Response format and cache tags

```json
{
  "query": "*[_type == \"post\"]{_id, title}[0...1]",
  "result": [{ "_id": "connect-an-agent", "title": "Connect an AI agent" }],
  "ms": 0.26,
  "cacheTags": ["separe:38mtb72w:type:post", "separe:38mtb72w:doc:connect-an-agent"]
}
```

`cacheTags` holds up to 64 tags:

- `separe:<projectId>:type:<type>` for each type a `*[...]` filter restricts documents to (`_type == "x"`, `_type in [...]` or a parameter; a filter on array items such as `sections[_type == "hero"]` names no document type);
- `separe:<projectId>:untyped` when the result may depend on documents of any type (a filter without a type, a `->` dereference);
- `separe:<projectId>:doc:<id>` for `_id` values found near the top of the result.

Include `_id` in projections if you want per-document tags. The Next.js helpers use the same tag names. See [Next.js](../guides/frameworks/nextjs.md#cache-tags-and-revalidation).

## Errors

A query that does not parse or references a missing parameter returns `400`:

```json
{
  "error": {
    "code": "query_parse_error",
    "message": "Expected \"]\" but found \"end of query\" (at 17)",
    "details": { "query": "*[_type == \"post\"", "pos": 17 },
    "hint": "GROQ-lite example: *[_type == \"post\" && slug.current == $slug][0]{title, author->{name}}"
  }
}
```

`pos` is the character offset of the problem. It is `-1` for errors found during evaluation, such as an unknown function or a missing parameter.

### Limits

- Queries longer than 10,000 characters are rejected.
- In queries from clients (HTTP and MCP), each parameter may hold at most 64 KB of JSON (`400 param_too_large`).
- Evaluation is bounded:
  - at most 64 levels of nesting (parentheses, brackets, braces and function calls);
  - a tree of at most 1,024 levels. Each `.field`, `[…]`, `->`, `{…}` or operator of a chain is one level, so `a || b || c …` may have about a thousand terms;
  - an evaluation budget (`SEPARE_QUERY_BUDGET`, 20 million steps). Steps are expressions evaluated plus documents scanned or produced;
  - a result size (`SEPARE_QUERY_MAX_RESULT_MB`, 256 MB).
- Over a limit, the API answers `422` with `query_too_deep` or `query_too_expensive`. Filter by `_type`/`_id` first and slice large lists.
- Building an index (see [Performance notes](#performance-notes)) is not charged to the query that needs it. The query is charged for its lookups and the documents the index returns ([Index builds](../self-hosting/performance-and-caching.md#index-builds)).

The evaluation budget and the result size are also described in [Security](../self-hosting/security.md) (`SEPARE_QUERY_BUDGET`, `SEPARE_QUERY_MAX_RESULT_MB`, `422 query_too_expensive`).

Functions whose work grows with their input are charged for it:

- `match` and `score()`: one step per word of the text and per search term, plus one per distinct word for each `prefix*` term;
- `geo::contains` and `geo::intersects`: one step per pair of vertices of their two shapes.

The usual cause of an overrun is a sub-query inside a projection over many documents, like the one below. Filter both sides by `_type` and slice them.

```groq
*[_type == "post"]{"related": *[references(^._id)]}
```

### Performance notes

- A filter that starts with `_type == "x"` (or `_type in [...]`) only scans that type. `_id == "x"` is a single lookup.
- An equality on a plain field path (`slug.current == $slug`, `featured == true`) uses a value index from its second use on. Writes keep the index up to date. So repeated lookups by slug cost the same at 50,000 documents as at 500.
- `references($id)` and `path match $q` (also `[path, path] match $q`), joined with `&&` at the top level of a filter, use indexes that writes keep up to date. These are a reverse-reference index and a word index. Their cost follows the number of matching documents, not the size of the type. A `match` the word index answers is not checked again on each document.
- The reverse-reference and word indexes are built on their second use, or on the first when the type has 10,000 documents or more. A build is not charged to the query's evaluation budget ([Index builds](../self-hosting/performance-and-caching.md#index-builds)).
- A path into the enclosing scope works like a parameter in these filters. `author._ref == ^._id`, `references(^._id)` and `^._id in related[]._ref` (also with `$id` or a literal on the left) use the same indexes. The other side of a relation, read once per row of a list, costs what it returns:

  ```groq
  *[_type == "author"]{
    name, "posts": count(*[_type == "post" && author._ref == ^._id])
  } | order(posts desc)
  ```

- `pt::text(body) match $q`, and `match` inside `||` or `!`, still scan.
- `order(...)[0...n]` and `order(...)[i]` keep only the first `n` while sorting. Small pages of a large sorted list are cheap.
- A list of one type sorted by the document's own fields uses a sorted index from its second use on. Writes keep it up to date. The query reads the type's documents in sorted order and stops when the page is full:

  ```groq
  *[_type == "post" && defined(slug.current)] | order(publishedAt desc)[0...20]
  ```

  - The sort terms may use fields, literals, operators, `coalesce()`, `lower()`, `upper()`, `length()`, `count()` and `defined()`.
  - Terms with `->`, parameters, `^`, sub-queries or `now()` sort as before.
  - A filter that an equality, `references()` or `match` narrows uses that index instead (it has few candidates).
- Results are cached per principal scope until the dataset changes. See [Performance and caching](../self-hosting/performance-and-caching.md).

## Differences from GROQ

Supported as in GROQ: filters, projections, spreads, conditional projections (`cond => {...}`), `->` dereferences (including `a->name`), `^` scopes, slices and element access, `[]` flattening, `| order()`, `| score()` with `boost()`, `select()`, `coalesce()`, `defined()`, `count()`, `references()`, `match`, `in`, arithmetic, `pt::text()`, `path()`, `string::*`, `array::*`, `math::*`, `geo::*`, delta-GROQ in webhooks, `identity()`, `dateTime()`, comments and `global::` prefixes.

Differences in what is supported:

- **`score()` relevance of `match`**: Sanity uses a BM25-style score. Separe counts matching word occurrences. Ranks are similar for short fields, but absolute `_score` values differ.
- **`text::query()`, `text::semanticSimilarity()`**: Not supported. Use `match` inside `score()`.
- **`geo::distance` on non-points**: `null`, as in GROQ. Separe also accepts an array of `{ lat, lng }` as a polygon.
- **`delta::*` selectors `authors[].(name, year)`**: Use a tuple of paths: `(authors[].name, authors[].year)`.
- **`identity()` for anonymous callers**: `null` (Sanity: `"<anonymous>"`). Also available as the parameter `$identity`.
- **`sanity.imageAsset`, `sanity.fileAsset`**: Asset documents are `separe.imageAsset` and `separe.fileAsset`, so `*[_type == "sanity.imageAsset"]` matches nothing. Write `*[_type == "separe.imageAsset"]`.
- **`sanity::*`, `diff::*`**: Not supported.
- **Range membership `x in 1..5`**: Not supported. Write `x >= 1 && x <= 5`.
- **`dateTime` arithmetic (`dateTime(a) - dateTime(b)`)**: Not supported. Compare ISO strings or `dateTime()` values.

Separe additions:

- `separe::locale()`, `separe::translation()`, `separe::translations()`. See [Localization](../guides/localization.md#querying-translations).
- `separe::visible()`. See [Page builder](../guides/page-builder.md).
- `separe::url()`, `separe::href()`.
- `separe::imageUrl()`, `separe::imageAlt()`, `separe::videoSrc()`, `separe::videoPoster()`, `separe::videoTracks()`.
- `separe::descendants(term)`, `separe::ancestors(term)` and `separe::path(term, $lang?, sep?)` walk a taxonomy's term hierarchy. See [Taxonomies: query terms](../guides/taxonomies.md#query-terms-with-groq).
- The `cacheTags` field in responses.

Result types for queries in website code: [TypeScript types](../guides/typescript.md).
