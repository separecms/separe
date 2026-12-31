---
updated: 2026-12-31
---

# Feeds

Publish your content as feeds, for feed readers, newsletter tools, partners and other websites. The Feeds module has two kinds:

- **Website feeds**: RSS, Atom and JSON Feed of the website's newest items, per type, term and author.
- **[Custom feeds](#custom-feeds)**: one type as XML, JSON or CSV with the elements or columns you name.

**Settings › Feeds** has a tab for each. Where both are served is under **Advanced** on the **Website feeds** tab. For sitemaps, read [SEO: Sitemap](seo/sitemaps.md#sitemap).

**On this page**

- [Quick start](#quick-start)
- [Which types have a feed](#which-types-have-a-feed)
- [The feeds of a site](#the-feeds-of-a-site)
- [What an item carries](#what-an-item-carries)
- [Serve the feeds on your website](#serve-the-feeds-on-your-website)
- [Autodiscovery](#autodiscovery)
- [WebSub](#websub)
- [Several sites](#several-sites)
- [Custom feeds](#custom-feeds)
  - [Create a custom feed](#create-a-custom-feed)
  - [Define the fields](#define-the-fields)
  - [Field paths](#field-paths)
  - [Names: elements, keys and columns](#names-elements-keys-and-columns)
  - [The formats](#the-formats)
  - [Which items a custom feed has](#which-items-a-custom-feed-has)
  - [URLs of custom feeds](#urls-of-custom-feeds)
  - [Custom feeds in the schema](#custom-feeds-in-the-schema)
  - [Custom feeds per site](#custom-feeds-per-site)
  - [Preview before you save](#preview-before-you-save)
- [Caching](#caching)
- [Agents](#agents)
- [Settings reference](#settings-reference)
- [Standards](#standards)
- [Errors](#errors)

## Quick start

1. Turn the **Feeds** module on. An instance admin does it in **Server admin › Modules & plugins**, or on the server:

   ```bash
   npx separe-server instance on feeds
   ```

2. Open **Settings › Feeds** in the project and switch on the types that should have a feed, for example **Blog post**.
3. Open the feed. The **Feed URLs** card lists every feed with a copy button. Separe serves each one on its own route too:

   ```bash
   curl -s "https://cms.example.com/p/PROJECT/v1/feeds/production/feed.xml?site=main" | head -20
   ```

4. Serve the feeds on your website, so readers use `https://www.example.com/feed.xml` ([Serve the feeds on your website](#serve-the-feeds-on-your-website)).

> A type needs URLs to have a feed. Give it a permalink in **Settings › Languages & URLs** first ([URLs and routing](urls-and-routing.md)). Without one, switching it on answers `409 feed_no_urls`.

## Which types have a feed

Feeds are opt-in. No type has a feed until you switch it on, in the Studio, over the API or in the schema.

**In the Studio.** **Settings › Feeds › Website feeds › Feeds per type** has a switch per document type. A switched-on type shows its options:

- **Items**: how many items the feed has, 1 to 100 (default 20).
- **Feed title**: the feed's title (default: the type's title and the site's name).
- **Full text**: items carry the whole text as HTML. Off, they carry the summary.

Types that cannot have a feed (private, locked in the schema or without URLs) are folded into one line at the end, with the reason for each.

**In the schema.** `options.feed` on a document type sets the code default:

```ts
defineType({
  name: 'post',
  type: 'document',
  options: {
    feed: { limit: 30, fullContent: true, title: 'The blog' },
  },
  fields: [/* … */],
})
```

- `feed: true` switches the type on with the defaults.
- `feed: { … }` switches it on with these values: `limit`, `fullContent`, `title`, `description` and `fields`. `fields` says which field is which part of an item ([What an item carries](#what-an-item-carries)). Add `enabled: false` to set the values without switching it on.
- `feed: false` locks the type off. The Studio shows its switch disabled with the reason, and the API and MCP refuse to switch it on (`409 feed_locked`).

**Who wins.** A value comes from the first of these that sets it:

1. the site's override ([Several sites](#several-sites));
2. the project's settings (**Settings › Feeds**);
3. the schema's `options.feed`;
4. the default.

Two things no setting changes:

- `options.feed: false` keeps the type off.
- Private types never have a feed. Their switch is disabled with the reason (`409 feed_private_type`). Private documents of a type with per-document visibility never appear in a feed either.

`fields` is the schema's alone. The Studio shows which fields are used but does not change them.

## The feeds of a site

Every switched-on type gives each site and language these feeds:

- **The site-wide feed**: the newest items of every switched-on type, at `/feed.xml`. Switch it off with **Site-wide feed**.
- **A feed per type**: under the type's archive path, `/blog/feed.xml` for the pattern `/blog/{slug}`. A type without a literal base (`/{path}`) gets `/<type>/feed.xml`.
- **A feed per taxonomy term** (**A feed per term**, off by default): under the term's page, `/topics/design/feed.xml`. It lists the items that reference the term. A parent term also lists the items of its child terms.
- **A feed per author** (**A feed per author**, off by default): under the author's page, `/authors/ada/feed.xml`. It lists the items the person is an author of: their byline credits them with the role `author` (co-authored items included), or their author field references them.

Each feed comes in three formats, with the same path and another extension:

- `feed.xml`: RSS 2.0
- `feed.atom`: Atom 1.0
- `feed.json`: JSON Feed 1.1

Every feed has all three. A project can serve fewer with `formats` over the API; **Settings › Feeds** then names the formats served and has a **Serve all formats** button.

**Languages.** A feed is in one language. The language's prefix rules apply: `/de/feed.xml`, `/de/blog/feed.xml` with the strategy `prefix-except-default`, or the feed on the language's own domain. A feed lists only the items that exist in its language. An untranslated item never appears through a language fallback.

## What an item carries

Every item has a title, a link, the published and modified dates, its authors, its categories, its image and its summary. A full-text feed adds the text as HTML.

Separe reads them from the type's fields. These are the defaults:

- **Title**: the field that names the type's documents: the editor's title field, else the one `preview.select.title` names, else the first of `title`, `name`, `label`, `heading`, `headline` and `siteName` that the type has. Term and author feeds are named by it too.
- **Summary**: `excerpt`, `summary`, `description`, `lead`, `intro`, `standfirst` or `subtitle`, up to 1,000 characters. Else the start of the text (300 characters).
- **Text**: `body`, `content` or `text`, the first Portable Text field otherwise.
- **Image**: the type's featured image, else an image field such as `mainImage`.
- **Authors**: the type's [byline](content-modeling/fields.md#authors-and-bylines) (its people with the role `author`, lead author first), else a reference field named `author` or `authors`.
  - Each author is named and linked to their page. An author without a page links to the first `url` field of their document (a website or a profile), when it holds an `http(s)` address.
  - RSS repeats `dc:creator`, Atom repeats `author`, JSON Feed lists `authors`.
  - Photos, editing and other credits are not an item's authors.
- **Categories**: references to taxonomy terms, `categories` and string lists such as `tags`.
- **Published**: the type's published date (`options.dates.published`), else `publishedAt`, else when the document was created.
- **Modified**: the type's updated date (`options.dates.updated`) or the last change, whichever is later.

Name other fields in the schema with `options.feed.fields`:

```ts
options: {
  feed: {
    fields: {
      summary: 'teaser',
      content: 'article',
      image: 'cover',
      author: 'writtenBy',
      categories: ['section', 'keywords'],
    },
  },
},
```

Items are ordered by their published date, newest first.

**The full text** is sanitized HTML:

- Text is escaped, and links with unsafe schemes (`javascript:`) become `#`.
- Links to other documents point at their website URL. A link to a document without a public URL becomes plain text.
- Relative links get the site's origin. Images use their absolute asset URLs.
- Galleries, code, tables and embeds render like the SDK's `htmlSerializers`. Videos and unknown block types are left out.

Item links always point at the website, from the route index.

## Serve the feeds on your website

Readers subscribe to `https://www.example.com/feed.xml`. **Settings › Feeds › Website feeds › Advanced › Where feeds are served** decides which address the feeds name as their own (the self links and the WebSub topics):

- **The website** (default). The website answers the feed URLs: with the SDK helper, or with a rewrite to Separe. The self links are the website's.
- **Separe.** Readers use Separe's routes directly. The self links point at `https://cms.example.com/p/PROJECT/v1/feeds/<dataset>/feed.xml?site=…`. Use it when the website can neither run code nor rewrite.

### With Next.js

1. Rewrite every feed path to one route handler in `next.config.ts`:

   ```ts
   rewrites: async () => ({
     beforeFiles: [
       { source: '/feed.:ext(xml|atom|json)', destination: '/api/feed' },
       { source: '/:path+/feed.:ext(xml|atom|json)', destination: '/api/feed' },
     ],
     afterFiles: [],
     fallback: [],
   }),
   ```

2. Answer them in `app/api/feed/route.ts`:

   ```ts
   import { routes } from '@/lib/separe'

   export async function GET(request: Request) {
     // A rewritten request keeps its own URL: /blog/feed.xml
     const url = new URL(request.url)
     return (await routes()).separeFeed({
       path: url.pathname + url.search,
       site: 'main',
       host: request.headers.get('host') ?? undefined,
     })
   }
   ```

`separeFeed` asks Separe for the feed that lives at that path and answers `404` for a path without one. See [Next.js: Feeds](frameworks/nextjs.md#feeds).

### With a rewrite

One rewrite covers every feed. Separe's route `…/feeds/<dataset>/at/<website path>` finds the feed that lives at that path: `…/at/blog/feed.xml` is the website's `/blog/feed.xml`.

In the examples, replace `cms.example.com`, `PROJECT` and `main` with your CMS URL, project id and site id.

**Vercel** (`vercel.json`):

```json
{
  "rewrites": [
    {
      "source": "/feed.:ext(xml|atom|json)",
      "destination": "https://cms.example.com/p/PROJECT/v1/feeds/production/at/feed.:ext?site=main"
    },
    {
      "source": "/:path+/feed.:ext(xml|atom|json)",
      "destination": "https://cms.example.com/p/PROJECT/v1/feeds/production/at/:path+/feed.:ext?site=main"
    }
  ]
}
```

**Netlify** (an Edge Function, `netlify/edge-functions/feeds.js`). A `_redirects` splat only matches the end of a path, so it cannot match `/blog/feed.xml` and every other feed path in one rule:

```js
const FEEDS = 'https://cms.example.com/p/PROJECT/v1/feeds/production/at'

export default async (request) => {
  const url = new URL(request.url)
  const target = new URL(`${FEEDS}${url.pathname}${url.search}`)
  target.searchParams.set('site', 'main')
  target.searchParams.set('host', url.host)
  return fetch(target)
}

export const config = {
  path: ['/feed.xml', '/feed.atom', '/feed.json', '/*/feed.xml', '/*/feed.atom', '/*/feed.json'],
}
```

**nginx**:

```nginx
location ~ ^(?<feedpath>/(.*/)?feed\.(xml|atom|json))$ {
  resolver 1.1.1.1 valid=300s;
  proxy_pass https://cms.example.com/p/PROJECT/v1/feeds/production/at$feedpath?site=main&host=$host;
  proxy_set_header Host cms.example.com;
  proxy_ssl_server_name on;
}
```

nginx looks up the CMS host when a request comes in, because the target holds variables. That needs a `resolver`: your DNS server, a public one such as `1.1.1.1`, or `127.0.0.11` inside Docker. Without it, nginx answers `502` and logs `no resolver defined`.

**Cloudflare** (a Worker on the routes `www.example.com/feed.*` and `www.example.com/*/feed.*`):

```js
const FEEDS = 'https://cms.example.com/p/PROJECT/v1/feeds/production/at'

export default {
  async fetch(request) {
    const url = new URL(request.url)
    const target = new URL(`${FEEDS}${url.pathname}${url.search}`)
    target.searchParams.set('site', 'main')
    target.searchParams.set('host', url.host)
    return fetch(target)
  },
}
```

Check the result:

```bash
curl -sI https://www.example.com/feed.xml | grep -i content-type
curl -s https://www.example.com/blog/feed.json | head -5
```

The self link (`<atom:link rel="self">`, Atom `<link rel="self">`, JSON `feed_url`) must start with your website's URL.

> A site without a URL in **Settings › Websites** has no absolute item links. Add its address, or pass `?origin=https://www.example.com` from the website.

## Autodiscovery

Browsers and feed readers find a page's feeds through `<link rel="alternate">` in its head:

```html
<link rel="alternate" type="application/rss+xml" title="Blog post – Main"
      href="https://www.example.com/blog/feed.xml">
```

Separe says which feeds a page advertises:

- the site's feed on every page;
- the type's feed on its items and its archive;
- a term's or an author's own feed on their page.

Ask with the page's path:

```bash
curl -s "https://cms.example.com/p/PROJECT/v1/feeds/production?site=main&path=/blog/hello-world"
```

In Next.js, `separeFeedAlternates` returns the `alternates` of `generateMetadata` ([Next.js: Feeds](frameworks/nextjs.md#feeds)).

## WebSub

[WebSub](https://www.w3.org/TR/websub/) tells subscribers about new items at once, instead of them polling the feed. Set a hub in **Settings › Feeds › Website feeds › Advanced › WebSub**, for example `https://pubsubhubbub.appspot.com/`.

With a hub:

- Every feed names it: `<atom:link rel="hub">` in RSS, `<link rel="hub">` in Atom, `hubs` in JSON Feed and a `Link` header.
- Each publish, unpublish or delete of a document in a feed pings the hub: a `POST` with `hub.mode=publish` and `hub.url` set to the feed's self URL, once per affected feed and format. The pings of a burst of publishes go out together, two seconds after the last.
- The pings go out in the background. They never slow down or fail a write.
- The hub must be a public address. Saving another one answers `400 private_address`.
- A failed ping is recorded in the activity log (`feeds.websub_failed`). The same place shows the pings sent and failed, and the last error.

Only feeds of public datasets are pinged. Clear the hub to stop.

## Several sites

Each site of the project (**Settings › Websites**) has its own feeds, with its own URL. Change one site in **Settings › Feeds › Website feeds › Advanced › Where feeds are served › Per site**:

- **Feeds**: off, the site has no feeds.
- **The select next to it** (**As above**, **The website** or **Separe**): where this site's feeds are served. **As above** follows the project's choice.
- **Customize**: the site's own feed title and description, and which types have a feed on that site. A type set to **As above** follows the switch under **Feeds per type**. A locked or private type stays off.

Over the API and MCP, `sites` holds the same overrides. A site's `types` also take `limit`, `fullContent`, `title` and `description`:

```json
{
  "sites": [
    { "site": "blog", "title": "Separe Journal", "types": { "post": { "fullContent": true } } }
  ]
}
```

## Custom feeds

A custom feed exports one document type in a format you define: XML, JSON or CSV. You name every element, key or column and map it to a field of the type. Use it for partner and syndication feeds, data exports, product catalogues and spreadsheets.

Custom feeds follow the rules of this page: `options.feed: false` on a type locks them, private types never have one, and [where feeds are served](#serve-the-feeds-on-your-website), [caching](#caching) and [WebSub](#websub) work the same.

### Create a custom feed

1. Open **Settings › Feeds › Custom feeds** and select **New custom feed**.
2. Give it a name, for example `products`. The name is the file name: `/feeds/products.csv`.
3. Pick the type and the formats.
4. Add a field per element or column. Pick the path from the list, for example `price.amount`. The preview shows the first items as you go.
5. Select **Create feed**. The list shows its URLs with copy buttons.

Separe serves the feed on its own route too:

```bash
curl -s "https://cms.example.com/p/PROJECT/v1/feeds/production/custom/products.csv?site=main"
```

### Define the fields

A feed has a name, a type and a list of fields. Each field has a `name` and a `path`:

```json
{
  "custom": {
    "products": {
      "type": "product",
      "title": "Product catalogue",
      "formats": ["xml", "csv"],
      "xml": { "root": "products", "item": "product" },
      "fields": [
        { "name": "@id", "path": "_id" },
        { "name": "title", "path": "title" },
        { "name": "price", "path": "price.amount" },
        { "name": "currency", "path": "price.currency" },
        { "name": "category", "path": "category" },
        { "name": "images/image", "path": "gallery[]" },
        { "name": "link", "path": "_url" },
        { "name": "brand", "value": "Acme" }
      ]
    }
  }
}
```

A field takes either a `path` or a fixed `value` (text that every item repeats).

**`html: true`** gives a Portable Text field as sanitized HTML. Without it, Portable Text is plain text.

### Field paths

A path names a field of the type. Separe checks it against the schema when you save, and says which fields exist when one does not.

- **`title`**: a field. A localized field gives its value in the feed's language.
- **`price.amount`**: a field of an object. It also reads an image's own fields (`mainImage.alt`), a geopoint's `lat` and `lng`, and `slug.current`.
- **`gallery[]`**: every member of a list. `[]` is required on a list.
- **`gallery[].caption`**: a field of every member.
- **`author`**: a reference gives the referenced document's title (or name).
- **`author->name`**: a field of the referenced document.
- **`categories[]->slug.current`**: a field of every referenced document.

What a value becomes:

- An image or a file gives its absolute public URL.
- Portable Text gives its plain text, or HTML with `html: true`.
- A slug gives its text.
- Any other object gives its JSON (in JSON: the object itself).

Built-ins of the item:

- **`_id`**: the document id.
- **`_type`**: the document type.
- **`_url`**: the document's website URL, absolute. Empty when the type has no permalink.
- **`_published`**: the published date (RFC 3339): the type's published date field, else when the document was created.
- **`_updated`**: the last change (RFC 3339).
- **`_lang`**: the language of the feed.
- **`_createdAt`**, **`_updatedAt`**: when the document was created and last saved.
- **`_authors`**: the authors' names, lead author first: the [byline](content-modeling/fields.md#authors-and-bylines)'s people with the role `author`, else the author field. Several values, like `[]` (a JSON array, `|` in a CSV cell).

After `->`, the referenced document's `_id`, `_type`, `_url`, `_createdAt` and `_updatedAt` work too: `author->_url`.

Paths never reach private content. A path into a private type is refused, and a private document behind a reference leaves the value empty.

### Names: elements, keys and columns

The `name` of a field is the element in XML, the key in JSON and the column header in CSV.

- **`a/b`** nests: `<a><b>…</b></a>` in XML, `{ "a": { "b": … } }` in JSON.
- **`@x`** is an XML attribute of the item element. **`a/@x`** is an attribute of `<a>`. In JSON it is the key `x`.
- **A prefix** such as `g:price` needs its namespace in `xml.namespaces`.

Each name is used once. To repeat an element, use a list path: `images/image` with `gallery[]` gives one `<image>` per picture inside one `<images>`.

Names are checked for every format the feed serves:

- XML names start with a letter or `_`. Spaces are not allowed.
- In XML, an element holds a value or child elements, not both. Attributes go with either: `price` and `price/@currency` give `<price currency="EUR">10</price>`.
- In JSON, a key is a value or an object, not both. `price` and `price/@currency` give the same key twice, so leave JSON out of that feed, or name them `price/amount` and `price/currency`.
- CSV headers may have spaces: `Product name`.

### The formats

**XML** (`application/xml`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<products>
  <product id="p1">
    <title>Hammer</title>
    <price>12.5</price>
  </product>
</products>
```

- `xml.root` and `xml.item` name the root and item elements (default `items` and `item`).
- `xml.namespaces` declares prefixes: `{ "g": "http://base.google.com/ns/1.0" }`. The key `""` sets the default namespace.
- `xml.attributes` adds attributes to the root element: `{ "version": "2.0" }`.
- An empty value leaves its element out.
- Text is escaped (no CDATA). Characters XML 1.0 does not allow are removed.

**JSON** (`application/json`): an array of objects with the same names. A list path gives an array, and an empty value is `null`.

```json
[
  {
    "id": "p1",
    "title": "Hammer",
    "price": 12.5,
    "images": { "image": ["https://…/a.jpg"] }
  }
]
```

**CSV** (`text/csv`): RFC 4180 in UTF-8, with a header row and CRLF line ends.

- `csv.delimiter` is `,` (default), `;` or a tab (`"\t"`).
- A list path gives one cell, its values joined by `csv.listSeparator` (default `|`).
- `csv.bom: true` starts the file with a byte order mark, which some spreadsheet apps need to read UTF-8.
- A cell with the delimiter, a quote or a line break is quoted, and its quotes are doubled.

**Formula injection.** A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe (`'=SUM(A1)`). Spreadsheet apps then show it as text instead of running it as a formula. Numbers are written as they are, so `-3` stays a number.

### Which items a custom feed has

- The published documents of the type, newest published first.
- Up to `limit` items: 1 to 10,000, default 1,000.
- Private documents never appear.
- A type with a document per language: the documents of the feed's language.
- A type that belongs to sites: the documents of the feed's site.

### URLs of custom feeds

Each site and language has its own copy of every custom feed.

On the website, a feed lives at `/feeds/<name>.<ext>` under the language's prefix or domain:

- `/feeds/products.xml`
- `/de/feeds/products.csv` (strategy `prefix-except-default`)

On Separe:

```text
/p/PROJECT/v1/feeds/<dataset>/custom/<name>.<xml|json|csv>?site=<site>&lang=<language>
```

**Serve them on the website** like the other feeds ([Serve the feeds on your website](#serve-the-feeds-on-your-website)). Separe's route `…/feeds/<dataset>/at/<website path>` finds custom feeds too. Add a rewrite for `/feeds/`:

```json
{
  "rewrites": [
    {
      "source": "/feeds/:file",
      "destination": "https://cms.example.com/p/PROJECT/v1/feeds/production/at/feeds/:file?site=main"
    }
  ]
}
```

In Next.js, rewrite `/feeds/:name.:ext(xml|json|csv)` to the same route handler as the other feeds ([Next.js: Feeds](frameworks/nextjs.md#feeds)).

**Settings › Feeds › Website feeds › Advanced › Where feeds are served** applies here too: with **Separe**, the self links (the `Link` header and the WebSub topics) point at Separe's route.

### Custom feeds in the schema

`options.customFeeds` on a document type defines feeds in code:

```ts
defineType({
  name: 'product', type: 'document',
  options: {
    customFeeds: [{
      name: 'products',
      formats: ['xml', 'csv'],
      xml: { root: 'products', item: 'product' },
      fields: [
        { name: '@id', path: '_id' },
        { name: 'title', path: 'title' },
        { name: 'price', path: 'price.amount' },
      ],
    }],
  },
  fields: [/* … */],
})
```

- A feed of the schema is on until the settings switch it off. Add `enabled: false` to define it switched off.
- Its `fields`, `xml` and `csv` are the schema's alone. **Settings › Feeds** shows them read-only, marked **Set in code**.
- The settings can change its `enabled`, `title`, `description`, `limit` and `formats`.
- Names are unique in the project. Meta-validation checks every path and name when you deploy the schema.

Two things no setting changes:

- `options.feed: false` on the type locks every feed of the type, the custom ones too (`409 feed_locked`).
- Private types never have a feed: the schema refuses `options.customFeeds` on them, and the API and MCP answer `409 feed_private_type`.

### Custom feeds per site

Each site has the project's custom feeds. Switch one off for a site, or give it another title or limit there:

```json
{ "sites": [{ "site": "blog", "custom": { "products": { "enabled": false } } }] }
```

In the Studio, the feed's dialog has a switch per site when the project has several. A site whose feeds are off (`sites[].enabled: false`) has no custom feeds either.

### Preview before you save

A `PATCH` of the feed settings with `dryRun: true` saves nothing:

```bash
curl -s -X PATCH "https://cms.example.com/v1/projects/PROJECT/feeds" \
  -H "Authorization: Bearer $SEPARE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "dryRun": true,
    "custom": {
      "products": {
        "type": "product",
        "fields": [{ "name": "title", "path": "title" }]
      }
    }
  }'
```

The answer has `customPreview`, one entry for each custom feed in the change:

```text
customPreview: [{
  name, site, lang, enabled, total, shown,
  items: [<the first 5 items as JSON>],
  bodies: { xml, json, csv },
  problems
}]
```

The Studio's live preview is the same dry run.

## Caching

Feeds are computed once per change and served from memory:

- Each feed is rendered once per format and kept until the content, the URL settings, the schema or the feed settings change.
- Responses of public datasets carry `Cache-Control: public` (from the project's cache settings), an `ETag` and a `Last-Modified` date, and answer `304` to `If-None-Match` and `If-Modified-Since`.
- `Cache-Tag` and `Surrogate-Key` hold `separe:<projectId>:feeds`, the dataset tag and the item types, so a CDN purge on publish refreshes them ([Purge on publish](../self-hosting/performance-and-caching.md#purge-on-publish)).
- The RSS `ttl` is the project's `max-age` in minutes.

A private dataset needs a token with `content:read`. Its answers are `Cache-Control: private, no-store`.

For [custom feeds](#custom-feeds):

- Each format is built once per change and kept in memory, apart from the other feeds.
- `Last-Modified` is the newest item's change.
- With a WebSub hub, a publish of a document of the type pings each custom feed of the type.

A 10,000-document dataset builds a 5,500-item feed in 40 to 60 ms per format, and serves it from memory at about 1,900 requests a second ([Benchmarks](../reference/benchmarks.md#custom-feeds)).

## Agents

Agents read and change the feed settings with the generic settings tools:

```json
{ "name": "get_settings", "arguments": { "section": "feeds" } }
```

```json
{
  "name": "update_settings",
  "arguments": {
    "section": "feeds",
    "value": { "types": { "post": { "enabled": true, "fullContent": true } }, "terms": true },
    "dryRun": true
  }
}
```

Reading returns every type with its state (`enabled`, `source`, `unavailable` and `reason`), each site's feed URLs and the WebSub stats. The feeds themselves are public routes ([HTTP API: Feeds](../reference/http-api/sites-and-localization.md#feeds)).

Custom feeds are the key `custom`:

```json
{
  "name": "update_settings",
  "arguments": {
    "section": "feeds",
    "value": {
      "custom": {
        "products": {
          "type": "product",
          "formats": ["csv"],
          "fields": [
            { "name": "sku", "path": "sku" },
            { "name": "price", "path": "price.amount" }
          ]
        }
      }
    },
    "dryRun": true
  }
}
```

- Dry-run first: the answer has `customPreview`.
- An unknown path is `400 invalid_feed_settings`. `details.field` names the field and the hint lists the type's paths.
- Reading (`get_settings { section: "feeds" }`) returns `customFeeds`: every feed with its state, its problems and its URLs per site and language, and every type with the paths it offers.

## Settings reference

`settings.feeds` of the project. Members read it and admins change it. `null` clears a key.

```http
GET   /v1/projects/:projectId/feeds
PATCH /v1/projects/:projectId/feeds
```

- **`types`**: `{ "<type>": { enabled, limit, fullContent, title, description } }`, per type.
- **`formats`**: the formats served, `["rss", "atom", "json"]` (default all three).
- **`limit`**: items per feed, 1 to 100 (default 20).
- **`fullContent`**: the full text by default (default `false`).
- **`title`**, **`description`**: the site-wide feed's (default: the site's name).
- **`siteFeed`**: the site-wide feed (default `true`).
- **`terms`**: a feed per taxonomy term (default `false`).
- **`authors`**: a feed per author (default `false`).
- **`hub`**: the WebSub hub URL (default none).
- **`servedFrom`**: `website` (default) or `separe`.
- **`sites`**: `[{ site, enabled, servedFrom, title, description, types, custom }]`, per site. The list replaces the stored one.
- **`custom`**: the custom feeds, `{ "<name>": { type, fields, formats, … } }` (below).

### Settings of a custom feed

`settings.feeds.custom` of the project, one entry per feed name. `null` removes a feed.

- **`type`**: the document type (required for a feed of the settings).
- **`fields`**: `[{ name, path | value, html? }]`, 1 to 100.
- **`formats`**: `["xml", "json", "csv"]` (default all three).
- **`title`**, **`description`**: shown in the Studio and the listing (default: the name).
- **`limit`**: items, 1 to 10,000 (default 1,000).
- **`enabled`**: `false` switches the feed off.
- **`xml`**: `{ root, item, namespaces, attributes }`.
- **`csv`**: `{ delimiter, listSeparator, bom }`.

`settings.feeds.sites[].custom`: `{ "<name>": { enabled, title, description, limit } }` per site.

A name is lowercase letters, digits and hyphens, up to 64 characters. A project has at most 50 custom feeds.

## Standards

- **RSS 2.0**
  - The channel: `<atom:link rel="self">` and `rel="hub"`, `language` (the language's BCP 47 tag), `lastBuildDate` and `pubDate` in RFC 822, `ttl` and `generator`.
  - Items: `guid isPermaLink="false"`, `description` (the summary), `content:encoded` (the full text), `dc:creator` per author, `category` with the term's page as `domain`, and the image as `media:content` with its type, size and dimensions.
- **Atom 1.0** (RFC 4287)
  - The feed: `id`, `updated`, the links `self`, `alternate` and `hub`, and the feed's author. Entries without an author inherit it.
  - Entries: `id`, `published`, `updated`, `summary`, `content` (`type="html"`), `category` and the image as an `enclosure` link.
- **JSON Feed 1.1**
  - The feed: `feed_url`, `home_page_url`, `language` and `hubs`.
  - Items: `id`, `url`, `summary`, `content_html` (or `content_text` with the summary), `image`, `date_published`, `date_modified`, `authors` and `tags`.
- **Ids are stable.** They do not change when a slug, the website's domain or the CMS's address changes, so readers never show an item twice.
  - An item's id (`guid`, Atom `id`, JSON `id`). A type with document-level translations (`i18n: "document"`) leaves `:<language>` out, because each translation is a document of its own:

    ```text
    urn:separe:<projectId>:<documentId>:<language>
    ```

  - A feed's id:

    ```text
    urn:separe:<projectId>:feed:<site>:<language>:<scope>
    ```
- **XML** is escaped as text, never in CDATA, and characters XML 1.0 does not allow are removed.

## Errors

- **`404 module_disabled`**: the Feeds module is off for the instance, the organization or the project.
- **`404 feed_not_found`**: no feed at that path or for that scope (the type is off, terms or authors are off, the format is off), or no custom feed of that name on the site or in that language. The hint lists what is on.
- **`400 invalid_feed_settings`**: a setting has the wrong shape, a path or a name of a custom feed does not fit the schema or the format, or a change touches what the schema sets. `details.field` names it.
- **`409 feed_locked`**: the schema turns the type's feed off (`options.feed: false`).
- **`409 feed_private_type`**: the type is private.
- **`409 feed_no_urls`**: the type has no permalink, so its items would have no links.
- **`400 private_address`**: the WebSub hub resolves to a private address.
- **`401 unauthorized`**: a feed of a private dataset without a token.
