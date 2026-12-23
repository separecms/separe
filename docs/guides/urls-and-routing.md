---
updated: 2026-12-23
---

# URLs and routing

Separe decides what every URL of your website looks like, in every language. Your website then asks Separe **"what is at this path?"** instead of rebuilding the rules in code. Read this guide when you set up the URLs of a site, add a language or move content to new URLs.

In the Studio: [Translate content](../manual/translate.md).

For translating the content itself, read [Localization](localization.md). For several websites in one project, read [Multisite](multisite.md).

**On this page**

- [How it works](#how-it-works)
- [1. Languages](#1-languages)
- [2. URL structure](#2-url-structure)
- [3. Permalinks](#3-permalinks)
- [3b. App-defined routes (pathnames)](#3b-app-defined-routes-pathnames)
- [4. Unique URLs and redirects](#4-unique-urls-and-redirects)
- [5. Untranslated content](#5-untranslated-content)
- [6. Resolving URLs](#6-resolving-urls)
- [7. Internal links: `separe::url()`](#7-internal-links-separeurl)
- [8. Sitemaps and hreflang](#8-sitemaps-and-hreflang)
- [9. Next.js](#9-nextjs)
- [10. The Studio](#10-the-studio)
- [11. Agents](#11-agents)
- [Reference](#reference)
- [Limits](#limits)

## How it works

Separe handles language prefixes or a domain per language, translated slugs, translated bases (`/blog` ↔ `/artikel`), hierarchical page paths and a front page per language root. Four pieces do the work:

- **`settings.i18n`**: the languages, the URL strategy, language domains and one **permalink** per routed type.
- **Permalink engine**: computes every URL from published content. The same code runs on the server and in the Studio's preview.
- **Route index**: all current URLs, kept up to date on every publish, unpublish and delete. A publish recomputes only the URLs it can change ([URLs at scale](../self-hosting/performance-and-caching.md#urls-at-scale)). URLs that disappear are kept as **previous paths** and redirect (308).
- **Resolver API**: `resolve?path=` returns the document, its language, canonical URL, hreflang alternates and language switcher. Or it returns a 308, or a localized 404.

For example, a website with English (default) and German, posts at `/blog/{slug}` (German `/artikel/{slug}`) and nested pages:

| URL | Is |
|---|---|
| `/` | the English front page |
| `/de` | the German front page |
| `/blog/hello-world` | post "Hello world" |
| `/de/artikel/hallo-welt` | its German translation |
| `/about/team` | page "Team", nested under "About" |
| `/en/blog/hello-world` | 308 → `/blog/hello-world` |
| `/blog/old-slug` | 308 → the post's current URL |

## 1. Languages

Open **Settings › Languages & URLs**, or use the API:

1. Send the settings once with `"dryRun": true`:

   ```bash
   curl -X PATCH "$SEPARE/v1/projects/$PROJECT/i18n" \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H 'content-type: application/json' \
     -d '{
     "dryRun": true,
     "i18n": {
       "languages": [
         { "id": "en", "tag": "en-US", "title": "English", "nativeName": "English", "flag": "us", "enabled": true },
         { "id": "de", "tag": "de-DE", "title": "German", "nativeName": "Deutsch", "flag": "de", "enabled": true }
       ],
       "defaultLanguage": "en",
       "fallbacks": { "de": ["en"] },
       "routing": { "strategy": "prefix-except-default", "trailingSlash": "never" },
       "permalinks": {
         "post": { "pattern": "/blog/{slug}", "localized": { "de": "/artikel/{slug}" }, "archive": true },
         "page": { "pattern": "/{path}", "parentField": "parent" }
       },
       "frontPage": "home"
     }
   }'
   ```

   The answer (`{ dryRun, i18n, changes, urlImpact }`) lists the changes and the **URL impact**: how many published URLs change, and conflicts.

2. Send it again without `dryRun`.

How the settings are saved:

- Keys of `i18n` that you leave out keep their current value.
- A key you send replaces its whole value. Send all `permalinks`, not only the changed one.
- Removing a language that content still uses fails with `409 locale_in_use`, unless you add `"force": true`.

### Language fields

- **`id`**: the key in localized fields and `_lang` (`en`, `de`, `pt_BR`). Never rename it once content uses it.
- **`tag`**: the BCP-47 tag used for `hreflang` and `<html lang>`, such as `de-DE` or `pt-BR`.
- **`title`**, **`nativeName`**: the English name (Studio) and the name in the language itself (language switchers).
- **`prefix`**: the URL segment. Default: the id lowercased, with `_` → `-` (`pt_BR` → `pt-br`).
- **`dir`**: `ltr` or `rtl`. Derived from the tag when not set.
- **`flag`**: an ISO 3166-1 country code for a flag icon.
- **`enabled`**: `false` hides the language from URLs, sitemaps and switchers. Editors can still work on it, so you can prepare a language before launch.

The array order is the order editors and switchers show. Array order, the default and fallbacks are the same settings as in [Localization](localization.md): `settings.i18n` is the only place a project's languages are stored.

## 2. URL structure

Pick a `routing.strategy`. Here is what each one gives for an English (default) and a German post:

- **`prefix-except-default`**: English `/blog/hello`, German `/de/artikel/hallo`. `/` is the English front page, and `/en/…` redirects to `/…`.
- **`prefix`**: English `/en/blog/hello`, German `/de/artikel/hallo`. `/` redirects to `/en`, or detects the language (`detectLanguage`, below).
- **`none`**: English `/blog/hello`, German `/artikel/hallo`. `/` is the English front page. Paths must be unique across languages.
- **`query`**: English `/blog/hello`, German `/artikel/hallo?lang=de`. `/` is the English front page and `/?lang=de` the German one. `?lang=en` (the default) redirects to the URL without it.

The language prefix is **never** part of a permalink pattern. The strategy adds it. Switching strategies needs no other change, and the old URLs keep working as redirects.

### Routing options

- **`domains`** (default: none): `{ "de": "https://example.de" }` puts a language on its own domain or subdomain, without a prefix there. Other languages use the strategy on the site URL.
- **`trailingSlash`** (default `never`): `never` or `always`. The other form redirects.
- **`detectLanguage`** (default `false`): with `prefix`, the bare `/` redirects by the `NEXT_LOCALE` cookie, then by `Accept-Language`. Crawlable URLs never redirect by language.
- **`untranslated`** (default `hide`): what a missing translation does. See [5](#5-untranslated-content).
- **`xDefault`** (default `default-language`): the `x-default` hreflang points at the default language, or `none`.
- **`queryParam`** (default `lang`): for strategy `query`, the parameter name (lowercase letters, digits, `_`, `-`). Its value is the language prefix.

**`?lang=` URLs** (strategy `query`) suit apps and sites that cannot nest routes under a language. Each language still has its own URL, so hreflang, sitemaps and the switcher work. Search engines prefer prefixes or domains, though.

**Canonical form.** The canonical URL has the configured trailing slash, lowercase prefixes and literal segments, and no double slashes. Any other spelling of a URL answers 308 with the canonical one.

### Multisite

URLs are per [site](multisite.md). Each site's `url` is its origin. A site can override the languages it serves, its default, its routing options and its front page:

```json
{
  "sites": [
    {
      "id": "blog",
      "i18n": {
        "languages": ["en", "de"],
        "frontPage": "home-blog",
        "routing": { "strategy": "prefix" }
      }
    }
  ]
}
```

The overrides are part of the site. Send the whole site list to the sites route, with a dry run first:

```http
PUT /v1/projects/:pid/sites?dryRun=true
```

- The answer carries `urlImpact` (`changed`, `removed`, `added`, `conflicts`, `samples`) when a site's `url` or `i18n` changes.
- A URL two documents would share answers `409 path_conflict`. Send `"force": true` to save anyway.
- After the save, changed URLs answer 308 with the new ones.

## 3. Permalinks

A type with a permalink is **routed**. Everything else has no URL. A permalink has these fields:

- **`pattern`**: such as `/blog/{slug}`, `/{path}`, `/topics/{slug}`, `/news/{yyyy}/{mm}/{slug}` or `/{category}/{slug}`. Literal segments are lowercase letters, digits and `-`. Singletons can have a fixed pattern like `/contact`.
- **`localized`**: a pattern per language. `{ "de": "/artikel/{slug}" }` translates the base.
- **`slugField`**: default `slug`.
- **`parentField`**: a reference to the same type. Enables `{path}`: the slugs of the parent chain, such as `/about/team`. Max 8 levels. Cycles are reported.
  - A [tree type](knowledge-base.md#the-tree-option) has a built-in `parent`: set `parentField: "parent"`. The demo's pages work this way, and the Studio shows them as a tree.
- **`dateField`**: a `date` or `datetime` field for `{yyyy}`, `{mm}` and `{dd}` (UTC). Default: `publishedAt` when the type has it, else the document's creation date. Changing the date moves the URL, and the old one redirects.
- **`categoryField`**: the array behind `{category}`. It must have a [primary item](../reference/schema/field-types.md#primary-item) (`options.primary`). Default: the type's first such array.
- **`untranslated`**: overrides the routing default for this type.
- **`archive`**: the literal base (`/blog`, `/de/artikel`) resolves as this type's archive page, with its own alternates.
- **`sitemap`**: `{ "include": false }`, `priority`, `changefreq`.

**Translated slugs.**

- *Document-level types* (`"i18n": "document"`): each translation has its own slug. `hello-world` and `hallo-welt` are one group with two URLs.
- *Field-level types*: a localized slug field (`slug.de`) gives one slug per language. A shared slug is used in every language where the document has content, that is, where its title has a value in that language.

**Front page.** `frontPage` is the document served at each language root (`/`, `/de`).

- Its own slug never appears in a URL.
- Its children start at the root: `/team`, not `/home/team`.
- Its title and markup follow the homepage rules of the SEO plugin. Without a meta title it is "site name – tagline", and it carries the WebSite and Organization markup ([SEO: site defaults and the homepage](seo.md#site-defaults-and-the-homepage)).

**Categories in the URL.** `{category}` is the slug of the document's primary category, like WordPress's `%category%`:

```json
"post": { "pattern": "/{category}/{slug}" }
```

- *Hello world* with the primary category News gets `/news/hello-world`.
- The primary item's `slug` is used, in the page's language when it is localized.
- A nested category (a hierarchical taxonomy, with `parent`) adds its parents' slugs: `/technology/web/hello-world`.
- Before a primary is stored, the first category is used. A post without categories gets no URL (`category_missing` in the route problems).
- Changing the primary category, or the category's slug, moves the URL. The old one redirects.

Without `{category}` in the pattern, read the primary category in GROQ, for example for a breadcrumb:

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "category": primaryCategory->{ title, "url": separe::url(_id, $lang) }
}
```

**Taxonomies.** Terms of a [taxonomy](taxonomies.md) are routable like any type. When a term is merged into another, its old URLs redirect to the surviving term. For example:

```json
"topic": { "pattern": "/topics/{slug}", "localized": { "de": "/themen/{slug}" }, "archive": true }
```

**Private types** (`"visibility": "private"`) can never be routed.

## 3b. App-defined routes (pathnames)

Some pages are not documents: a contact form, a search page, a cart. Your app implements them as routes (`app/[lang]/contact/page.tsx`). `pathnames` gives them a translated path per language, like next-intl:

```json
"pathnames": {
  "/contact": { "de": "/kontakt", "cs": "/kontakt" },
  "/shop/{category}": { "de": "/laden/{category}" },
  "/search": "/search"
}
```

- The key is the app's **internal** path: the route your app has.
- The value is the public path in every language (a string), or per language. A language without an entry keeps the key.
- `{param}` segments must match in every language.
- The resolver answers `200` with `kind: "app"`, `route` (the key) and `params`, plus alternates and the switcher (`/de/laden/schuhe` ↔ `/shop/schuhe`).
- The internal path in a language that translates it redirects: `/de/contact` → 308 `/de/kontakt`.
- Routes without params appear in sitemaps. Documents win when a document has the same URL.
- The Next proxy rewrites `/de/kontakt` to your `/[lang]/contact` route, and `localePath(routing, 'de', '/contact')` returns `/de/kontakt` (see [9](#9-nextjs)).
- `separeStaticParams()` leaves app routes out of the catch-all route.

## 4. Unique URLs and redirects

URLs are unique **per site and domain**, across all types and languages:

- Publishing a document whose URL another document already has fails with **`409 path_conflict`**. It names both documents in `details.conflicts[]: { path, url, lang, id, type, conflictsWith }`.
- The editor shows the conflict on the slug field before you publish.
- Routed types are unique by URL instead of by slug. Two pages called `team` under different parents are fine.
- A settings change that would create conflicts is refused the same way. `force: true` saves anyway, and the older document keeps the URL.

**Previous paths.** When a published URL changes (a new slug, a new parent, a pattern or strategy change), the old URL is kept. It answers **308** to the document's current URL in the same language.

- Nested pages follow their parent.
- A new document that takes an old URL simply replaces the redirect.
- Old URLs of unpublished or deleted documents answer 404, unless a managed redirect covers them.

The server re-syncs every URL by itself after settings changes, schema deploys, imports and restores. To re-sync the index by hand, for example after editing the database outside Separe:

```bash
npx separe api POST routes/rebuild --project <id>
```

Over HTTP:

```http
POST /v1/projects/:pid/routes/rebuild
```

Restores and imports re-sync automatically.

### Redirect manager

**Settings › Languages & URLs › Redirects** holds redirects you manage yourself, per dataset: URLs of an old site, campaign links, moved sections. A redirect has these fields:

- **`from`**: an exact path, such as `/old-page`. Case and trailing slash do not matter. With `match: "regex"`, it is an anchored regular expression over the path (without the query), such as `^/blog/(\d{4})/(?<slug>.+)$`.
- **`from` with a query**, such as `/?p=123` or `/index.php?page_id=7`: the rule matches only requests that carry those parameters with those values, in any order and next to other parameters. `/?p=123` never redirects `/` or `/?p=124`. A rule with a query wins over a rule for the same path without one. A `#` fragment never reaches the server, so a `from` with `#` is refused.
- **`to`**: a path or an absolute URL. Regex targets use `$1` … `$9` and `$<name>`. The request's query string is passed on unless `to` has its own; the parameters a `from` matched are not.
- **`status`**: `301`, `302`, `307` or `308` (default).
- **`site`**, **`lang`**: optional scope. One site, one language (from the domain, prefix or `?lang=`).
- **`enabled`**, **`note`**: switch it off without deleting it, and a note for the team.

How managed redirects behave:

- **They win** over everything else, in the resolver and in the Next proxy. So they can also replace a live page, and the list flags those. Exact rules are checked before regex rules.
- **Loops** are refused (`409 redirect_loop`). **Chains** (`/a → /b → /c`) are reported, so you can point the first one at the final URL.
- **Import** a CSV with the columns `from,to,status,match,site,lang,note` (`source,destination` work too). It merges with, or replaces, the manual redirects, with a preview first. **Export** gives the same CSV.
- **Redirects kept in a document type**, for example a `redirect` type with `source`, `destination` and `permanent`, import with this request:

  ```http
  POST /v1/projects/:pid/redirects/:dataset/import
  Content-Type: application/json

  { "fromType": "redirect" }
  ```

- **Automatic redirects** (`settings.redirects.auto`, off by default): when a published URL changes, `old → new` is added as a managed redirect. It is then visible, editable and reaches the proxy. Earlier automatic redirects to the old URL are re-pointed, so there are no chains. Publishing a document at a redirected path removes the automatic redirect.
- **Changes need `content:publish`**, because they are live at once. They purge `separe:<projectId>:redirects` and send a webhook. `separe/next/revalidate` maps it to `separe:<projectId>:redirects` and `separe:<projectId>:routes`.

API: [HTTP reference: redirects](../reference/http-api/sites-and-localization.md#redirects). Agents use `list_redirects`, `update_redirects` (`upsert`, `delete` and `import` in one call), and `update_settings` (section `redirects`).

## 5. Untranslated content

`untranslated` decides what happens to a post without a German translation:

- **`hide`** (default): `/de/artikel/…` is a 404. The switcher links German readers to the German home page.
- **`fallback`**: `/de/artikel/hello-world` exists and shows the fallback content (`fallbacks`, then the default). Its **canonical** points at the source URL. It is left out of hreflang alternates and sitemaps, so search engines see no duplicate content.

## 6. Resolving URLs

Ask what is at a path:

```bash
curl "$SEPARE/p/$PROJECT/v1/routes/production/resolve?path=/de/blog/hallo-welt&site=main"
```

This is the demo's answer. Its websites are English and German, *Hello world* has a German translation (`hallo-welt`), and the `main` site has the URL `http://localhost:3000`. The demo keeps `/blog` in German; with a translated base as in [1](#1-languages), the path would be `/de/artikel/hallo-welt`.

```text
{
  "status": 200, "kind": "document", "site": "main",
  "lang": "de", "tag": "de-DE", "dir": "ltr",
  "type": "post", "id": "hello-world--de", "groupId": "hello-world",
  "path": "/de/blog/hallo-welt",
  "url": "http://localhost:3000/de/blog/hallo-welt",
  "canonical": "http://localhost:3000/de/blog/hallo-welt",
  "fallback": false,
  "segments": ["blog", "hallo-welt"],
  "alternates": [
    { "lang": "en", "tag": "en-US", "url": "http://localhost:3000/blog/hello-world" },
    { "lang": "de", "tag": "de-DE", "url": "http://localhost:3000/de/blog/hallo-welt" }
  ],
  "xDefault": "http://localhost:3000/blog/hello-world",
  "switcher": [
    { "lang": "en", "tag": "en-US", "nativeName": "English", "flag": "us", "dir": "ltr",
      "current": false, "url": "/blog/hello-world", "available": true },
    { "lang": "de", …, "current": true }
  ]
}
```

`/en/blog/hello-world` answers a redirect:

```json
{ "status": 308, "redirect": "/blog/hello-world", "site": "main", "lang": "en", "reason": "default-prefix" }
```

The language comes from the `host` (a language domain), then the prefix, then the default. Pass `lang` to resolve a language-relative path, which is what a `[lang]/[[...path]]` page has:

```http
GET /p/:pid/v1/routes/:dataset/resolve?lang=de&path=/blog/hallo-welt
```

### Answers

- **`200` + `kind: "document"`**: a routed document. `id` is the published document to render: the translation, for document-level types.
- **`200` + `kind: "archive"`**: a type's archive base (`archive: true`).
- **`200` + `kind: "root"`**: a language root without a front page document. That is the site's own home page.
- **`200` + `kind: "app"`**: an app-defined route ([3b](#3b-app-defined-routes-pathnames)), with `route` and `params`.
- **`308` + `redirect`**: the default prefix, case, a trailing slash, double slashes, an old URL, or a language that lives on another domain. In the last case `redirect` is absolute.
- **`301`–`308` + `reason: "redirect"`**: a [managed redirect](#redirect-manager), with `redirectId`.
- **`404` + `lang` + `switcher`**: nothing here. The language is still detected from the domain or prefix, so the 404 page can be localized.

### Other endpoints

All are under `/p/:pid/v1/routes/:dataset/`.

- **`doc/:id?site=`**: the URLs of any member of a translation group. Fallback URLs have `fallback: true` and `sourceLang`.

  ```text
  → { id, groupId, type, site, urls: { en: { url, path }, de: { … } } }
  ```

- **`POST urls`** with `{ ids, lang, site? }`: each id's URL in one language, for menus and link lists.
- **`list?lang=&type=&site=`**: every renderable URL with its `segments`, for `generateStaticParams`.
- **`sitemap.xml?site=`** and **`sitemap?site=`**: see [8](#8-sitemaps-and-hreflang).
- **`config?site=`**: the public routing snapshot. Languages, prefixes, domains, strategy, archives, `pathnames`, `queryParam` and the site's managed `redirects`. No secrets.

Proxies that refresh the managed redirects (`loadRedirects`) read them from `config?site=`; `client.routes.redirects({ site })` returns that site's list.

### Access

- For public datasets, the published routes are public, cached and ETagged like queries (`Cache-Tag: separe:<projectId>:routes`).
- `perspective=drafts` (computed from drafts, for previews) and private datasets need a token with `content:read`.
- Private types never have URLs.
- Published routes of a public dataset are the same for every caller. A role or token that cannot read a type (Settings › Members › Roles, a token's type scope) still gets the URLs an anonymous visitor gets: in the resolver, the sitemap, `separe::url()`, SEO metadata and AI visibility (GEO).
- For drafts (`perspective=drafts`) and private datasets, a role or token that cannot read a type does not see its URLs.

## 7. Internal links: `separe::url()`

Never build URLs by hand. In GROQ, use `separe::url(ref, $lang, $site?)`:

```groq
*[_type == "post" && _id == $id][0]{
  "related": related[]{
    "title": @->title,
    "href": separe::url(@, $lang, $site)
  }
}
```

- It returns the current path of a document (or a reference) in a language, or `null` when it has no URL there.
- For a language on another domain, it returns the absolute URL.

**Webhooks.** Publish, unpublish and delete payloads of routed documents carry `urls: { en: "/blog/hello" }`. These are the current paths, empty after an unpublish. When the paths changed, the payload also has `previousUrls`. The bundled Next handler (`separe/next/revalidate`) then also revalidates the `separe:<projectId>:routes` tag.

## 8. Sitemaps and hreflang

Get the sitemap of a site:

```http
GET /p/:pid/v1/routes/:dataset/sitemap.xml?site=main
GET /p/:pid/v1/routes/:dataset/sitemap?site=main
GET /p/:pid/v1/routes/:dataset/sitemap/pages?site=main
```

- The XML is a standard `<urlset>` with `<xhtml:link rel="alternate" hreflang="…">` for every translation, plus `x-default`. `lastmod` comes from `_updatedAt`. An archive gets the newest `lastmod` of its listed documents.
- It lists documents, archives, app routes without parameters, and each language root without a front page document, so the homepage is always in it, and only once.
- Over 10,000 URLs or 50 MB, it becomes a `<sitemapindex>`. Its `<loc>`s are on the website: `<site URL>/sitemap.xml?page=n`, or under `?base=` (`?base=/sitemap` gives `/sitemap/<n>.xml`). A page past the last answers `404 not_found`, in XML and JSON alike; the hint says how many pages there are.
- `…/sitemap` returns one file as JSON in Next's `MetadataRoute.Sitemap` shape: `?page=n`, else the first.
- `…/sitemap/pages` lists the files (count, URLs, `lastmod`). It is public like the sitemap.
- `?host=` lists only the URLs on that host, for a language on its own domain. `hreflang` still points at every language.
- Disabled languages, fallback pages, private types and previous paths are never in it.

The website serves `/sitemap.xml` by default, with the SDK or a rewrite to Separe. Separe can serve it itself (cross-submit). Both are in [SEO: Where the sitemap is served](seo/sitemaps.md#where-the-sitemap-is-served), with rewrite examples for Vercel, Netlify, nginx and Cloudflare.

The built-in [SEO plugin](seo/sitemaps.md#sitemap) applies its SEO › Sitemap settings to both:

- types listed or left out;
- priority and change frequency per type;
- pages with `noindex`, "leave out of the sitemap" or a canonical elsewhere;
- image entries and the page size.

In a project with several sites, each site can change these settings for itself: a site's values win key by key over the project's, and per-type rules merge by type ([SEO: sitemap settings per site](seo/sitemaps.md#sitemap-settings-per-site)). A sitemap's ETag changes only when its own site's settings change.

Its tool page and `seo_sitemap_check` preview the result and warn about noindex pages that are still linked. Its `/meta` route gives metadata for every path of the route index: documents, archives, app routes and language roots ([SEO: metadata](seo/nextjs.md#metadata-and-nextjs)).

## 9. Next.js

`separe/next` has everything for `app/[lang]/[[...path]]`. The [example](../../examples/next-site) uses it with an extra `[site]` level for [multisite](multisite.md).

1. Pull the routing snapshot:

   ```bash
   npx separe pull routes --url $SEPARE_URL --project $SEPARE_PROJECT_ID --out separe.routing.json
   ```

2. Add the proxy:

   ```ts
   // proxy.ts (Next 16; the same function works as middleware.ts on Next 15)
   import { createSepareProxy } from 'separe/next'
   import routing from './separe.routing.json'
   export const proxy = createSepareProxy({ config: routing, rewriteTo: '/[lang]' })
   export const config = { matcher: ['/((?!_next/|api/|.*\\.[a-zA-Z0-9]+$).*)'] }
   ```

3. Add the catch-all page:

   ```tsx
   // app/[lang]/[[...path]]/page.tsx
   import { buildAlternates } from 'separe/next'
   import { defineLive } from 'separe/next/live'
   import { client } from '@/lib/separe'

   const { resolveRoute, separeStaticParams } = defineLive({
     client,
     serverToken: process.env.SEPARE_READ_TOKEN,
   })
   const queries = {
     post: '*[_id == $id][0]{ title, body }',
     page: '*[_id == $id][0]{ "title": separe::locale(title, $lang), sections }',
   }

   // [{ lang, path: string[] }]
   export const generateStaticParams = () => separeStaticParams()

   export async function generateMetadata({ params }) {
     const { route, doc } = await resolveRoute(await params, { queries })
     // canonical + hreflang + x-default
     return { title: doc?.title, alternates: buildAlternates(route) }
   }

   export default async function Page({ params }) {
     // resolveRoute calls notFound() and permanentRedirect() itself
     const { route, doc } = await resolveRoute(await params, { queries })
     return <Layout switcher={route.switcher}>{/* render doc by route.type */}</Layout>
   }
   ```

### The proxy

The proxy reads the **static** snapshot and never calls the CMS. It:

- applies [managed redirects](#redirect-manager) first;
- rewrites `/blog/hello` to `/en/blog/hello` internally;
- rewrites translated app routes to their internal path (`/de/kontakt` → `/de/contact`);
- redirects non-canonical forms (308);
- maps language domains;
- reads `?lang=` (strategy `query`);
- sets `x-separe-lang`;
- detects the language only on `/` (strategy `prefix` + `detectLanguage`).

Pull the snapshot again (or build it in CI) after changing languages, domains, `pathnames` or redirects. Permalink patterns need no rebuild of the proxy.

To pick up redirect changes without a rebuild, let the proxy refresh them:

```ts
export const proxy = createSepareProxy({
  config: routing,
  rewriteTo: '/[lang]',
  loadRedirects: (site) => client.routes.redirects({ site }),
  redirectsTtl: 60, // seconds
})
```

### The host behind a proxy

The proxy picks the site and the language domain from the request's `Host` header. It ignores `X-Forwarded-Host` by default, because a visitor can send that header with any value and so choose another site.

Where your app runs decides whether you need to change anything:

- **Vercel**: `Host` is the domain the visitor opened (your custom domain, not the deployment URL). Nothing to change.
- **Netlify**: `Host` is the site's domain. Netlify does not set `X-Forwarded-Host` itself, so a value in it can come from the visitor. Leave `trustForwardedHost` off.
- **Cloudflare** in front of your app: Cloudflare forwards the visitor's `Host` to your origin and does not set `X-Forwarded-Host`. Nothing to change, unless an Origin Rule or a load balancer rewrites `Host`. Then set the header yourself (next item).
- **Your own reverse proxy** (nginx, Caddy, a load balancer) that sends another `Host` to the app: pass the original host on. Either keep `Host` (`proxy_set_header Host $host;` in nginx), or set `X-Forwarded-Host` and turn on `trustForwardedHost`:

  ```nginx
  proxy_set_header X-Forwarded-Host $host;
  ```

  ```ts
  export const proxy = createSepareProxy({ config: routing, rewriteTo: '/[lang]', trustForwardedHost: true })
  ```

With `trustForwardedHost`, the proxy reads the last value of `X-Forwarded-Host`: the one your proxy set or appended. Turn it on only when every request reaches the app through that proxy.

### The helpers

- **`resolveRoute`** fetches with the tags `separe:<projectId>:routes` and `separe:<projectId>:doc:<id>`, and uses the drafts perspective in draft mode. Your query gets `$id`, `$lang`, `$contentLang` (it differs on fallback pages) and `$site`.
- **`htmlLang(route)`** gives `{ lang, dir }` for `<html>`.
- **Sitemap**: in `app/sitemap.ts`, write `export default () => separeSitemap()`. Large sites add `generateSitemaps` with `separeSitemapPages()` and an index route ([Next.js: Sitemap](frameworks/nextjs.md#sitemap)).
- **`localePath(routing, lang, '/contact')`** links to app-defined routes in any language: `/de/kontakt`, or `/contact?lang=de` with strategy `query`.
- **UI strings** come from the [dictionary](localization.md#ui-dictionary): `const { t } = await getDictionary(lang)`.
- **The language switcher** is not a component. Render `route.switcher` (about 20 lines, see the example's `components/SiteHeader.tsx`). Untranslated entries have `available: false` and link to that language's home.

## 10. The Studio

**Settings › Languages & URLs** has these sections:

- **Languages**: drag to reorder. Set the default, enabled, native name, tag, prefix and flag per language. The text direction comes from the tag; a stored `dir` that differs from it shows as set by hand, with a button to use the tag's. "Add language" searches all languages by native or English name. Removing a language that still has content asks you to type its id. Turning it off is the safe alternative.
- **Fallbacks**: chains per language.
- **URL structure**: the four strategies (prefixes or `?lang=`) with a live example each, the query parameter, untranslated policy, language detection (with **Prefix every language**) and language domains. The trailing slash is under **Advanced**. `xDefault` shows only when it is stored as `none`, with a button to use the default language.
- **Permalinks**: a switch per type, the pattern and, under **Options**, per-language overrides, slug, parent, date and category fields, the archive and whether the type is **In the sitemap**, plus the front page. A type that the sitemap leaves out says so in its row, also when the schema or the SEO settings do it ([Sitemap](seo/sitemaps.md#sitemap)).
- **App routes**: `pathnames`, an internal path and its public path per language.
- **URL preview**: a sticky table of a sample document per routed type in every language. The browser computes it with the server's own engine as you type. Below it, the dry run reports conflicts and how many published URLs will change (they will redirect).

**Settings › Languages & URLs › Redirects** is the [redirect manager](#redirect-manager), with automatic redirects, loop and chain warnings, and CSV import and export.

**In the editor**, a routed type's slug field shows the document's URL in every language, with copy and open. It marks fallback URLs, and warns when publishing will move a published URL. A URL that another document already has is a validation error on the slug field, so the Publish button stays disabled until you fix it. **Preview** opens the document at its real URL.

## 11. Agents

- **Routing**: the MCP tools `get_settings` and `update_settings` with the section `i18n` (admin; call with `dryRun: true` first), `resolve_route` and `get_document_urls`.
- **Redirect manager**: `list_redirects`, `update_redirects` and the `redirects` settings section.

The digest and `llms.txt` list each routed type's patterns, and tell agents to link with `separe::url()`.

## Reference

- **Settings**: the top-level `i18n` keys you send replace the current ones. The answer reports the URL impact. A site's own overrides are `PUT /v1/projects/:pid/sites` ([Multisite](#multisite)).

  ```http
  GET /v1/projects/:pid/i18n
  PATCH /v1/projects/:pid/i18n
  ```

  The `PATCH` body and its answer:

  ```text
  { i18n, dryRun?, force? }
  → { changes, urlImpact: { changed, removed, added, conflicts, samples } }
  ```

- **Re-sync** the route index ([Unique URLs and redirects](#4-unique-urls-and-redirects)): `POST /v1/projects/:pid/routes/rebuild`, or `separe api POST routes/rebuild`.
- **Snapshot** for the Next.js proxy: `GET …/routes/:dataset/config`, or:

  ```bash
  npx separe pull routes --url <cms-url> --project <id> [--site <site>] [--out <file>]
  ```

- **SDK**: `client.routes.resolve(path, { host, site, lang })`, `.urls(id)`, `.urlsFor(ids, { lang })`, `.list({ lang, type })`, `.sitemap()`, `.sitemapPages()`, `.sitemapXml()` and `.config()`. For redirects, `client.routes.redirects({ site })` and `createSepareProxy({ redirects?, loadRedirects?, redirectsTtl?, trustForwardedHost? })`. `localePath()` follows `pathnames` and `?lang=`.
- **Redirects**: the list and create routes, one redirect's update, the delete of one or several (`{ ids, dryRun? }`), the import and the CSV export. The settings have their own route.

  ```http
  GET   /v1/projects/:pid/redirects/:dataset
  POST  /v1/projects/:pid/redirects/:dataset
  PATCH /v1/projects/:pid/redirects/:dataset/:id
  POST  /v1/projects/:pid/redirects/:dataset/delete
  POST  /v1/projects/:pid/redirects/:dataset/import
  GET   /v1/projects/:pid/redirects/:dataset/export.csv
  GET   /v1/projects/:pid/redirect-settings
  PATCH /v1/projects/:pid/redirect-settings
  ```

- **Errors**: `422 invalid_settings` (with `details[].path`), `409 path_conflict`, `409 locale_in_use`, `409 redirect_loop`, `409 redirect_exists`, `422 invalid_redirect`.

## Limits

- Regex redirects run in list order after exact ones. Keep their number small, because the proxy tries each one per request.
- `pathnames` are project-wide, with no per-site override. App routes are not part of the translation matrix.

## See also

- [Localization](localization.md) · [Multisite](multisite.md) · [Next.js](frameworks/nextjs.md) · [Taxonomies](taxonomies.md)
