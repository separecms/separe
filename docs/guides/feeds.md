---
updated: 2026-12-13
---

# Feeds

Give your website RSS, Atom and JSON feeds of its content, for feed readers, aggregators, newsletter tools and other websites. This page shows how to switch feeds on, serve them on your website and tell readers about new items at once. For sitemaps, read [SEO: Sitemap](seo/sitemaps.md#sitemap).

To export a type in a format you define (XML, JSON or CSV with your own elements or columns), read [Custom feeds](custom-feeds.md).

**On this page**

- [Quick start](#quick-start)
- [Which types have a feed](#which-types-have-a-feed)
- [The feeds of a site](#the-feeds-of-a-site)
- [What an item carries](#what-an-item-carries)
- [Custom feeds](#custom-feeds)
- [Serve the feeds on your website](#serve-the-feeds-on-your-website)
- [Autodiscovery](#autodiscovery)
- [WebSub](#websub)
- [Several sites](#several-sites)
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

**In the Studio.** **Settings › Feeds › Feeds per type** has a switch per document type. A switched-on type shows its options:

- **Items**: how many items the feed has, 1 to 100 (default 20).
- **Feed title**: the feed's title (default: the type's title and the site's name).
- **Full text**: items carry the whole text as HTML. Off, they carry the summary.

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

**Formats** turns a format off for every feed.

**Languages.** A feed is in one language. The language's prefix rules apply: `/de/feed.xml`, `/de/blog/feed.xml` with the strategy `prefix-except-default`, or the feed on the language's own domain. A feed lists only the items that exist in its language. An untranslated item never appears through a language fallback.

## What an item carries

Every item has a title, a link, the published and modified dates, its authors, its categories, its image and its summary. A full-text feed adds the text as HTML.

Separe reads them from the type's fields. These are the defaults:

- **Title**: `title`, `name` or `heading`.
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

## Custom feeds

A custom feed exports one document type as XML, JSON or CSV, with the elements or columns you name. Each takes its value from a field path such as `price.amount`, `gallery[]` or `author->name`. Use it for partner feeds, data exports, catalogues and spreadsheets.

- Define one in **Settings › Feeds › Custom feeds**, over the API (`custom` in the settings) or in the schema (`options.customFeeds`).
- It lives at `/feeds/<name>.xml`, `.json` or `.csv` on the website, under the language's prefix.
- It follows the rules of this page: `options.feed: false` locks it, private types never have one, and the caching and WebSub work the same.

The whole guide: [Custom feeds](custom-feeds.md).

## Serve the feeds on your website

Readers subscribe to `https://www.example.com/feed.xml`. **Settings › Feeds › Where feeds are served** decides which address the feeds name as their own (the self links and the WebSub topics):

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

[WebSub](https://www.w3.org/TR/websub/) tells subscribers about new items at once, instead of them polling the feed. Set a hub in **Settings › Feeds › WebSub**, for example `https://pubsubhubbub.appspot.com/`.

With a hub:

- Every feed names it: `<atom:link rel="hub">` in RSS, `<link rel="hub">` in Atom, `hubs` in JSON Feed and a `Link` header.
- Each publish, unpublish or delete of a document in a feed pings the hub: a `POST` with `hub.mode=publish` and `hub.url` set to the feed's self URL, once per affected feed and format. The pings of a burst of publishes go out together, two seconds after the last.
- The pings go out in the background. They never slow down or fail a write.
- The hub must be a public address. Saving another one answers `400 private_address`.
- A failed ping is recorded in the activity log (`feeds.websub_failed`). **Settings › Feeds › WebSub** shows the pings sent and failed, and the last error.

Only feeds of public datasets are pinged. Clear the hub to stop.

## Several sites

Each site of the project (**Settings › Websites**) has its own feeds, with its own URL. Change one site in **Settings › Feeds › Where feeds are served › Per site**:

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

## Caching

Feeds are computed once per change and served from memory:

- Each feed is rendered once per format and kept until the content, the URL settings, the schema or the feed settings change.
- Responses of public datasets carry `Cache-Control: public` (from the project's cache settings), an `ETag` and a `Last-Modified` date, and answer `304` to `If-None-Match` and `If-Modified-Since`.
- `Cache-Tag` and `Surrogate-Key` hold `separe:<projectId>:feeds`, the dataset tag and the item types, so a CDN purge on publish refreshes them ([Purge on publish](../self-hosting/performance-and-caching.md#purge-on-publish)).
- The RSS `ttl` is the project's `max-age` in minutes.

A private dataset needs a token with `content:read`. Its answers are `Cache-Control: private, no-store`.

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
- **`custom`**: the custom feeds, `{ "<name>": { type, fields, formats, … } }` ([Custom feeds: Settings reference](custom-feeds.md#settings-reference)).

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
- **`404 feed_not_found`**: no feed at that path or for that scope (the type is off, terms or authors are off, the format is off). The hint lists what is on.
- **`400 invalid_feed_settings`**: a setting has the wrong shape. `details.field` names it.
- **`409 feed_locked`**: the schema turns the type's feed off (`options.feed: false`).
- **`409 feed_private_type`**: the type is private.
- **`409 feed_no_urls`**: the type has no permalink, so its items would have no links.
- **`400 private_address`**: the WebSub hub resolves to a private address.
- **`401 unauthorized`**: a feed of a private dataset without a token.
