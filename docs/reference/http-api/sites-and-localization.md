---
updated: 2026-12-23
---

# HTTP API: sites, URLs and localization

Sites and locales, URLs and routing, feeds, translations, the translation workflow, the UI dictionary and redirects.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Sites and locales](#sites-and-locales)
- [URLs and routing](#urls-and-routing)
- [Feeds](#feeds)
- [Translations](#translations)
- [Translation workflow](#translation-workflow)
- [UI dictionary](#ui-dictionary)
- [Redirects](#redirects)

Three resources have a public route for websites and a management route for the Studio, agents and scripts:

- **Sites**: websites read `GET /p/:projectId/v1/sites` (the host-to-site mapping; anonymous when the default dataset is public). The Studio and admins use `GET` and `PUT /v1/projects/:projectId/sites` (the full site settings).
- **Redirects**: proxies read them in `GET /p/:projectId/v1/routes/:dataset/config` (cached, each site's redirects). Editors and agents use `/v1/projects/:projectId/redirects/:dataset` (filterable, with loops, chains and shadowed pages; MCP `list_redirects`, `update_redirects`).
- **UI dictionary**: websites read `GET /p/:projectId/v1/i18n/dictionary?locale=` (cached, resolved with fallbacks). Editors and agents use `/v1/projects/:projectId/i18n/dictionary` (every language with issues and review status; MCP `get_dictionary`, `set_dictionary_entries`).

## Sites and locales

A project can serve several websites from one content set, and manage its languages and fallback chains. Full details: [Multisite](../../guides/multisite.md) and [Localization](../../guides/localization.md).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/sites` | `content:read` | `{ sites, locales, defaultLocale, fallbacks }`: the sites, and the project's languages read from `settings.i18n`. |
| PUT | `/v1/projects/:projectId/sites` | `admin` | Replace the sites: `{ sites, assign?, force?, dryRun? }`. The only write of sites. |
| GET | `/p/:projectId/v1/sites` | public when the default dataset is public or the schema is exposed; otherwise `content:read` | The site list for websites (host → site mapping). |
| GET | `/p/:projectId/v1/i18n/coverage/:dataset` | `content:read` | Translation coverage per type and locale, counted over the documents you may read. |

- **PUT `/v1/projects/:projectId/sites`**: `dryRun` and `force` are read from the body or the query.
  - A change to a site's `url` or `i18n` (`languages`, `defaultLanguage`, `routing`, `frontPage`) adds `urlImpact` to the answer. Changed URLs answer `308` after the save.
  - `assign: { sites: ["main"], types?: { "<type>": ["main", "blog"] } }` gives the documents of site-scoped types that are on none of `sites` to those sites, before the sites are saved ([Add a second website](../../guides/multisite.md#add-a-second-website)). It needs `content:publish` for these types.
    - `assigned` in the answer: how many documents got a site.
    - When it fails halfway, the sites stay as they were. `details.assigned` counts the documents that are done, and the same request continues.
    - `400 bad_request` for an unknown site or a type that is not site scoped, `409 dataset_frozen` and `403 forbidden` before anything is written, in dry runs too.
  - `unassigned: { documents, types: [{ type, title, documents }], datasets: [{ dataset, documents }] }` when documents are on none of the sites. A dry run counts them before `assign`; after a save it counts what is left.
  - `elsewhere`: the first sites of a project, and this many documents name only other sites of the list than the first.
  - `409 path_conflict` when two documents would share a URL. `force` saves anyway.
  - `409 site_in_use` when a removed site is still used by documents. With `force`, its per-site singletons go to the Trash (`trashed`). Adding the site again restores them (`restored`).
  - The change is refused, not half done: `409 dataset_frozen` when a dataset holding singletons to move is frozen, `403 forbidden` when the caller may not move them there. A dry run reports the same.
  - `422 invalid_settings` for bad input.

## URLs and routing

Language and URL settings, the route index and the resolver websites call. Guide: [URLs and routing](../../guides/urls-and-routing.md).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/i18n` | `content:read` | `{ i18n, configs, types }`: languages, URL strategy, language domains and permalinks. The sites are `GET …/sites`. |
| PATCH | `/v1/projects/:projectId/i18n` | `admin` | `{ i18n, dryRun?, force? }`, or the `i18n` keys alone → `{ changes, urlImpact: { changed, removed, added, conflicts, samples } }` plus the new settings. `sites` answers `400 bad_request`: a site's languages, routing and front page are `PUT …/sites`. |
| POST | `/v1/projects/:projectId/routes/rebuild` | `admin` | Re-sync the route index of every dataset → `{ datasets }` (also `separe api POST routes/rebuild`). |

- **GET `/v1/projects/:projectId/i18n`**: the resolved routing config per site, and the routable types with their slug and parent fields.
- **PATCH `/v1/projects/:projectId/i18n`**:
  - The body is `{ i18n: { … } }` or the keys alone (`{ "fallbacks": { "de": ["en"] }, "dryRun": true }`), as other settings routes take `{ settings }` or the keys.
  - The top-level keys you send replace the current ones. Send whole objects, for example all of `permalinks`. Keys you leave out stay; `null` clears one.
  - A body without keys is `400 bad_request`; an object sent in part (`routing` without `strategy`) is `422 invalid_settings`, and the hint says to send it whole.
  - Changed URLs of published documents get redirects.
  - `dryRun` (or `?dryRun=1`) previews.
  - `force` accepts `path_conflict` and `locale_in_use`.

The resolver API is public for published routes of public datasets (cached and ETagged like queries, `Cache-Tag: separe:<projectId>:routes`); `?perspective=drafts` and private datasets need `content:read`. Private types never have URLs.

| Method | Path | Description |
|---|---|---|
| GET | `/p/:projectId/v1/routes/:dataset/resolve` | What is at a URL. |
| GET | `/p/:projectId/v1/routes/:dataset/doc/:id` | `?site=` → `{ urls: { <lang>: { url, path } } }` for any member of a translation group. |
| POST | `/p/:projectId/v1/routes/:dataset/urls` | `{ ids, lang?, site? }` → `{ urls }`: each id's URL in one language, for menus and link lists. At most 500 ids (`413 too_large`). |
| GET | `/p/:projectId/v1/routes/:dataset/list` | `?site=&lang=&type=&offset=&limit=`: every renderable URL with its `segments`, for `generateStaticParams`. `limit` defaults to 1000, at most 10,000. |
| GET | `/p/:projectId/v1/routes/:dataset/sitemap.xml` | The sitemap: a `<urlset>`, or a `<sitemapindex>` of its files. |
| GET | `/p/:projectId/v1/routes/:dataset/sitemap` | One file of the sitemap as JSON (Next `MetadataRoute.Sitemap`). |
| GET | `/p/:projectId/v1/routes/:dataset/sitemap/pages` | The files of the sitemap, for `generateSitemaps` and indexes. |
| GET | `/p/:projectId/v1/routes/:dataset/config` | `?site=` → `{ version, defaultSite, sites }`. |

- **GET `/p/:projectId/v1/routes/:dataset/resolve`**: query `?path=` (required), `host=`, `site=` and `lang=`. See [Resolving URLs](../../guides/urls-and-routing.md#6-resolving-urls). The answer is one of:
  - a match:

    ```text
    { status, kind: "document" | "archive" | "root" | "app", lang, type, id,
      path, url, canonical, alternates, xDefault, switcher, … }
    ```

  - a `308` with `redirect`;
  - a managed redirect (`301`–`308`, `reason: "redirect"`);
  - `404`, with `lang` and `switcher`.
- **GET `/p/:projectId/v1/routes/:dataset/sitemap.xml`**: the query takes `site`, `host`, `page`, `base` and `origin`.
  - Plugin `sitemap` hooks apply (SEO › Sitemap settings).
  - A file holds at most the page size (10,000 by default, set by the [SEO plugin](../../guides/seo/sitemaps.md#sitemap)) and at most 50 MB. With more, the answer without `page` is a `<sitemapindex>`.
  - The index `<loc>`s point at the website: `<site URL>/sitemap.xml?page=n`. `base` changes the path: `/sitemap` gives `/sitemap/<n>.xml` (Next `generateSitemaps`), and `{page}` in it is replaced (`/sitemaps/{page}.xml`).
  - When Separe serves the site's sitemap (**Served from**, [SEO](../../guides/seo/sitemaps.md#where-the-sitemap-is-served)), the `<loc>`s point at this route.
  - Each index entry has the `lastmod` of the newest URL in its file.
  - `host` lists only the URLs on that host (domain per language). A host that is not one of the site's is ignored.
  - `origin` is used only when the site has no URL.
  - A page past the last is `404 not_found`; an empty sitemap still has page 1. An invalid `base` is `400 invalid_sitemap_base`.
- **GET `/p/:projectId/v1/routes/:dataset/sitemap`**: the same query, as JSON. It is one file at a time: `page`, else the first. The `Separe-Sitemap-Pages` header says how many files there are.
- **GET `/p/:projectId/v1/routes/:dataset/sitemap/pages`**: the same access as the sitemap (no token for published routes of a public dataset), cached and ETagged like it.

  ```text
  { site, host, servedFrom, url, total, pageSize, pages, index,
    files: [{ page, url, urls, lastModified }] }
  ```

  `url` is the sitemap to submit to search engines; `files[].url` are the index's `<loc>`s (with `base`).
- **GET `/p/:projectId/v1/routes/:dataset/config`**: the public routing snapshot (languages, prefixes, domains, archives, `pathnames`, managed `redirects`) for proxies and `separe pull routes`. `404 not_found` for an unknown site.

## Feeds

RSS 2.0, Atom 1.0 and JSON Feed 1.1 of a site, per language: the site-wide feed, a feed per type, per taxonomy term and per author. Custom feeds: one type as XML, JSON or CSV. The `feeds` module; while it is off, these routes answer `404 module_disabled`. Guides: [Feeds](../../guides/feeds.md), [Custom feeds](../../guides/feeds.md#custom-feeds).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/feeds` | `content:read` | The settings, every type's state and each site's feed URLs. |
| PATCH | `/v1/projects/:projectId/feeds` | `admin` | Change the settings; `dryRun` previews. |
| GET | `/p/:projectId/v1/feeds/:dataset` | none for public datasets | The feeds of a site. |
| GET | `/p/:projectId/v1/feeds/:dataset/feed.xml` | none for public datasets | A feed as RSS 2.0. |
| GET | `/p/:projectId/v1/feeds/:dataset/feed.atom` | none for public datasets | A feed as Atom 1.0. |
| GET | `/p/:projectId/v1/feeds/:dataset/feed.json` | none for public datasets | A feed as JSON Feed 1.1. |
| GET | `/p/:projectId/v1/feeds/:dataset/custom/:file` | none for public datasets | A custom feed: `<name>.xml`, `<name>.json` or `<name>.csv`. |
| GET | `/p/:projectId/v1/feeds/:dataset/feed` | none for public datasets | The feed at a website path (`?path=`). |
| GET | `/p/:projectId/v1/feeds/:dataset/at/*` | none for public datasets | The feed at a website path, in the URL. |

- **GET `/v1/projects/:projectId/feeds`**: members only (no anonymous reads).

  ```text
  {
    dataset, settings, formats,
    limits: { default, max },
    effective,
    types: [{
      type, title, enabled, source, unavailable?, reason?, limit, fullContent, feedTitle?, schema, fields
    }],
    sites: [{
      site, name, url, enabled, servedFrom, types,
      feeds: [<listed feed>],
      counts: { site, type, term, author }
    }],
    websub: { hub, sent, failed, lastAt, lastError },
    customFeeds: {
      formats,
      limits: { default, max },
      feeds: [{
        name, type, typeTitle, source, enabled, enabledBy, unavailable?, reason?, title, description?, limit,
        formats, xml, csv, fields, problems,
        sites: [{ site, name, enabled, feeds: [<listed custom feed>] }]
      }],
      types: [{ type, title, unavailable?, reason?, paths: [{ path, label, kind, multi }] }]
    }
  }
  ```

  - `source` says what decided `enabled`: `default`, `schema` (`options.feed`), `settings` or `site`.
  - `unavailable` is `private`, `locked` (`options.feed: false`) or `no_urls` (no permalink).
  - In `customFeeds`, a feed's `source` is `schema` (`options.customFeeds`, its fields read-only) or `settings`.
  - `problems` lists paths the schema no longer has (their values are empty).
  - `types[].paths` are the paths a picker offers for each type.
- **PATCH `/v1/projects/:projectId/feeds`**: send the keys of `settings.feeds` to change ([Settings reference](../../guides/feeds.md#settings-reference)). It answers the view.
  - Objects merge, `null` clears a key, `sites` replaces the list.
  - `dryRun: true` (or `?dryRun=1`) returns the view as it would be, with `preview`, and `customPreview` for each custom feed in the change (the first 5 items):

    ```text
    [{ name, site, lang, enabled, total, shown, items,
       bodies: { xml?, json?, csv? }, problems }]
    ```

  - Errors: `400 invalid_feed_settings` (also an unknown field path: the hint lists the type's paths), `409 feed_locked`, `409 feed_private_type`, `409 feed_no_urls`, `400 private_address` (the WebSub hub).
- **GET `/p/:projectId/v1/feeds/:dataset`**: the query takes `site` (else the first site), `lang`, `scope` (`site`, `type`, `term`, `author`), `offset` and `limit` (default 500, at most 5,000).
  - `path` (and `host`) gives the feeds to advertise on that page: the site's feed in its language, the type's on its items and archive, a term's or author's own on their page.
  - Without `path`, the answer also has the custom feeds: `custom: [{ key, name, site, lang, tag, type, title, limit, urls: { xml, json, csv } }]`.

  ```text
  { site, servedFrom, formats, hub, total, offset, limit, next,
    feeds: [{ key, scope, site, lang, tag, type?, ref?, title, homeUrl, limit,
      fullContent, itemTypes,
      urls: { rss: { url, website, separe, type }, atom: { … }, json: { … } } }] }
  ```

  `url` is the feed's self link: the website URL, or Separe's when Separe serves the site's feeds.
- **GET `/p/:projectId/v1/feeds/:dataset/feed.xml`** (and `.atom`, `.json`): `?site=&lang=` and one of `type=`, `term=` (a term's document id) or `author=` (an author's document id); none is the site-wide feed. `origin=` sets the website origin for a site without a URL.
  - The `Content-Type` is `application/rss+xml`, `application/atom+xml` or `application/feed+json` (with `charset=utf-8`).
  - Public datasets: `Cache-Control: public`, `ETag`, `Last-Modified` (the newest item's modified date), `Cache-Tag` with `separe:<projectId>:feeds`, and `304` to `If-None-Match` or `If-Modified-Since`. A private dataset needs `content:read` and answers `private, no-store`.
  - `Link` names the self URL and, with a WebSub hub, the hub.
  - No such feed (the type, terms, authors or the format is off): `404 feed_not_found` with what is on in the hint.
- **GET `/p/:projectId/v1/feeds/:dataset/feed`**: `?path=` (required): the feed's website path, such as `/blog/feed.xml`, `/de/feed.json` or `/topics/design/feed.atom`; the format comes from the extension. `host=` picks a language on its own domain. One rewrite on the website covers every feed ([Serve the feeds on your website](../../guides/feeds.md#serve-the-feeds-on-your-website)).
- **GET `/p/:projectId/v1/feeds/:dataset/at/*`**: the same, with the website path after `/at` (`…/at/blog/feed.xml`), for rewrites that cannot put a path into a query string. The query keeps `site`, `host` and `origin`; any other parameter (the `?lang=` of strategy `query`) belongs to the website path.
- **GET `/p/:projectId/v1/feeds/:dataset/custom/:file`**: a [custom feed](../../guides/feeds.md#custom-feeds): `:file` is `<name>.xml`, `<name>.json` or `<name>.csv`; `?site=&lang=` (else the first site and its default language).
  - The `Content-Type` is `application/xml`, `application/json` or `text/csv` (with `charset=utf-8`); CSV adds `Content-Disposition: inline; filename="<name>.csv"`.
  - Caching as for the feeds above: `ETag`, `Last-Modified`, `304`, `Cache-Tag` with the type's tag; `Link` names the self URL and the WebSub hub.
  - The website path works through `…/feed?path=/feeds/<name>.csv` and `…/at/feeds/<name>.csv` too.
  - No such feed, or a format it does not serve: `404 feed_not_found`.

## Translations

Types with `"i18n": "document"` keep one document per language (`_lang`, `_translationOf`). The `separe.action.document.translate` action creates a linked translation draft; see [Localization: the translate action](../../guides/localization.md#the-translate-action).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/data/translations/:dataset?type=` | `content:read` | Status matrix: for each source document, which locales are up to date, outdated or missing. |
| GET | `/p/:projectId/v1/data/translations/:dataset/:id` | `content:read` | One translation group. |

Both list only documents you may read. A private translation of a public document shows as missing to a token without the private grant.

## Translation workflow

Bulk translation jobs, the review queue and the glossary. Dataset-bound routes take `?dataset=` or `dataset` in the body (default: the project's default dataset). Guide: [Localization: translation workflow](../../guides/localization.md#translation-workflow).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/translation` | `content:read` | Overview: provider settings, translatable types, glossary size, recent jobs, items in review. |
| GET | `/v1/projects/:projectId/translation/settings` | `content:read` | `{ defaultProvider, providers[{ name, title, description, ready, reason?, deferred }], updatedAt }`. |
| PATCH | `/v1/projects/:projectId/translation/settings` | `admin` | `{ defaultProvider?: "llm" \| "agent" \| null, dryRun? }`. `null` is the automatic choice. `404 unknown_provider`, `400 bad_request` for another field. |
| GET | `/v1/projects/:projectId/translation/jobs` | `content:read` | Jobs with `counts` per item status and `progress`. `?status=`, `?limit=` (default 50, max 200). Jobs of a type you may not read are left out, and `selection.ids` lists only documents you may read. |
| POST | `/v1/projects/:projectId/translation/jobs` | `content:write` | Start a job: `{ type?, ids?, sourceLocale?, targetLocales?, scope?, provider?, dryRun? }`. |
| GET | `/v1/projects/:projectId/translation/jobs/:id` | `content:read` | One job with its items: only documents the caller can read (private documents need the type's private grant). `createdByLabel` is `null` for tokens without `admin` when it would be an email. |
| POST | `/v1/projects/:projectId/translation/jobs/:id/cancel` | `content:write` | Cancel open items. `409 job_finished`. |
| POST | `/v1/projects/:projectId/translation/jobs/:id/resume` | `content:write` | Run failed and cancelled items again as the caller. |
| GET | `/v1/projects/:projectId/translation/work` | `content:read` + `content:write` | Agent provider: items waiting for a translation with their segments, glossary and instructions. `?job=`, `?limit=` (default 5, max 50). |
| POST | `/v1/projects/:projectId/translation/jobs/:id/submit` | `content:write` | `{ documentId, locale, translations: { "<segment id>": "text" }, dryRun? }`. `422 translation_incomplete`, `409 item_not_waiting`. |
| GET | `/v1/projects/:projectId/translation/review` | `content:read` | Items waiting for a decision, with glossary issues. `?job=`. |
| POST | `/v1/projects/:projectId/translation/review` | `content:write`; `content:publish` to publish, and for tokens to accept | `{ decision: "accept" \| "publish" \| "reject", items: [{ jobId, documentId?, locale? }], dryRun? }`. Accept keeps the drafts; publish makes the whole drafts live, also of a named item accepted before; reject discards new translations and restores localized values. Per-item `results` with `outcome` and `error`. |
| GET | `/v1/projects/:projectId/translation/glossary` | `content:read` | Glossary entries. `?source=`. |
| POST | `/v1/projects/:projectId/translation/glossary` | `content:write` | Add an entry → `201 { entry }`. |
| PUT | `/v1/projects/:projectId/translation/glossary/:id` | `content:write` | Change an entry → `{ entry }`. |
| DELETE | `/v1/projects/:projectId/translation/glossary/:id` | `content:write` | → `{ deleted: 1 }`. |

- **POST `/v1/projects/:projectId/translation/jobs`**: answers `201` with the job. `dryRun` returns `{ items, estimate, preview, skipped }`.
- **POST and PUT `…/translation/glossary[/:id]`**: the body is `{ term, sourceLocale?, translations?, doNotTranslate?, caseSensitive?, note?, dryRun? }`. Errors: `409 glossary_term_exists`, `422 glossary_empty`.

## UI dictionary

Site UI strings per language: one entry per key with a message per language, a string with `{name}` placeholders or plural forms `{ "one": "…", "few": "…", "other": "…" }`. See [Localization: UI dictionary](../../guides/localization.md#ui-dictionary).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/i18n/dictionary?q=&prefix=&status=` | `content:read` | The dictionary entries, issues and counts. |
| PUT | `/v1/projects/:projectId/i18n/dictionary` | `content:publish` | `{ entries: { "<key>": { messages?, description?, status? } \| null }, replace?, dryRun? }` → `{ created, updated, deleted, missing?, issues }`. `null` deletes a key. |
| GET | `/v1/projects/:projectId/i18n/dictionary/types` | `content:read` | TypeScript: `DictionaryKey` union and `DictionaryParams` (placeholders per key). |
| GET | `/p/:projectId/v1/i18n/dictionary?locale=&prefix=` | public when the default dataset is public, else `content:read` | Delivery. With `locale` (or `lang`): `{ locale, tag, dir, chain, messages, fallbacks, missing }`, following the language's fallback chain. |
| POST | `/p/:projectId/v1/i18n/dictionary/missing` | `dictionary:register` (`content:publish` includes it) | Register keys a website uses but the dictionary lacks ([auto-register](../../guides/localization.md#auto-register-strings-from-your-frontend)). `separe deploy` uses it for `i18n.extract`. |

- **GET `/v1/projects/:projectId/i18n/dictionary?q=&prefix=&status=`**: the dictionary.

  ```text
  {
    languages, defaultLanguage,
    entries: [{ key, description, messages, updatedAt, updatedBy, status, source, createdAt }],
    issues,
    counts: { new }
  }
  ```

  - `issues` are `missing_translation`, `placeholder_mismatch` and `unknown_locale`.
  - `status` is `new` (auto-registered, not reviewed) or `reviewed`.
  - `source` is `manual`, `auto` or `extract`.
  - `?status=new` lists only the new keys, `?status=reviewed` the reviewed ones. Another value is `400 bad_request`.
- **PUT `/v1/projects/:projectId/i18n/dictionary`**:
  - Messages merge per language. `null` removes a language or a key; `missing` lists keys to delete that were not there. It is the one write: there is no `DELETE` route for a key.
  - All or nothing: `422 invalid_dictionary`.
  - `status: "reviewed"` clears the "new" mark.
- **GET `/p/:projectId/v1/i18n/dictionary?locale=&prefix=`**: without `locale`, the answer is `{ languages, defaultLanguage, entries }`. Cached and ETagged like queries (`Cache-Tag: separe:<projectId>:dictionary`). `422 unknown_locale` for a language the project does not have.
- **POST `/p/:projectId/v1/i18n/dictionary/missing`**: creates only missing keys. Audited as `dictionary.register`.

  ```text
  { keys: ["nav.contact" | { key, defaultValue?, description?, params? }], source?: "auto" | "extract", lang?, dryRun? }
  → { dryRun, lang, created, existing }
  ```

  - `?dryRun=1` works too.
  - New keys get `defaultValue` as the text in `lang` (default: the default language), `status: "new"` and `source`.
  - It never changes an existing key, and returns key names only.
  - All or nothing: `422 invalid_dictionary` with `details[]`.
  - Limits: at most 100 keys per request (`413 too_large`), 1000 keys waiting in "new" (`409 dictionary_new_limit`), and 30 requests per minute per credential (`429 rate_limited`, `Retry-After`).

A change purges the CDN tag `separe:<projectId>:dictionary` (when a purge is configured) and sends a `published` webhook with `{ "_id": "separe.dictionary", "_type": "separe.dictionary" }`; `separe/next/revalidate` maps it to the tag.

## Redirects

Managed redirects per dataset. Reading needs `content:read` on the dataset. Changes go live at once, so they need `content:publish`, and a frozen dataset refuses them (`409 dataset_frozen`). Guide: [URLs and routing: redirects](../../guides/urls-and-routing.md#4-unique-urls-and-redirects).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/redirects/:dataset?site=&q=&auto=` | `content:read` | `{ redirects, settings, loops, chains, shadowed }`. |
| POST | `/v1/projects/:projectId/redirects/:dataset` | `content:publish` | Create one → `201 { redirect, warnings }`. |
| PATCH | `/v1/projects/:projectId/redirects/:dataset/:id` | `content:publish` | Partial update (`dryRun`). Editing an automatic redirect makes it manual. |
| POST | `/v1/projects/:projectId/redirects/:dataset/delete` | `content:publish` | Delete one or several: `{ ids, dryRun? }` → `{ deleted, missing }`. |
| POST | `/v1/projects/:projectId/redirects/:dataset/import` | `content:publish` | Import redirects from CSV, JSON or documents. |
| GET | `/v1/projects/:projectId/redirects/:dataset/export.csv` | `content:read` | CSV: `from,to,status,match,site,lang,enabled,note`. |
| GET | `/v1/projects/:projectId/redirect-settings` | `content:read` | `{ settings: { auto?: boolean, autoStatus?: 301 \| 308 } }`: add a redirect whenever a published URL changes. |
| PATCH | `/v1/projects/:projectId/redirect-settings` | `admin` | Change the keys sent, `{ auto?, autoStatus? }` (or `{ settings: { … } }`); `null` clears one → `{ settings }`. |

- **POST `/v1/projects/:projectId/redirects/:dataset/import`**: all or nothing. Returns `{ created, updated, deleted, unchanged, errors, warnings }`. The body is one of:
  - `{ csv }`;
  - `{ redirects: [...] }`;
  - `{ fromType: "redirect", fields? }`: the published documents of a redirect type. `fields` maps other field names: `{ "from": "source", "to": "destination", "permanent": "permanent" }` are the defaults. `404 not_found` when the type has no published documents.

  Each also takes `mode` (`merge`, the default, or `replace`) and `dryRun`. At most 10,000 redirects per import (`413 too_large`).
- **GET `/v1/projects/:projectId/redirects/:dataset?site=&q=&auto=`**: `auto=true` lists the automatic redirects, any other value the manual ones. A redirect:

  ```text
  { id, from, to, status, match, site, lang, enabled, auto, docId, note,
    position, createdAt, updatedAt }
  ```

- **POST `/v1/projects/:projectId/redirects/:dataset`**: the body:

  ```text
  { from, to, status?: 301 | 302 | 307 | 308, match?: "exact" | "regex",
    site?, lang?, enabled?, note?, dryRun? }
  ```

  `status` defaults to `308`. Errors: `409 redirect_loop`, `409 redirect_exists`, `422 invalid_redirect`.
