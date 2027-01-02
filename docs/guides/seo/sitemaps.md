---
updated: 2027-01-02
---

# SEO: sitemaps and robots.txt

The sitemaps and robots.txt of each website: what is in the sitemap, where it is served, its settings per site, robots.txt rules and the Google News sitemap.

The guide, with the site defaults, the `seo` field and the content analysis, is [SEO](../seo.md).

**On this page**

- [Sitemap](#sitemap)
- [robots.txt](#robotstxt)
- [Google News sitemap](#google-news-sitemap)

## Sitemap

The core sitemap endpoints serve every page of the route index:

- **XML**: a `<urlset>` with `hreflang` alternates (and `x-default`), `lastmod`, `changefreq`, `priority` and `<image:image>`. Above the page size, it is a `<sitemapindex>` of its files.

  ```http
  GET /p/:pid/v1/routes/:dataset/sitemap.xml?site=&host=&page=&base=
  ```

- **JSON**: one file in Next's `MetadataRoute.Sitemap` shape, with `images`. `page` picks the file; without it you get the first. The `Separe-Sitemap-Pages` header says how many files there are.

  ```http
  GET /p/:pid/v1/routes/:dataset/sitemap?site=&host=&page=
  ```

- **The files**: how many there are, their URLs and their `lastmod`. It is public like the sitemap, so `generateSitemaps` needs no token.

  ```http
  GET /p/:pid/v1/routes/:dataset/sitemap/pages?site=&host=&base=
  ```

- A `page` past the last answers `404 not_found`.

What the core lists, with or without the SEO plugin:

- every published page with a URL: documents, archives (`/blog`) and the [app-defined routes](../urls-and-routing.md#3b-app-defined-routes-pathnames) of `pathnames` without parameters;
- **the homepage**: each language root of the site (`/`, `/de`), when no front page document already has that URL. A site whose homepage is not a document still lists it, and a front page document is never listed twice. A root gets the same `hreflang` alternates as other pages, and no `lastmod` of its own (a wrong date is worse than none).

The SEO plugin applies the **SEO › Sitemap** settings to all three, through the plugin `sitemap` hook ([plugins guide](../../reference/plugin-api/routes-and-tools.md#sitemap)):

- **Types**: only the types SEO applies to ([Which types get SEO](../seo.md#which-types-get-seo)). The pages and archive of any other type are left out.
- **Types left out**: the switch **In the sitemap** of a type in **Settings › Languages & URLs** (`permalinks.<type>.sitemap.include: false` of the project's `i18n`). The type keeps its URLs and its SEO.
- **Per type**: `sitemap.types: [{ type, priority, changefreq }]`, the table on the tool page's **Sitemap** tab. A stored `exclude: true` leaves the type out too: **Settings › Languages & URLs** then says **left out by the SEO settings**, and **Move here** turns the rule into its own switch. The type's `options.seo.sitemap` in the schema wins, and the table shows it locked.
- **Documents left out**: `seo.noIndex` (also adds robots `noindex`), `seo.excludeFromSitemap`, or a `seo.canonical` that points to another URL.
- **Content types left out**: `types[].noIndex` (the type's pages) and `types[].noIndexArchive` (its archive) in the [site defaults](../seo.md#site-defaults-and-the-homepage). A homepage stays.
- **App routes added**: each plain path of `pages[]` that no document, archive, root or `pathnames` route owns (`/search`), in every language of the site under its language root (`/search`, `/de/search`), with `hreflang` alternates. A route with parameters (`/shop/{id}`) cannot be listed. `pathnames` routes are in the core sitemap already.
- **App routes left out**: `pages[].noIndex` in the site defaults ([App routes](../seo.md#app-routes)).
- **`lastmod`**: the published document's `_updatedAt`. An archive (`/blog`) gets the newest `lastmod` of the listed documents of its type and language. A language root without a front page, and a plain path of `pages[]`, get the `_updatedAt` of the site settings document, since their title and description come from it. Without site defaults they have none. Each file of an index gets the newest `lastmod` of its URLs.
- **`changefreq` and `priority`**: Google ignores both. Other search engines may read them, so they stay.
- **Image entries**: every image of the page, in fields and Portable Text. On by default (`sitemap.images`). `robots.noImageIndex` drops them.
- **Paging**: `sitemap.pageSize` (default 10,000, at most 50,000). A file is also split before it passes 50 MB, the sitemaps.org limit. Above one file, `sitemap.xml` is an index.
- **Served from**: `sitemap.servedFrom`, `website` (default) or `separe` ([below](#where-the-sitemap-is-served)).
- **Multisite**: `?site=<id>` gives one sitemap per site, with URLs from that site's origin. Each site can have its own sitemap settings ([below](#sitemap-settings-per-site)).
- **Language domains**: with a language on its own domain (`routing.domains`), pass the request's host. `?host=example.de` lists only the URLs on `example.de`. Their `hreflang` alternates still point at every language. A host that is not one of the site's is ignored.

Core always leaves out private types, private documents, fallback pages, previous paths, disabled languages, and types outside a custom role's read scope. When a translation is left out, the other languages drop it from their `hreflang` alternates.

The per-type keys of the routing settings (`permalinks.<type>.sitemap`) apply too. SEO settings win.

After a publish, the next request builds the sitemap again. It reads only the pages that changed, in short steps, so a large site answers other requests meanwhile.

**Caching:** Separe computes a sitemap once per change. Every file of the index, the JSON form and the file list read that one result. Publishing new content, or changing the routing, the schema, the redirects or the plugin settings, computes it again.

### Where the sitemap is served

Search engines read `/sitemap.xml` on your website. The URLs inside the sitemap are always the website's. Who serves the file is a setting: **SEO › Sitemap › Served from** (`sitemap.servedFrom`), per site like the other sitemap settings.

**The website (default).** Use it when the website can answer `/sitemap.xml` itself.

- The website renders the sitemap with the SDK helpers ([Next.js](nextjs.md#metadata-and-nextjs)), or forwards `/sitemap.xml` to Separe with a rewrite (below).
- The index points at the website: `<site URL>/sitemap.xml?page=n`. Pass `?base=` when your files live elsewhere, for example `?base=/sitemap` for Next's `/sitemap/<n>.xml`.
- robots.txt lists `<site URL>/sitemap.xml`.

**Separe.** Use it when you cannot add a route or a rewrite to the website, such as a static host without rewrites.

- The index points at Separe's route: `<CMS URL>/p/<project>/v1/routes/<dataset>/sitemap.xml?site=<id>&page=n`.
- robots.txt lists Separe's URL in its `Sitemap:` line, unless you set `robots.sitemapUrls`. This is a sitemaps.org cross-submit: the website's robots.txt vouches for a sitemap on another host.
- Google accepts it when the website's robots.txt lists it, or when you verify the CMS host in Search Console too. Submit the URL that `seo_sitemap_check` returns as `submitUrl`.

Set it for every site (a dry run):

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo", "section": "crawling",
    "values": { "sitemap": { "servedFrom": "separe" } },
    "dryRun": true
  }
}
```

Or for one site:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo", "section": "crawling",
    "values": { "sites": [{ "site": "blog", "sitemap": { "servedFrom": "separe" } }] }
  }
}
```

A site entry holds that site's values of every per-site key of the page (`sitemap` and `robots`): send both, or the one you leave out goes back to the project's.

#### Rewrites to Separe

With **Served from: The website**, a rewrite is the shortest way to serve the sitemap. Forward `/sitemap.xml` with its query string, so `?page=n` reaches Separe. Replace `cms.example.com`, `PROJECT` and `main` with your CMS URL, project id and site id. Add `&host=www.example.com` when a language has its own domain.

**Vercel** (`vercel.json`):

```json
{
  "rewrites": [
    {
      "source": "/sitemap.xml",
      "destination": "https://cms.example.com/p/PROJECT/v1/routes/production/sitemap.xml?site=main"
    }
  ]
}
```

Vercel passes the request's query string on, so `/sitemap.xml?page=2` arrives with `page=2`.

**Netlify** (`_redirects`, a `200` rewrite):

```text
/sitemap.xml  https://cms.example.com/p/PROJECT/v1/routes/production/sitemap.xml?site=main  200
```

Netlify passes the request's query string on to a `200` rewrite. Check `?page=2` once it is deployed (below).

**nginx** (`proxy_pass`):

```nginx
location = /sitemap.xml {
  resolver 1.1.1.1 valid=300s;
  proxy_pass https://cms.example.com/p/PROJECT/v1/routes/production/sitemap.xml?site=main&$args;
  proxy_set_header Host cms.example.com;
  proxy_ssl_server_name on;
}
```

nginx looks up the CMS host when a request comes in, because the target holds variables. That needs a `resolver`: your DNS server, a public one such as `1.1.1.1`, or `127.0.0.11` inside Docker. Without it, nginx answers `502` and logs `no resolver defined`.

**Cloudflare** (a Worker on the route `www.example.com/sitemap.xml`):

```js
export default {
  async fetch(request) {
    const url = new URL(request.url)
    const target = new URL('https://cms.example.com/p/PROJECT/v1/routes/production/sitemap.xml')
    target.searchParams.set('site', 'main')
    target.searchParams.set('host', url.host)
    if (url.searchParams.has('page')) target.searchParams.set('page', url.searchParams.get('page'))
    return fetch(target, { headers: { accept: 'application/xml' } })
  },
}
```

A Cloudflare **Transform rule** (URL rewrite) only changes the path on your own origin. Use the Worker to reach the CMS on another host.

Check the result:

```bash
curl -s https://www.example.com/sitemap.xml | head -5
curl -s "https://www.example.com/sitemap.xml?page=2" | head -5
```

The index's `<loc>`s must start with your website's URL.

### Sitemap settings per site

In a project with [several sites](../multisite.md), each site can change the sitemap settings for itself. The project's settings are the default for every site.

A site can change:

- the types it lists, both ways: leave out a type the project lists, or list a type the project leaves out;
- the priority and change frequency of a type;
- the image entries (`images`);
- the URLs per file (`pageSize`);
- who serves its sitemap (`servedFrom`).

The merge rule:

1. The project's settings are the default.
2. A site's value wins over the project's, key by key. What the site does not set, it inherits.
3. Per-type rules merge by type, also key by key. A site that sets only a type's priority keeps the project's change frequency for it.
4. The schema's `options.seo.sitemap` wins over both, and shows locked (**Set in code**).

Which types get SEO at all is one list for the project ([Which types get SEO](../seo.md#which-types-get-seo)). A site cannot list a type that has no SEO, or one that **Settings › Languages & URLs** leaves out. It can leave out more types: the switch per type in the site's scope does that for this site only.

**In the Studio:** open **SEO › Audit › Sitemap** and pick a scope under **Settings for**:

- **All sites (default)** edits the project's settings.
- A site shows the settings in effect for it. The ones it sets itself carry a badge with its name and a reset button that goes back to the setting of all sites. **Use all sites' settings** removes all of them.

Admins can change the settings; everyone else sees them. The preview below shows the sitemap of the site you picked, after you save. The same values are in **Settings › Modules & plugins › SEO › Configure › Sitemap and robots.txt**, under **Per website**. Single-site projects have no site picker.

**Stored as:** the site's entry of the `sites` option, with only what differs from the project:

```json
{
  "sitemap": { "types": [{ "type": "post", "priority": 0.5, "changefreq": "weekly" }] },
  "sites": [
    {
      "site": "blog",
      "sitemap": {
        "pageSize": 5000,
        "types": [{ "type": "post", "priority": 0.9 }, { "type": "page", "exclude": true }]
      }
    }
  ]
}
```

Here the blog lists posts at priority 0.9 and `weekly` (inherited), leaves out pages, and splits its sitemap at 5,000 URLs. Every other site lists posts at 0.5.

**For agents:** `update_plugin_settings` on the `crawling` page with a `sites` entry sets one site's values. The entry holds the site's `sitemap` and `robots`; a key left out goes back to the project's:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo", "section": "crawling",
    "values": {
      "sites": [{ "site": "blog", "sitemap": { "types": [{ "type": "page", "exclude": true }] } }]
    },
    "dryRun": true, "confirm": true
  }
}
```

`seo_sitemap_check { site }` returns `settings`: the values in effect for that site and `overridden`, the keys the site sets itself (`images`, `pageSize`, `servedFrom`, `types.<type>.<key>`).

**Caching:** a sitemap's ETag covers the project's settings and that site's own values only. A change to one site's values gives that site's sitemap a new ETag; the other sites keep answering `304 Not Modified`.

### Preview and validation

Three places show the same sitemap preview: the tool page's **Sitemap** tab, the MCP tool `seo_sitemap_check`, and this route:

```http
GET /plugins/seo/:pid/sitemap/check?site=
```

It lists:

- **who serves it** (`servedFrom`) and **the URL to submit** to search engines (`submitUrl`): `<site URL>/sitemap.xml`, or Separe's route when Separe serves it;
- **the sitemap files** (`files[]`): one per site, with the one picked with `?site=` marked `current`. Each has its `servedFrom`, its public `url`, the `cmsUrl` route that renders it, the URL count `urls`, `pages` (with that site's page size), and the `pageUrls` of a sitemap index (the index's `<loc>`s);
- **the settings in effect** (`settings`): `images`, `pageSize` and the per-type rules for the site, and `overridden`, the keys the site sets itself. Without `?site=`, the first site's, like `sitemap.xml` without `?site=`;
- **the URLs**;
- **the documents left out**, with the reason:
  - `seo_off`: SEO does not apply to the type;
  - `type_excluded`: the type's sitemap rule leaves it out;
  - `noindex`, `excluded` or `canonical_elsewhere`: the document's own settings;
  - `type_noindex`: the site defaults hide the content type from search engines;
- **warnings**:
  - `noindex_linked`: a noindex page that other pages still link to (references and internal links);
  - `canonical_mismatch`: a canonical URL that is not in the sitemap (noindex, missing or on another site);
  - `canonical_relative`: a canonical that is not absolute;
  - `canonical_elsewhere` (severity `info`): a page left out because its canonical names another listed URL.

**Next.js:** see [`app/sitemap.ts`](nextjs.md#metadata-and-nextjs). Without the plugin, or with it turned off, the endpoints serve the plain route index.

## robots.txt

Two routes serve the robots rules of a site: as JSON in Next's `MetadataRoute.Robots` shape, and as text.

```http
GET /plugins/seo/:pid/robots?site=&host=
GET /plugins/seo/:pid/robots.txt?site=&host=
```

The text form:

```text
User-agent: *
Allow: /
Disallow: /search

Sitemap: https://www.example.com/sitemap.xml
```

- `robots.disallow` and `robots.rules` (extra `{ userAgent, allow, disallow }` groups) come from the settings.
- The `Sitemap:` lines point at `<site URL>/sitemap.xml` for the site (**Settings › Websites**), or at `robots.sitemapUrls`.
- With news types set, a line for the [Google News sitemap](#google-news-sitemap) follows: `<site URL>/news-sitemap.xml`, or Separe's route when Separe serves the sitemap. `robots.sitemapUrls` replaces both.
- `robots.blockAll` (or a site's `robots.blockAll`) answers `Disallow: /` without a sitemap, for staging sites.

Both routes are public for public datasets, like the core route resolver. They send `Cache-Control: public` to anonymous callers.

### AI crawlers

Rules for AI crawlers (GPTBot, ClaudeBot, OAI-SearchBot, …) come from the policy of [AI visibility](../geo.md#ai-crawlers-and-robotstxt). Do not repeat them in `robots.rules`.

- Both routes write one robots.txt: first the `*` group and the sitemap lines, then the AI crawler groups while AI visibility is on. A group for the same user agents is kept once.
- `?only=ai` returns the AI crawler groups alone, for a website that writes the rest itself.
- With Search off, the routes return the AI crawler groups.
- A change to the policy changes the route's ETag.
- A site that blocks every crawler (`blockAll`) gets no AI groups.

## Google News sitemap

A news publisher lists its recent articles in a news sitemap, so Google News finds them fast. It is off until a site lists its news types.

**Turn it on** in **Settings › Modules & plugins › SEO › Configure › Structured data › Google News**:

- **News types**: the document types whose pages are news articles, such as `post`.
- **Publication name**: exactly as Google News shows it. Empty: the site name of the [site defaults](../seo.md#site-defaults-and-the-homepage), per language.

As an agent (admin):

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo", "section": "structured",
    "values": { "news": { "types": ["post"], "publicationName": "Coffee Times" } },
    "dryRun": true, "confirm": true
  }
}
```

In a project with [several sites](../multisite.md), a site sets its own in `sites`:

```json
{ "sites": [{ "site": "de", "news": { "publicationName": "Kaffeezeit" } }] }
```

**What it lists:**

- the published pages of the news types, published in the last two days (the type's `options.dates.published`, else `publishedAt`);
- each language URL the [sitemap](#sitemap) lists, with the language as Google wants it (`en`, `de`, `zh-cn`, `zh-tw`);
- newest first, at most 1,000 URLs;
- each with `news:publication` (name and language), `news:publication_date` and `news:title`.

Pages the sitemap leaves out (noindex, left out of the sitemap, canonical elsewhere) are left out here too. Private types are never listed, and a private type cannot be a news type.

```xml
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url>
    <loc>https://www.example.com/blog/roasters-agree-on-a-fair-price</loc>
    <news:news>
      <news:publication>
        <news:name>Coffee Times</news:name>
        <news:language>en</news:language>
      </news:publication>
      <news:publication_date>2026-12-03T06:00:00.000Z</news:publication_date>
      <news:title>Roasters agree on a fair price</news:title>
    </news:news>
  </url>
</urlset>
```

**Where it is served:**

- Separe: as XML and as JSON. Both are public and list published content only.

  ```http
  GET /plugins/seo/:pid/news-sitemap.xml?site=&lang=
  GET /plugins/seo/:pid/news-sitemap?site=&lang=
  ```

- The website: `<site URL>/news-sitemap.xml`, with the Next.js helper:

  ```ts
  // app/news-sitemap.xml/route.ts
  import { seo } from '@/lib/seo'

  export async function GET() {
    const xml = await seo.newsSitemap()
    if (!xml) return new Response('Not found', { status: 404 })
    return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } })
  }
  ```

robots.txt lists it. Submit it once in Google Search Console: Google reads it again as it changes. The answer's ETag changes every hour too, as articles leave the two-day window.

**Check it:** `seo_sitemap_check { site }` returns `news`: the types, the publication name, `submitUrl`, the total and the first 20 URLs. `seo_settings_check` warns about news types SEO does not apply to (`news_type_not_applicable`), unknown ones (`news_unknown_type`), types without a published date (`news_type_without_date`) and a missing publication name (`news_no_publication_name`).
