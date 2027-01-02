---
updated: 2027-01-02
---

# SEO

Set up page metadata, the sitemap and robots.txt for search engines, and check pages with the content analysis. For AI answer engines (`llms.txt`, Markdown pages, AI crawlers), read [AI visibility (GEO)](geo.md).

In the Studio: [Titles, descriptions and share images](../manual/seo.md).

Separe has a built-in **SEO plugin** with three parts, each with its own switch:

- **Search** (`seo.search`, on): this guide.
- **AI visibility** (`seo.ai`, on): `llms.txt`, Markdown pages and the rules for AI crawlers ([AI visibility](geo.md)).
- **Share images** (`seo.images`, off until you turn it on): share cards drawn from a template ([Share images](share-images.md)).

Search gives you:

- an `seo` field type;
- **site defaults** in your own site settings: site name, title template, homepage description, share image and organization;
- one list of the content types it applies to: public types with a URL by default, never private types;
- one metadata cascade for every page: documents, the homepage, archives and app routes;
- a Yoast-style content analysis next to the editor, with search and social previews;
- sitemap and robots.txt rules;
- one **SEO** page in the sidebar: the site audit, AI visibility and Share images, with the Search insights tab of the optional plugin next to them;
- WebSite, Organization and JSON-LD presets;
- Next.js helpers for the root layout and `generateMetadata`;
- MCP tools that audit a page or the whole site, explain where every value comes from and suggest fixes.

It ships with the server and is **on for every project by default**, like Sanity's Structure and Vision plugins inside the `sanity` package. It is written with the public [plugin API](../extending/plugins.md) only, so it is also a reference example for plugin authors ([`plugins/seo`](../../plugins/seo/README.md)).

> **After publishing.** To see how pages do in Google (clicks, impressions, positions and queries from Search Console) and which pages should link to each other, add the optional [SEO insights](seo-insights.md) plugin. It never repeats the on-page analysis.

**On this page**

- [Pages](#pages)
- [Settings explained on other pages](#settings-explained-on-other-pages)
- [Quick start](#quick-start)
- [The SEO page](#the-seo-page)
- [Which types get SEO](#which-types-get-seo)
- [Site defaults and the homepage](#site-defaults-and-the-homepage)
- [The seo field](#the-seo-field)
- [SEO in several languages](#seo-in-several-languages)
- [The share image](#the-share-image)
- [Content analysis](#content-analysis)
- [Search and social previews](#search-and-social-previews)
- [Common recipes](#common-recipes)
- [FAQ](#faq)
- [Turn it off](#turn-it-off)

## Pages

- [SEO: Next.js helpers](seo/nextjs.md): the metadata helpers for the root layout and `generateMetadata`, the meta route and the site route.
- [SEO: structured data (JSON-LD)](seo/structured-data.md): WebSite, Organization and the JSON-LD presets, breadcrumbs, authors, corrections, news articles and live blogs, paywalled content, product variants and ratings.
- [SEO: sitemaps and robots.txt](seo/sitemaps.md): the sitemap, where it is served, its settings per site, preview and validation, robots.txt and the Google News sitemap.
- [SEO: broken links](seo/links.md): links that lead nowhere or redirect, the check of links to other websites, and redirects for pages that moved.
- [SEO: settings, agents and HTTP routes](seo/settings-and-agents.md): the plugin's settings at each level and as code, the MCP tools and a typical agent loop, and the HTTP routes.

## Settings explained on other pages

The plugin's settings link here for **Learn more**. These are explained on the other SEO pages:

### Sitemap

The sitemap of every page of the route index, where it is served, its settings per site, and preview and validation: [SEO: sitemaps and robots.txt](seo/sitemaps.md#sitemap).

### robots.txt

The robots rules of a site, as JSON for Next.js and as text: [SEO: sitemaps and robots.txt](seo/sitemaps.md#robotstxt).

### Google News sitemap

The news sitemap of a publisher's recent articles, off until a site lists its news types: [SEO: sitemaps and robots.txt](seo/sitemaps.md#google-news-sitemap).

### Links

Links that lead nowhere, and what the daily check of links to other websites does: [SEO: broken links](seo/links.md#check-links-to-other-websites).

### Paywalled content

Marking the part of a page that is behind a paywall, so showing crawlers the full text is not taken for cloaking: [SEO: structured data](seo/structured-data.md#paywalled-content).

### Verification codes

The meta tags that verify a domain with Google Search Console, Bing, Yandex, Pinterest and Facebook, admin-only on purpose: [SEO: settings, agents and HTTP routes](seo/settings-and-agents.md#verification-codes).

## Quick start

1. Add the `seo` field to every document type that has a page. Add a `seoSite` field to your site settings singleton (one per site with `singleton: 'perSite'`), the Sanity way:

   ```ts
   defineType({
     name: 'post', type: 'document',
     groups: [
       { name: 'content', title: 'Content', default: true },
       { name: 'seo', title: 'SEO' },
     ],
     fields: [
       defineField({ name: 'title', type: 'string' }),
       defineField({ name: 'slug', type: 'slug' }),
       defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }),
       defineField({ name: 'seo', type: 'seo', group: 'seo' }),
     ],
   })

   defineType({
     name: 'siteSettings', type: 'document', singleton: 'perSite', title: 'Site settings',
     groups: [{ name: 'seo', title: 'SEO' }],
     fields: [
       defineField({ name: 'siteName', type: 'string', localized: true }),
       defineField({ name: 'seo', type: 'seoSite', group: 'seo' }),
     ],
   })
   ```

2. Give the page types a permalink in **Settings › Languages & URLs**, so pages have URLs (see [URLs and routing](urls-and-routing.md)). Pick a front page there.
3. Fill in **Content › Site settings › SEO** (site name, tagline, description, share image, logo) and publish it. The **SEO** tool page's **Site defaults** tab checks it and previews the homepage.
4. Open a document and its **SEO analysis** tab. Scores, checks with fixes, and previews update as you type. Empty fields of the `seo` field show what the page inherits.
5. In the website, use the [Next.js helpers](seo/nextjs.md#metadata-and-nextjs): `seo.siteMetadata()` in the root layout, `seo.metadata()` in pages, and `seo.robots()` and `seo.sitemap()`.

An agent does the same with `seo_settings_check`, `seo_meta { explain: true }`, `seo_audit` and the core edit tools (see [Agents](seo/settings-and-agents.md#agents-and-mcp-tools)).

## The SEO page

**SEO** in the project sidebar (**Insights** section) opens one page for everything about search and AI answer engines. Its tabs are the three parts of this plugin and the SEO insights plugin:

- **Audit** (the part Search): how the pages score, the site defaults search engines see, and the sitemap and robots.txt your website serves.
- **Search insights** ([SEO insights](seo-insights.md)): clicks, impressions and positions from Google Search Console, while that plugin is on.
- **AI visibility** ([AI visibility (GEO)](geo.md), a part of this plugin): llms.txt, Markdown pages, AI crawlers and citation readiness.
- **Share images** ([Share images](share-images.md), a part of this plugin): the share card of every page, and its look.

![The SEO page: the tabs Audit, Search insights, AI visibility and Share images on top, the SEO audit with the average score, the issues across the site and the score of every page](../images/studio-seo.png)

Each tab has its own address, so you can link to it and reload it. On a phone the tab strip scrolls sideways and fades at the edge where more tabs follow. Each part and the SEO insights plugin have a switch of their own in **Settings › Modules & plugins**. While Search is off in a project, the other tabs show as entries of their own in the Insights section.

The **Audit** tab has five views:

- **Pages**: the average score and every page, worst first.
- **Links**: links on your pages that lead nowhere or redirect, and the pages they are on ([broken links](seo/links.md)).
- **Site defaults**: the [site defaults](#in-the-studio) per site and language.
- **Sitemap**: the URLs `sitemap.xml` lists, the pages left out and why. In a project with several sites, also the sitemap settings of all sites and of each site ([Sitemap settings per site](seo/sitemaps.md#sitemap-settings-per-site)).
- **Robots**: the robots.txt your website serves.

On the project dashboard, the **SEO score** widget shows the same audit in short: the average score, how many pages are good, need work or are poor, the common issues and the weakest pages. It shows where the plugin is on ([Dashboards](dashboards.md)); agents read it with `get_widget_data { widget: "seo.score" }`.

SEO's settings are in **Settings › Modules & plugins › SEO › Configure** ([Settings](seo/settings-and-agents.md#settings)); **Settings** in the page's header opens them. The one exception is the sitemap of a project with several sites: the **Sitemap** view edits its settings per site, next to the preview.

## Which types get SEO

One list says which document types the SEO features apply to. Every feature reads it:

- the **SEO analysis** tab and its score in the editor;
- the inputs of the `seo` field;
- the site audit, and the `seo.score` warning;
- the sitemap, with the per-type sitemap settings;
- the MCP tools and the editor routes.

The list is decided in this order:

1. **Private types never get SEO.** That covers the editorial handbook, every form's submissions and any type with `visibility: 'private'`. Nothing turns it on, not even the schema ([private types](access-control/private-content.md#private-types)). A type with `perDocumentVisibility` is not a private type: its public documents get SEO, and its [private documents](access-control/private-content.md#private-documents) are left out of sitemaps and get no metadata on the website.
2. **Code**: the type's `options.seo` in the schema. `false` turns SEO off and `true` turns it on. It wins over the settings, and the Studio shows it locked as **Set in code**.
3. **The admin's list**: the `appliesTo` option. It holds only the types that differ from the default.
4. **The default**: on for types with a URL, meaning a permalink pattern for the project or one of its sites in **Settings › Languages & URLs**. Off for the rest, such as the site settings singleton or authors without pages.

The default follows the routing because a type with a URL is what search engines find. A type without a URL has no page to rank.

### Add SEO to a taxonomy or any other type

A term page, such as a category or a topic page, ranks like any other page, so give it SEO the way posts and pages have it. In the Studio:

1. Give the type a URL: in **Settings › Languages & URLs**, add a permalink pattern such as `/categories/{slug}`. SEO now applies to the type by default.
2. Open the type in **Schema** and click **Open in builder**.
3. Click **Add field** and pick **SEO**. The field goes to its own **SEO** tab. A type without tabs also gets a **Content** tab with its other fields.
4. Save. The type's editor gets the SEO fields and the **SEO analysis** tab.

A schema managed in code adds the field in its code: `defineField({ name: 'seo', type: 'seo', group: 'seo' })` (see [Quick start](#quick-start)). A type without a URL can still get SEO: switch it on in the **Content types** list below.

In the demo, topics and categories have SEO: the categories on their own **SEO** tab. A category's built-in description is the lead of the category page and the fallback for its meta description.

### Change the list in the Studio

Admins switch types in **Settings › Modules & plugins › SEO › Configure › Content types**. The list is grouped like **Content**, so it reads like the navigation editors use:

- **Groups and order** come from the project's [Content structure](structure.md): its folders, titles and icons. Without a custom structure, the generated default is used, the same one Content shows.
- **Titled dividers** become small sub-headings inside their folder.
- **A type in several places** shows once, in the first place Content shows it.
- **Types the structure does not reach** go into a last **Other types** group.
- **Each group** shows how many of its types get SEO, for example "2 of 6 get SEO". Click it, or press <kbd>Enter</kbd> on it, to collapse it.
- **Groups of private types only**, such as **Other types** when it holds only form types, start collapsed and show the crossed-out eye of private types.
- **Collapsed groups are remembered** for each screen, in this browser.

Each row shows the structure's title (**Blog posts**). Under it are the type's title and name (**Blog post · post**) and why it is on or off. Private types show the lock and stay off. Types the schema decides show **Set in code**.

### Change the list in code

```ts
// No SEO for this type
defineType({ name: 'thankYou', type: 'document', options: { seo: false }, fields: [/* … */] })

// SEO on, with the type's sitemap values
defineType({
  name: 'landing', type: 'document',
  options: { seo: { sitemap: { priority: 0.9, changefreq: 'weekly' } } },
  fields: [/* … */],
})
```

- `options.seo` is `true`, `false`, or an object, which means on.
- The object takes `sitemap`. `false` keeps the type's pages out of the sitemap while it keeps SEO. `{ priority, changefreq }` sets its sitemap values.
- The deploy refuses `options.seo` on a private type, and any other key (`422 invalid_schema`).

### What happens to a type that is off

- No **SEO analysis** tab or score in its editor. Its `seo` field shows why instead of its inputs. Values already saved stay in the document.
- Its pages and its archive leave the sitemap (reason `seo_off`) and the audit.
- `seo_audit`, `GET /analyze`, `GET /context` and `GET /audit?type=` answer `422 seo_not_applicable` with a hint.
- Its pages still get their `<head>` from `GET /meta`, built from the document and the site defaults. Its own `seo` fields are not used, and the answer has `applies: false`.

A private type gets none of this: `GET /meta` answers `404 not_found` for its documents, even for a token that may read them.

## Site defaults and the homepage

Every value in a page's `<head>` comes from one cascade. Empty values fall through to the next level. The resolver records which level each value came from (its **source**), so the Studio, agents and the website always agree.

The levels, from the first one read to the last:

1. **The page**: the document's `seo` field and its own fields (`title`, `excerpt`, `mainImage`, …). Editors edit it.
2. **The content type**: `seoSite.types[]` in the site settings. It holds a type's title template, archive title and description, share image, `noIndex` and Open Graph type. Editors edit it.
3. **The app route**: `seoSite.pages[]` in the site settings. It holds the title, description, share image and `noIndex` of a page the app renders without a document, such as `/contact` or `/search`. Editors edit it.
4. **The site**: the `seoSite` field of the site settings singleton. There is one document per site, translated with field-level `localized` fields. Editors edit it.
5. **Built in**: separator `–`, title template `{title} {sep} {siteName}`, and `max-image-preview: large`.

Plugin options (**Settings › Modules & plugins › SEO › Configure**) hold only technical and admin-only values: verification codes, sitemap and robots rules, and analysis limits ([Settings](seo/settings-and-agents.md#settings)).

### seoSite

Add it to the singleton that already holds the site name and navigation. The plugin finds it by its field type.

When two singletons have one, pin it with the `settingsType` option (`{ type: 'siteSettings', field: 'seo' }`). Until then, `seo_settings_check` reports `ambiguous_site_settings`.

The fields:

- **`siteName`**: the brand next to every result, in titles (`{siteName}`), `og:site_name`, and the WebSite and Organization markup. Empty: the settings document's own `siteName`, `title` or `name` field.
- **`alternateName`**: another name people use.
- **`tagline`**: makes the homepage title. An empty tagline uses the settings document's own `tagline`.
- **`kind`**: Organization or Person.
- **`logo`**: at least 112 × 112 px (validator `seo.logo`).
- **`sameAs`**: profile URLs.
- **`legalName`, `email`, `telephone`**: under Organization details.
- **`founder`**: `{ name, url }`, also under Organization details. The URL is optional. It becomes the Organization's `founder` (a `Person`); a site that represents a person leaves it out.
- **`titleTemplate`, `separator`**: the template takes `{title}`, `{sep}`, `{siteName}` and `{tagline}`. `%s` is an alias of `{title}`. Validator `seo.titleTemplate`: it needs `{title}` and refuses unknown variables.
- **`description`**: the homepage's meta description, and the social description of pages without one. Ordinary pages never repeat it as their meta description. Without one, search engines write a snippet from the page.
- **`image`**: the share image, 1200 × 630 px (validator `seo.shareImage`).
- **`xHandle`**: `twitter:site`.
- **`robots`**: `maxImagePreview` (default `large`) and `maxSnippet`.
- **`types[]`**: per type, `titleTemplate`, `archiveTitle`, `archiveDescription`, `image`, `noIndex`, `noIndexArchive` and `ogType`.
- **`pages[]`**: per [app route](#app-routes) (type `seoSitePage`), `route`, `title`, `description`, `image` and `noIndex`.

Text fields are localized. Each language root gets its own site name, tagline and description, with the project's language fallbacks. Projects with [sites](multisite.md) have one settings document per site (`siteSettings--<site>`).

### Field by field

How each output is resolved. Arrows read "else".

- **`<title>`**
  - Homepage: front page `seo.metaTitle` (as written) → `{siteName} {sep} {tagline}` → `{siteName}`.
  - Other pages: `seo.metaTitle` (as written) → the type's template → the site template, around the document title.
    The document title is the field the type names its documents by: the title field of its editor, else the one `preview.select.title` names, else the first of `title`, `name`, `label`, `heading`, `headline` and `siteName` that the type has. When it is empty: `title`, `name`, `headline` or `heading`.
  - Archive (`/blog`): the site template around `archiveTitle`, else the type's title.
  - App route (`/contact`): `pages[].title` (as written) → the site template around the route name.
  - A language root without a front page: like the homepage.
- **Meta description**
  - Homepage: `seo.metaDescription` → summary field → site description → first paragraph.
  - Other pages: `seo.metaDescription` → summary field → first paragraph.
  - Archive: `archiveDescription`.
  - App route, or a root without a front page: `pages[].description` → site description.
- **`og:image`, `twitter:image`**
  - Homepage: `seo.ogImage` → generated card → featured image → main image → site image.
  - Other pages: `seo.ogImage` → generated card → featured image → main image → type image → site image.
  - The generated card counts only when [Share images](share-images.md) is on and the type gets cards.
  - See [The share image](#the-share-image).
  - Archive: type image → site image.
  - App route, or a root without a front page: `pages[].image` → site image.
- **`og:description`**: everywhere `seo.ogDescription` → meta description → site description.
- **`og:type`**
  - Homepage, archive, app route and a root without a front page: `website`.
  - Other pages: `types[].ogType` → `article` for post, article, news and blog types → `website`.
- **robots**
  - Homepage: `seo` flags → site defaults.
  - Other pages: `seo` flags → `types[].noIndex` → site defaults.
  - Archive: `types[].noIndexArchive` → site defaults.
  - App route, or a root without a front page: `pages[].noIndex` → site defaults.
- **canonical, hreflang**: from the route ([URLs and routing](urls-and-routing.md#8-sitemaps-and-hreflang)). `seo.canonical` wins. A relative one is resolved against the site URL.
- **`og:locale`, `og:locale:alternate`**: the language tag (`en-US` → `en_US`) and the other languages of the page.
  - Open Graph wants a language and a territory. A tag without a region gets the language's main territory (`en` → `en_US`, `de` → `de_DE`, `sk` → `sk_SK`).
  - Languages spoken in several countries without a clear first one, such as `pt`, `zh` or `ar`, get no `og:locale`. Give the language a `tag` with a region in **Settings › Languages & URLs** (for example `pt-BR`) to set it ([Languages & URLs](localization.md#languages--urls)).
- **JSON-LD**
  - Homepage: `WebSite` and `Organization`/`Person` with `@id`s, plus the page's presets.
  - Other pages: the presets, and the Article of [AI visibility](geo.md#faq-how-to-and-author-data) (publisher: the site identity).
  - Archive, app route, or a root without a front page: none.

Rules:

- An editor's meta title is never wrapped in a template.
- The homepage never gets a type template, so a front page titled "Home" does not become "Home · Acme". To set its title by hand, write the front page's own meta title.
- A template drops separators next to an empty variable (`"Post · "` → `"Post"`).
- A colon separator attaches to the word before it, with a space after: `About: Acme`, `Acme: Good coffee`. The other separators keep a space on both sides (`About – Acme`). The same rule makes the `title.template` of [the site route](seo/nextjs.md#the-site-route) (`%s: Acme`).

### App routes

Pages that your app renders itself, without a document behind them, get their metadata from `seoSite.pages[]`. Examples are a contact form, search results or a thank-you page.

```json
{
  "seo": {
    "pages": [
      {
        "_key": "contact", "_type": "seoSitePage", "route": "/contact",
        "title": { "en": "Contact us · Acme" },
        "description": { "en": "Visit the roastery, call us or write." }
      },
      { "_key": "search", "_type": "seoSitePage", "route": "/search", "noIndex": true }
    ]
  }
}
```

The fields:

- **`route`**: a key of `pathnames` (**Settings › Languages & URLs**, such as `/contact` with a translated `/de/kontakt`), or any path the app serves without the language prefix (`/search`). Validator `seo.pageRoute`: it starts with `/`.
- **`title`**: the search result title, used as written (localized). Empty: the route name through the title template (`/contact-us` → "Contact us – Acme").
- **`description`**: the meta description (localized). Empty: the site description.
- **`image`**: the share image. Empty: the site's.
- **`noIndex`**: robots `noindex`, and the URL leaves the sitemap.

How routes match:

- A `pathnames` route matches in every language by its key.
- A plain path matches the language-relative path, so `/search` also serves `/de/search`. `GET /meta?path=/de/search` works even though the route index has no such page.
- Paths that no entry lists stay `404 not_found`.
- The first entry for a route wins.
- An entry whose path belongs to a document, an archive or a language root is ignored, because those pages have their own SEO fields.
- `seo_settings_check` reports `page_route_invalid`, `page_route_duplicate` and `page_route_not_app`.

With `?explain=1`, sources of the `page` level read "Site settings › SEO › App routes › /contact › Meta title". The answer's `page` names the entry (`{ route, index }`).

### The homepage

The homepage is the language root. It is the front page document (**Settings › Languages & URLs › front page**), or, without one, the root itself (route kind `root`).

It is edited like any page. Its **SEO analysis** tab says "Homepage of …", previews the homepage title and lists the markup it gets.

The homepage of each language root gets:

- `WebSite`, with `name`, `alternateName`, `url`, `description` (the site `description`), `inLanguage` and the publisher;
- the `Organization` or `Person`, with `logo`, `sameAs`, `legalName` and `founder`.

Their `url` and `@id` stay on the site's origin (`https://example.com/#website`), also for `/de`, because Google reads one site name per domain. A site on its own domain, or a language on its own domain, gets its own.

### In the Studio

- **Content › Site settings › SEO**: the defaults, per site and language. No admin rights needed.
- **SEO › Audit › Site defaults**: per site and language. It shows:
  - where the defaults live;
  - a checklist with fixes: site name, homepage title, description, share image, logo, templates, X handle, app routes, whether the website can read them, and verification codes;
  - a Google result and share-card preview of the homepage;
  - the defaults in effect.

  Without a `seoSite` field, it explains how to add one, with the schema snippet and a prompt for your agent.
- **SEO › Audit › Site defaults › App routes**: the [app routes](#app-routes) of the site, edited in place.
  - Add a route, or pick one of the project's `pathnames`.
  - Write its title and description in the selected language, or hide it from search engines.
  - Reorder and remove rows.
  - Each row previews the search result as you type and says where the title and description come from.
  - **Save draft** writes the site settings draft (`content:write`). **Save and publish** publishes it (`content:publish`).
  - The share image of a route is set in the site settings form.
- **Settings › Modules & plugins › SEO › Configure**: which document types get SEO, with a switch per type ([Which types get SEO](#which-types-get-seo)). The **Sitemap and robots.txt** page lists the types that get SEO and have a URL, grouped the same way, with a change frequency and a priority per type. Whether the sitemap lists a type is set in **Settings › Languages & URLs**.
- **The `seo` field** shows what each empty field inherits as its placeholder, with "Inherited from Site settings › SEO › Title template" (or the type defaults, or the document's own title or image). Typing overrides it for the page. **Use the inherited value** empties the field again.

A private settings type is invisible to anonymous website calls, which then get the built-in defaults. `seo_settings_check` reports `settings_type_private`. Keep the settings type public, or call the SEO routes with a token that may read it.

## The seo field

`seo` is an object type the plugin adds to every project where it is enabled. Empty fields fall back to the document and the settings, so editors fill only what they want to change.

In field-level types, its texts are per language and its settings are shared. See [SEO in several languages](#seo-in-several-languages).

- **`metaTitle`** (string): used as written. Empty: the document title through the type or site title template. On the homepage: the site name and tagline. Validator `seo.metaTitle` warns above about 580 px.
- **`metaDescription`** (text): empty falls back to `excerpt`, `summary` or `description`, then the first paragraph. On the homepage, the site description comes first. Validator `seo.metaDescription`: 120–156 characters.
- **`focusKeyphrase`, `synonyms`** (string, string[]): the phrase the analysis looks for.
- **`canonical`** (url): only for duplicates. The absolute URL of the original. The page then leaves the sitemap.
- **`noIndex`** (boolean): robots `noindex`, and the page leaves the sitemap. `noindex` (lower case) is read too.
- **`noFollow`** (boolean): robots `nofollow`.
- **`excludeFromSitemap`** (boolean): indexable, but not listed in `sitemap.xml`.
- **`robots`** (object): `noArchive`, `noImageIndex` (also drops the page's images from the image sitemap), `maxSnippet` and `maxImagePreview`.
- **`ogTitle`, `ogDescription`, `ogImage`** (string, text, image): the social card. They fall back to:
  - the meta title;
  - the description, then the site description;
  - the [generated card](share-images.md) when the type gets one, then the type's [featured image](#the-share-image), then a main image found by its name, then the type's and the site's share image.
- **`twitterCard`, `twitterImage`** (string, image): `summary_large_image` (default with an image) or `summary`.
- **`jsonLd`** (array of `seoJsonLd`): [structured data](seo/structured-data.md#structured-data-json-ld): WebPage, Product, ProductGroup, LocalBusiness, Event, BreadcrumbList, NewsArticle, LiveBlogPosting, JobPosting, RealEstateListing, RealEstateAgent, Custom.

The whole object also carries the type-level validator `seo.score`. It warns when the page scores under the `scoreThreshold` setting (default 50). Warnings never block publishing.

A project that already has its own `seo` object type keeps it, because a user type wins over a plugin type. The analysis reads the common field names (`metaTitle`/`title`, `metaDescription`/`description`, `noIndex`/`noindex`), and localized values in the editor's language.

## SEO in several languages

Read this when a field-level type (one document, values per language) has the `seo` field. Document-level types (one document per language, `i18n: "document"`) need nothing: each translation has its own `seo` field with one value each.

1. Open the document's **SEO** tab, or the `seo` field on **All fields**.
2. Pick the language in the editor's language switcher.
3. Write the meta title, description and keyphrase for that language. The SEO analysis tab and its score follow the language you edit.

### What is per language

These texts have a value per language:

- `metaTitle` and `metaDescription`;
- `focusKeyphrase` and `synonyms`;
- `canonical` (each language page has its own URL);
- `ogTitle` and `ogDescription`;
- the alt text of `ogImage` and `twitterImage`.

These settings are shared by every language:

- `noIndex`, `noFollow` and `excludeFromSitemap`;
- `robots`, `twitterCard` and `jsonLd`;
- the images themselves (`ogImage`, `twitterImage`).

In the Studio, the `seo` field has a language badge. Its dots show the languages that have SEO texts.

### A language without its own text

A missing text never falls back to another language's meta text. The page's cascade continues in its own language:

- the meta title becomes the document title in that language, through the title template;
- the meta description becomes the excerpt or first paragraph in that language.

Only an explicit fallback chain changes this. With `fallbacks: { "cs": ["de"] }` (**Settings › Languages & URLs**), a Czech page without a Czech meta title uses the German one.

Missing translations warn like other localized fields: `missing_translation` for the other languages, once one language has a text. The validators (`seo.metaTitle`, `seo.metaDescription`, `seo.canonical`) check each language.

### Where each language is read

- **The website**: `GET /plugins/seo/:pid/meta` and the Next.js helpers resolve the language of the path (`/de/beans`), or `?lang=` with an `id`. The `explain` labels name the language: "This page › SEO › Meta description (SK)".
- **The sitemap**: the canonical URL of each language decides whether that language's URL is listed.
- **GROQ**: `separe::locale(seo.metaTitle, $lang)` reads both a per-language value and a document-level one.
- **The analysis**: per language. Paths carry the language (`seo.metaTitle.de`), so a fix opens the right field. A keyphrase competes only with keyphrases in the same language.
- **Agents**: `seo_audit { id, lang }` analyses that language, and its suggestions write that language only (`seo.metaTitle.de`). `seo_audit { lang }` without `id` audits the pages in that language. `copy_locale_values { fromLang, toLang, fields: ["seo"] }` copies every SEO text from one language to another. The ✨ SEO action writes the language you edit.

## The share image

The share image is the `og:image` and `twitter:image` of a page. Pick it in this order:

1. **`seo.ogImage`**: the editor's choice for social cards.
2. **The generated card**: with [Share images](share-images.md) on for the type, a branded 1200 × 630 card with the title and the featured image inside it. A type with `options.og.prefer: 'image'` uses a document's own image first and the card only when it has none.
3. **The featured image**: the type's `featuredImage` field. See [Featured image](../reference/schema/types.md#featured-image).
4. **A main image by name**: the first of `mainImage`, `image`, `cover`, `heroImage` and `featuredImage` that holds an image.
5. **The type's share image**: `seoSite.types[].image` in the site settings.
6. **The site's share image**: `seoSite.image`.

An image that is not a card goes out as a JPEG of 1200 × 630, cut by its crop and focal point ([A picture of its own](share-images.md#a-picture-of-its-own)). The JSON-LD names the uploaded image.

A generated card comes with `width`, `height`, `type` (`image/jpeg`) and `alt` in `openGraph.images`, so `separe/next/seo` renders `og:image:width`, `og:image:height`, `og:image:type` and `og:image:alt`. `explain` labels its source `Share images › <template> template`. Structured data (JSON-LD) keeps pointing at the real images.

A **private dataset** names no picture: a network has no token, so it could not fetch it. The metadata then has `noPicture` with the reason, and the Studio shows it above the previews.

Give every type that has pages a featured image. Then editors pick the image once, and lists, references and social cards all show it:

```ts
defineType({ name: 'page', type: 'document', featuredImage: true, fields: [/* … */] })        // a built-in featuredImage field
defineType({ name: 'post', type: 'document', featuredImage: 'mainImage', fields: [/* … */] }) // your own image field
```

Where you see the result:

- **The Studio's previews** (the tabs **SEO analysis** and **Share image**, and an empty **Social image** field) show the picture networks get once the draft is published, and where it comes from.
- **The analysis** names the source in its share image check, for example "The featured image (mainImage) is the share image". With no image at all, the fix points at the featured image.
- **The generated card counts in the analysis** (the editor's SEO panel and `seo_audit`) in the same place of the order, also for a draft that is not published yet. The check then says "The generated share card is the share image".
- **`seo_meta` with `explain: true`** and `GET /plugins/seo/:projectId/meta?explain=1` label the source, for example `This page › Featured image`.
- **The analysis suggestions** do not copy a featured image into `seo.ogImage`. It is the share image already.

## Content analysis

The analysis reads the same cascade as the website. The title it measures is the one the page gets (through the type or site template, or the homepage rule), and a share image from the site settings counts.

It reads the text visitors see in the language you analyse:

- **One language.** A field-level translated field (`body`, a section's text) counts in the analysed language. Where that language has no text, the configured fallbacks and then the default language count, as `separe::locale()` renders them. The other languages never count, so the German analysis checks the German first paragraph.
- **Visible sections only.** Page builder items that `separe::visible()` leaves out do not count: a hidden section, and one outside its `_visibleFrom`/`_visibleUntil` window now.

Where it shows:

- **The SEO analysis tab** next to the form is the one place for it. The editor header has no SEO button. The tab shows two scores, **SEO** and **Readability**, traffic-light checks with a fix hint and the field path, and every preview, at full width.
- The tab itself carries the SEO score (`72`, green, amber or red), so you see it from any tab. Hover for the readability score and the keyphrase.
- The tab shows only on the [types SEO applies to](#which-types-get-seo), so never on private types.

The same engine runs on the server for the validators, the routes and the MCP tools. It is our own small analyser. Yoast's is GPL-3, and nothing is copied.

The checks:

- **Meta**: title width in pixels (Arial 20 px, like a result page), description length, a share image and where it comes from ([The share image](#the-share-image)), valid JSON-LD, and the required properties of the vertical presets and expired job postings ([Structured data](seo/structured-data.md#structured-data-json-ld)).
- **Keyphrase**: set, at most four words, in the title, description, slug, first paragraph and an H2/H3. Density 0.5–3 %. Not the focus of another document.
- **Text**:
  - length (`minWords`, default 300);
  - internal and outbound links;
  - `nofollow` on outbound links when `externalNofollow` is on;
  - alt text on every image: the field's `alt`, else the asset's alt text.
- **Indexing**: a canonical that is relative or points elsewhere, and `noIndex`.
- **Author** (check `author`): on a type with authors, a page that names nobody with the role `author` gets a warning. The fix names the field to fill, and the site audit groups these pages as `missing_author` ([Who wrote it](#who-wrote-it)).
- **Readability (all languages)**: no H1 in the body, heading levels in order, a subheading every 300 words, paragraphs under 150 words, at most 25 % long sentences, varied sentence starts.
- **Readability (English)**: transition words (30 %), passive voice (at most 10 %), Flesch reading ease.

Matching ignores case and accents, so "príprava kávy" matches "priprava-kavy". It also ignores the word order in titles, slugs and headings.

### Who wrote it

Search engines and answer engines weigh who wrote a page (E-E-A-T). The `author` check covers it:

- **Which types**: those with authors, read like the rest of Separe reads them ([Authors and bylines](content-modeling/fields.md#authors-and-bylines)): the field `options.byline` names, else the first byline field, else a reference named `author` or `authors`. Types without such a field get no check.
- **What counts**: at least one person with the role `author`. A byline with only a photographer names no author.
- **Where it shows**: a warning (amber) in the SEO analysis tab, the `author` check of `seo_audit` with the field in `path`, and the `missing_author` group of the site audit (`seo_audit` without `id`).
- **With AI visibility on**: the AI readiness panel reads the people the same way and leaves a missing author to this check, so it is reported once ([AI visibility](geo.md#authors-and-bylines)).

To fix a page, open it and add a person in the byline (or the author field) with the role **Author**.

## Search and social previews

The **SEO analysis** tab next to the form shows:

- a Google result for desktop and mobile. The title is cut at the pixel width, and the breadcrumb URL comes from the route index;
- a Facebook and LinkedIn card;
- an X card;
- meters for the title width and the description length.

The previews use the same [resolved metadata](seo/nextjs.md#metadata-and-nextjs) as the website.

## Common recipes

### Give a type SEO, or take it away

1. Open **Settings › Modules & plugins › SEO › Configure › Content types**.
2. Switch the type on or off. A type without a URL first needs a permalink in **Settings › Languages & URLs**.
3. Save.

An agent previews the change, then applies it:

```json
{ "name": "seo_configure", "arguments": { "types": { "tag": false, "author": true }, "dryRun": true } }
```

### Leave a type out of the sitemap

The type keeps its URLs and its SEO; only its entries go.

1. Open **Settings › Languages & URLs** and find the type under **Permalinks**.
2. Open its **Options** and turn off **In the sitemap**.
3. Save.

An agent does the same in the project's `i18n` settings. `permalinks` is replaced as a whole, so read it first and send every type back:

1. `get_settings { "section": "i18n" }` returns the current `permalinks`.
2. Add `"sitemap": { "include": false }` to the type.
3. `update_settings { "section": "i18n", "value": { "permalinks": { … } }, "dryRun": true }`, then again without `dryRun`.

For one website only: [Sitemap settings per site](seo/sitemaps.md#sitemap-settings-per-site).

### Stop nagging editors about short pages

For a portfolio, a shop or another site of short pages:

1. Open **Settings › Modules & plugins › SEO › Configure › Analysis**.
2. Turn off **Focus keyphrase checks** if nobody sets a keyphrase.
3. Open **Advanced** and lower **Minimum words on a page**, for example to 100.

The same change as an agent, on the project's **Analysis** page:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo", "section": "analysis",
    "values": { "minWords": 100, "keyphrase": false },
    "dryRun": true
  }
}
```

### Keep a staging site out of search engines

1. Open **Settings › Modules & plugins › SEO › Configure › Sitemap and robots.txt** in the staging project.
2. Turn on **Block all crawlers** under robots.txt.
3. Save. robots.txt now answers `Disallow: /` and lists no sitemap.

### Verify the domain in Google Search Console

1. In Search Console, add the property and choose the **HTML tag** method.
2. Copy only the code from `content="…"`.
3. Paste it in **Settings › Modules & plugins › SEO › Configure › Site verification › Google**.
4. Publish your website, then press **Verify** in Search Console.

### Hide a path from crawlers

Add the path to **Disallowed paths** under robots.txt (**Settings › Modules & plugins › SEO › Configure › Sitemap and robots.txt**), for example `/search`. The same setting as every project's default, in the server config:

```js
// separe.config.mjs
export default { plugins: [{ use: 'builtin:seo', options: { robots: { disallow: ['/search'] } } }] }
```

## FAQ

**Why does a type not appear with SEO, even though I switched it on?**
It has no URL yet. SEO needs a permalink pattern in **Settings › Languages & URLs**. Private types never get SEO.

**Why can I not change a switch or a field?**
It shows **Set in code**. The schema (`options.seo`) decides it. Change it there and deploy.

**Should I raise the title limit so long titles stop turning red?**
Rarely. Google cuts titles at about 580 px whatever the setting says. A higher limit only hides the warning. Shorten the title, or the brand part of the title template.

**A project changed a limit. How do I go back to the default?**
Press **Reset** next to the field, or send `null` for the key with `update_plugin_settings`. The field then uses the server's default from `separe.config.*`, else the plugin's.

**Who can set the verification codes?**
Admins only. Whoever sets the Google code can claim the domain in Search Console, so editors cannot.

**Do I need the SEO settings for AI crawlers too?**
No. Rules for GPTBot, ClaudeBot and other AI crawlers belong to [GEO](geo.md#ai-crawlers-and-robotstxt). SEO adds them to the same robots.txt.

## Turn it off

**Project:** switch the plugin, or one part of it, off in **Settings › Modules & plugins**, or with a request. This turns off Search and keeps the other two parts:

```http
PATCH /v1/projects/:pid/plugins
Content-Type: application/json

{ "plugins": { "seo.search": false } }
```

- `"seo": false` turns off the plugin with every part: the website's `llms.txt` and share cards answer `404` too.
- While the schema uses the `seo` type, this answers `409 plugin_types_in_use`. Remove the fields, or resend with `"force": true`.
- The sitemap then serves the plain route index.

**Instance:**

- The switches in **Server admin › Modules & plugins** (`PATCH /v1/instance/plugins`, MCP `update_settings` with `scope: "instance"`, section `plugins`) turn it, or a part, off for the whole server.
- This entry in `separe.config.*` leaves Search off until a project turns it on. `enabled: false` does the same for the whole plugin:

  ```ts
  { use: 'builtin:seo', parts: { search: false } }
  ```

See also: [Plugins](../extending/plugins.md), [URLs and routing](urls-and-routing.md#8-sitemaps-and-hreflang), [Next.js](frameworks/nextjs.md). The vertical presets with their content models: [Careers](careers.md#structured-data-jobposting) (`JobPosting`), [Real estate](real-estate.md#listing-and-office-json-ld) (`RealEstateListing`, `RealEstateAgent`). JSON-LD the presets do not cover, built on the website: [Commerce content](commerce-content.md#live-price-and-stock-in-the-storefront) (`Product` with the live offer).
