---
updated: 2026-12-23
---

# Multisite

Feed several websites from one Separe project. The sites share one content model, one media library and one editorial team. Each document decides which sites it appears on.

Typical setups:

- a company site and a blog on its own subdomain
- country sites (`example.de`, `example.at`) that share most of their pages
- a main brand plus campaign microsites

If every site has completely separate content and editors, use separate [projects](../getting-started/concepts.md#project) instead.

**On this page**

- [Concepts](#concepts)
- [1. Configure sites](#1-configure-sites)
  - [Add a second website](#add-a-second-website)
  - [Remove a site](#remove-a-site)
- [2. Make types site scoped](#2-make-types-site-scoped)
- [3. Per-site singletons](#3-per-site-singletons)
- [4. Query one site](#4-query-one-site)
- [5. The Studio](#5-the-studio)
- [6. Next.js: host → site](#6-nextjs-host--site)
- [Over the API](#over-the-api)
- [See also](#see-also)

## Concepts

- **Site**: an entry in `settings.sites`, with the fields in [1. Configure sites](#1-configure-sites).

  ```text
  { id, name, url, previewUrl?, i18n?: { languages?, defaultLanguage? } }
  ```

- **Site-scoped type**: a document type with `"siteScoped": true`. Its documents carry the system field `_sites: string[]`.
- **Per-site singleton**: a type with `"singleton": "perSite"`. There is one document per site, with the id `<type>--<siteId>`, for example `siteSettings--blog`.
- **Shared type**: any other type, such as authors or categories. Every site can use it.

`_sites` is a system field. The server fills it in, validates it and keeps it through publish, unpublish and restore, like `_id` or `_createdAt`. Unlike those fields, you can set it.

## 1. Configure sites

In the Studio, open **Settings › Websites** and choose **Add website** ([Add a second website](#add-a-second-website)). The Studio calls a site a website. Over the API:

```bash
curl -X PUT "http://localhost:4400/v1/projects/$PID/sites" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "sites": [
      {
        "id": "main",
        "name": "Main site",
        "url": "https://example.com",
        "previewUrl": "https://example.com/api/draft-mode/enable?site=main&redirect=/{lang}{path}"
      },
      {
        "id": "blog",
        "name": "Journal",
        "url": "https://blog.example.com",
        "i18n": { "languages": ["en"] }
      }
    ]
  }'
```

The fields of a site:

- **`id`** (required): lowercase letters, digits and single dashes, up to 32 characters. Documents store it, so it cannot be renamed.
- **`name`** (required): shown in the Studio.
- **`url`** (required): the site's absolute URL.
- **`previewUrl`**: the template for the editor's Preview button and the Presentation tool.
  - Placeholders: `{path}`, `{slug}`, `{lang}`, `{site}`, `{id}`, `{type}`.
  - The Studio opens it with a short-lived token signed with the project's preview secret ([Visual editing](visual-editing.md)).
  - When it is not set, `settings.preview.url` is used.
- **`i18n.languages`**: the languages this site serves, as a subset of the project's languages (`settings.i18n.languages`). The default is all of them. See [Localization](localization.md).
- **`i18n.defaultLanguage`**: the site's default language. The default is the project's.
- **`i18n.routing`**, **`i18n.frontPage`**: the site's own URL settings and front page ([URLs and routing](urls-and-routing.md)).

The Studio edits the languages of a site under **Settings › Websites**. Its routing and front page change with `PUT …/sites`, or the MCP tool `update_settings` with the section `sites`. A change to a site's `url` or `i18n` reports its `urlImpact`, and changed URLs answer `308` ([URLs and routing](urls-and-routing.md#multisite)).

### Add a second website

A project with one website has no list of sites. With the second website it gets one, and each document of a [site-scoped type](#2-make-types-site-scoped) needs to say where it appears. The documents you already have go to the first website, so nothing disappears from it.

In the Studio (admins):

1. Open **Settings › Websites** and choose **Add website**, or **Connect a website** with the new address. Connect asks what the address is:
   - **Replace your website's address**: the same website at a new address. Only the preview URL and the allowed origins change.
   - **Add another website**: go on with the next step.
2. Enter the name, ID and address of both websites. The ID cannot change later, because documents store it.
3. Check **What changes**. For each type, choose the website its existing documents go to: the first one (the default), the new one or both. Nothing is saved before you choose **Add website**.
4. Copy the values for the new website's env file, and create its read token.
5. Add `$site in _sites` to the queries of **both** websites ([Query one site](#4-query-one-site)). Without it, a list also shows documents of the other website.

Over the API, send the whole list with `assign`. Start with a dry run:

```bash
curl -X PUT "http://localhost:4400/v1/projects/$PID/sites" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "sites": [
      { "id": "main", "name": "Main site", "url": "https://example.com" },
      { "id": "blog", "name": "Journal", "url": "https://blog.example.com" }
    ],
    "assign": { "sites": ["main"], "types": { "page": ["main", "blog"] } },
    "dryRun": true
  }'
```

- **`assign.sites`**: the sites for documents that are on none of the listed sites.
- **`assign.types`**: other sites for the documents of a type.
- **`unassigned`** in the answer of a dry run counts those documents, per type and dataset.

What happens to the documents:

- **They change first, the sites last.** The first website shows every document the whole time. Its URLs and redirects stay.
- **Drafts and published versions** change together, in every dataset. Documents that already name one of the sites are not touched.
- **No webhooks are sent**, because the content is the same. Cached answers are cleared once, at the end.
- **The history** of each document gets an entry **Websites changed**.
- **If it stops halfway**, the sites stay as they were and the error says how many documents are done. Send the same request again: it continues where it stopped.
- **A frozen dataset or a locked type** refuses the change before anything is written.

**The way back:** remove the new website ([Remove a site](#remove-a-site)), or send `PUT …/sites` with `"sites": []` and `"force": true`. A project without sites ignores `_sites`, so its one website shows every document again.

**Documents on no website.** This happens when a type becomes site scoped after the sites exist. **Settings › Websites** then shows how many there are, and **Choose their websites** gives them to one. Over the API, send the current sites with `assign`.

### Remove a site

Removing a site that documents still use returns `409 site_in_use`, with a count per site. Move those documents to another site first, or send the request again with `"force": true`. After a forced removal:

- **The site's per-site singletons go to the [Trash](drafts-and-publishing/trash.md)**, such as `siteSettings--shop`. They could not be edited without their site. The answer lists them in `trashed`, and a `dryRun` lists them without moving anything.
- **Other documents** that still list the old site fail validation (`unknown_site`) until you fix them.
- **A frozen dataset** that holds such a singleton refuses the change (`409 dataset_frozen`, in a dry run too). The sites stay as they were.

**Adding the site back** with the same id restores those singletons from the Trash, published and with their drafts, as they were. The answer lists them in `restored`. Only what the removal put in the Trash comes back. A singleton that was deleted some other way stays in the Trash. Restore it there once the site exists again.

`PUT …/sites` is the only way to change the sites:

- `PATCH /v1/projects/:pid` refuses `settings.sites` with `400 bad_request` and a hint to this route.
- A [settings file](settings-as-code.md) push sends its sites to `PUT …/sites` and reports `site_in_use` in its diff. It has no force, so remove a used site with `PUT …/sites` first.

## 2. Make types site scoped

Add `"siteScoped": true` to the type:

```json
{ "name": "post", "type": "document", "siteScoped": true, "fields": [ … ] }
```

The rules for `_sites`:

- **A document is written without `_sites`**: it is filled with **all** site ids.
- **`_sites` contains an unknown id**: an `unknown_site` error, with a path such as `_sites[1]`.
- **An older version comes back without `_sites`** (a restored revision, a version in a release): it keeps the sites the document has, or gets the first site.
- **`_sites` is `[]`**: a warning on drafts. Publishing fails with `sites_required`.
- **`_sites` has duplicates**: they are removed on write.
- **The type is not site scoped**: `_sites` is removed.

To take a document off every site, unpublish it.

To create a document on one site, pass `_sites`:

```json
{
  "actions": [
    {
      "actionType": "sanity.action.document.create",
      "attributes": { "_type": "post", "title": "Hello", "_sites": ["blog"] }
    }
  ]
}
```

Slugs and `unique` fields are checked **per site**. Two pages on disjoint sites can both use the slug `about`, but pages whose site lists overlap cannot.

### Scope an existing type

When you turn on `siteScoped` for a type that has documents, those documents are on no website, and published ones fail validation. The impact report of the schema change counts them. Give them to a website under **Settings › Websites › Choose their websites**, or with `assign` ([Add a second website](#add-a-second-website)).

To choose by a condition, patch them with a query:

```json
{
  "mutations": [
    {
      "patch": {
        "query": "*[_type == \"post\" && !defined(_sites)]",
        "set": { "_sites": ["main"] }
      }
    }
  ]
}
```

## 3. Per-site singletons

Set `"singleton": "perSite"` on the type:

```json
{ "name": "siteSettings", "type": "document", "singleton": "perSite", "fields": [ … ] }
```

To create one, pass the site. The id becomes `siteSettings--blog`. Passing that id explicitly works too.

```json
{
  "actionType": "sanity.action.document.create",
  "attributes": { "_type": "siteSettings" },
  "site": "blog"
}
```

- `_sites` is always pinned to the site in the id.
- Any other id is rejected with `422 singleton_id`.
- Per-site singletons cannot use document-level i18n. Use localized fields for their translations.
- The SEO plugin reads each site's defaults (site name, title template, description, share image) from a `seoSite` field of the per-site settings singleton ([SEO: site defaults](seo.md#site-defaults-and-the-homepage)).
- Each site has its own sitemap (`?site=<id>`), and can have its own sitemap settings: the types it lists, their priority and change frequency, image entries and the page size ([SEO: sitemap settings per site](seo/sitemaps.md#sitemap-settings-per-site)).

## 4. Query one site

`_sites` is an ordinary array, so the GROQ `in` operator works:

```groq
*[_type == "post" && $site in _sites] | order(publishedAt desc)[0...10]{
  title,
  "slug": slug.current
}
```

```groq
*[_type == "siteSettings" && $site in _sites][0]
```

Over HTTP, pass the site as a JSON parameter:

```bash
curl -G "http://localhost:4400/p/$PID/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post" && $site in _sites]{title}' \
  --data-urlencode '$site="blog"'
```

Shared (non-scoped) types need no filter.

A website can read its site list. The route needs no token when the default dataset is public:

```http
GET /p/:pid/v1/sites
```

The answer, trimmed:

```json
{
  "sites": [
    {
      "id": "main",
      "name": "Separe Demo",
      "url": "http://localhost:3000",
      "locales": ["en"],
      "defaultLocale": "en"
    }
  ],
  "locales": [{ "id": "en", "title": "English" }],
  "defaultLocale": "en",
  "fallbacks": {}
}
```

The list leaves out each site's `previewUrl`.

**TypeScript.** `separe typegen` emits a `SiteId` type, and `_sites: SiteId[]` on scoped types:

```ts
export type SiteId = "main" | "blog"
```

## 5. The Studio

- **Site switcher** in the top bar, next to the dataset. "All sites" or one site. The choice is remembered per project.
  - The Content lists show only documents of the selected site, for site-scoped types.
  - New documents get `_sites: [<selected site>]`.
  - Per-site singletons open the selected site's document directly. Under "All sites" they list one row per site, with a **Create** button for missing ones.
- **Sites picker** in the document header: a globe button with checkboxes. At least one site stays selected.
- **Preview** opens a menu: **Presentation** shows the site next to the editor, and **Open in a new tab** lists one entry per site of the document, each with that site's `previewUrl`.
- **Schema builder**: "Singleton: No / One document / One per site" and **Each document chooses its websites** (`siteScoped`) in the settings of a document type.

## 6. Next.js: host → site

[`examples/next-site`](../../examples/next-site) serves both demo sites from one Next.js app. The hosts, languages and URL rules come from the CMS, not from environment variables.

1. Write a static snapshot, `separe.routing.json`. Each site's `url` in **Settings › Websites** is its host. The example's script runs `separe pull routes`:

   ```bash
   npm run routes:pull
   ```

2. Pass the snapshot to `createSepareProxy()` from `separe/next` in `proxy.ts`. It maps host → site and URL → language, and rewrites the request to `/<site>/<lang>/…`. It never calls the CMS per request.

   ```ts
   // proxy.ts
   import { createSepareProxy } from 'separe/next'
   import routing from './separe.routing.json'

   export const proxy = createSepareProxy({
     config: routing,
     rewriteTo: '/[site]/[lang]',
     siteParam: 'site',
   })
   ```

3. Put the routes under `app/[site]/[lang]/…`, and pass `$site` to every query.

How the proxy chooses the site, first match wins:

1. `?site=<id>`, when you set `siteParam`. The choice is stored in the `separe-site` cookie, which helps with local testing and previews.
2. That cookie.
3. The request's `Host` header against each site's URL and its languages' domains, for example `blog.example.com` → `blog`. `X-Forwarded-Host` counts only with `trustForwardedHost: true` ([behind a proxy](urls-and-routing.md#the-host-behind-a-proxy)).
4. The first site.

Pull the snapshot again after you change sites, languages or domains.

Locally, the example answers on these URLs:

```text
http://localhost:3000              # the main site
http://blog.localhost:3000         # the blog
http://localhost:3000/?site=blog   # the blog
```

The full setup, including `resolveRoute()` and sitemaps, is in [URLs and routing: Next.js](urls-and-routing.md#9-nextjs).

## Over the API

Replace the sites, with a dry run first (`admin`):

```http
PUT /v1/projects/:pid/sites
{ sites, assign?, force?, dryRun? }
```

Reading the sites, the public site list for websites, and the errors: [HTTP API: Sites and locales](../reference/http-api/sites-and-localization.md#sites-and-locales).

Agents use these MCP tools:

- `get_project_context` lists the sites (`sites`).
- `get_settings { section: "sites" }` returns their languages and routing, and `update_settings` changes them.
- `get_schema` marks the site-scoped types and lists the per-site singleton ids.

Validation codes: `unknown_site`, `sites_required`, `duplicate_site`, `singleton_id`.

## See also

- [Localization](localization.md): languages per site, document translations and fallbacks
- [URLs and routing](urls-and-routing.md): language prefixes, domains and redirects per site
- [Commerce content: markets](commerce-content.md#markets): a site per market, or regional locales
- [`examples/next-site`](../../examples/next-site)
