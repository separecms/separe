---
updated: 2026-12-20
---

# AI visibility (GEO)

Get your website found and quoted by AI answer engines such as ChatGPT search, Claude, Perplexity and Google AI Overviews. This is GEO (generative engine optimization). For search engines and page metadata, read [SEO](seo.md).

Separe ships a built-in plugin for it, called **AI visibility** in the Studio (its name in code and over the API is `geo`). It does the parts a CMS can do for you:

- the website's **`llms.txt`** and **`llms-full.txt`**, built from published pages;
- a **Markdown version of every page** (`/blog/hello.md`) for agents;
- **robots rules for AI crawlers**, split into training crawlers and search/citation crawlers;
- **answer-engine structured data**: FAQ, how-to and author/publisher JSON-LD;
- **citation-readiness checks** in the editor and for agents;
- **AI crawler hits**: which bots read the site's `llms.txt` and Markdown pages.

It is on by default in every project. It works with the [Next.js helpers](#nextjs-setup), or with any framework that can proxy a few URLs. The plugin is also the reference example for [writing plugins](../extending/plugins.md), because it uses only the public plugin API.

> **Which llms.txt is which?** There are two, on two hosts.
>
> - **Site llms.txt**: on your website (`https://example.com/llms.txt`), for AI answer engines and agents that read your **content**. This plugin makes it from published pages.
> - **Agent guide (API)**: on the CMS (`https://cms.example.com/llms.txt` and `/p/<project>/v1/llms.txt`), for agents that **edit** content through the API or MCP. Separe core makes it ([For AI agents](ai-agents.md)).
>
> The plugin's files live under `/plugins/geo/<project>/…` on the CMS, and the website serves them on its own domain.

**On this page**

- [Turn it on or off](#turn-it-on-or-off)
- [Next.js setup](#nextjs-setup)
- [Other frameworks](#other-frameworks)
- [The site llms.txt](#the-site-llmstxt)
- [Manage the site llms.txt](#manage-the-site-llmstxt)
- [llms-full.txt](#llms-fulltxt)
- [Serve it on your site](#serve-it-on-your-site)
- [Markdown pages](#markdown-pages)
- [AI crawlers and robots.txt](#ai-crawlers-and-robotstxt)
- [The firewall and AI crawlers](#the-firewall-and-ai-crawlers)
- [FAQ, how-to and author data](#faq-how-to-and-author-data)
- [Citation readiness](#citation-readiness)
- [AI crawler hits](#ai-crawler-hits)
- [For agents](#for-agents)
- [Settings](#settings)
- [Common questions](#common-questions)
- [Options](#options)
- [HTTP routes](#http-routes)
- [Errors](#errors)
- [Privacy](#privacy)

## Turn it on or off

The plugin is [built in](../extending/plugins.md#built-in-plugins). It loads without a `separe.config` entry and is enabled for every project.

**Per project:** use the switch in **Settings › Modules & plugins**. Where each setting lives: [Settings](#settings). Over the API (needs `admin`):

```http
PATCH /v1/projects/:pid/plugins
Content-Type: application/json

{ "plugins": { "geo": false } }
```

**Per instance:** the switch in **Server admin › Modules & plugins** turns it off for the whole server. Over the API it is `PATCH /v1/instance/plugins`, and over MCP `update_settings` with `scope: "instance"` and the section `plugins`.

To change the defaults of every project instead, list the plugin in the server config. This entry keeps it off unless a project turns it on:

```js
// separe.config.mjs (server)
export default {
  plugins: [
    { use: 'builtin:geo', options: { training: 'disallow' }, enabled: false },
  ],
}
```

Defaults:

- the site `llms.txt` is on;
- `llms-full.txt` is off;
- Markdown pages are on;
- AI search crawlers are allowed;
- AI training crawlers are allowed (the `training` option);
- assistant fetches are always allowed;
- hit counting is on.

The plugin adds four object types to every project where it is enabled: `geoFaq`, `geoHowTo`, `geoEntity` and `geoSettings`. They do nothing until your schema uses them, and they are never stored with the project schema. With a code-owned schema (the default), reference them from `separe.config.ts` and deploy the schema:

```bash
npx separe schema deploy
```

## Next.js setup

Add five small files. `SEPARE_READ_TOKEN` is a server-side token with `content:read`. It is needed for private datasets; public datasets also work without one.

1. The helper:

   ```ts
   // lib/geo.ts
   import { createClient } from 'separe'
   import { createGeo } from 'separe/next/geo'

   export const client = createClient({
     apiHost: process.env.SEPARE_URL!,
     projectId: process.env.SEPARE_PROJECT_ID!,
     dataset: 'production',
   })
   export const geo = createGeo({ client, token: process.env.SEPARE_READ_TOKEN })
   ```

2. The llms.txt route:

   ```ts
   // app/llms.txt/route.ts
   import { geo } from '@/lib/geo'
   export const GET = geo.llmsTxt
   ```

3. The Markdown pages route:

   ```ts
   // app/geo-md/route.ts (the proxy rewrites /page.md here)
   import { geo } from '@/lib/geo'
   export const GET = geo.markdown
   ```

4. The proxy:

   ```ts
   // proxy.ts (Next 16; middleware.ts in Next 15)
   import { NextResponse, type NextRequest } from 'next/server'
   import { geoMarkdownRewrite } from 'separe/next/geo'
   import { geo } from '@/lib/geo'

   export function proxy(request: NextRequest) {
     // /blog/hello.md, or Accept: text/markdown
     const md = geoMarkdownRewrite(request)
     if (md) return NextResponse.rewrite(md)
     // Optional: counts AI crawler visits to HTML pages
     geo.reportHit(request)
     return NextResponse.next()
   }
   ```

5. The robots rules:

   ```ts
   // app/robots.ts
   import type { MetadataRoute } from 'next'
   import { geo } from '@/lib/geo'

   export default async function robots(): Promise<MetadataRoute.Robots> {
     return {
       rules: [...(await geo.robotsRules()), { userAgent: '*', allow: '/' }],
       sitemap: 'https://example.com/sitemap.xml',
     }
   }
   ```

If you turn llms-full.txt on, add its route:

```ts
// app/llms-full.txt/route.ts
import { geo } from '@/lib/geo'
export const GET = geo.llmsFullTxt
```

**With the routing proxy.** If you already use `createSepareProxy` for [routing](urls-and-routing.md), call `geoMarkdownRewrite(request)` first and fall through to it. Let `.md` URLs reach the proxy: a matcher that skips files with an extension needs an exception, such as:

```ts
'/((?!_next/|api/|.*\\.(?!md$)[a-zA-Z0-9]+$).*)'
```

### Several sites on one deployment

`site` is a site id, or a function that picks it per request (the host, or `?site=` locally). Then `/llms.txt` on `blog.example.com` serves the blog's file. The function gets the incoming request. It gets `undefined` for `robotsRules()` and `jsonLd()`, which also take `{ site }`.

```ts
export const geo = createGeo({
  client,
  // siteOfRequest is yours: it maps the host to a site id
  site: (request) => (request ? siteOfRequest(request) : undefined),
})
```

[`examples/next-site`](../../examples/next-site/lib/geo.ts) does this: `lib/geo.ts`, the three routes and the `proxy.ts` rewrite.

### Structured data on a page

```tsx
import { jsonLdScript } from 'separe/next/geo'
import { geo } from '@/lib/geo'

export default async function Page() {
  const jsonLd = await geo.jsonLd({ path: '/blog/hello' })
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLd) }}
    />
  )
}
```

`jsonLdScript` escapes `<`, `>` and `&`, so content cannot close the script tag.

With the [SEO plugin](seo/nextjs.md#metadata-and-nextjs) on, its `meta.jsonLd` already includes this data, and its robots route includes GEO's rules. A site that uses the SEO helper needs neither `geo.jsonLd()` nor `geo.robotsRules()`.

### createGeo options

- `client` (required): a client from `createClient`.
- `token`: a read token. Default: the client's token.
- `site`: a site id, or a function that picks it per request.
- `dataset`: default: the client's dataset.
- `revalidate`: seconds the website caches answers. Default 300.
- `cache`: a fetch cache mode instead of `revalidate`, such as `'force-cache'` for a [static export](frameworks/nextjs.md#static-exports).
- `countHits`: forward AI crawler visits. Default true.

Normal visitors get cached copies. Requests from AI crawlers are forwarded uncached, with their user agent in `x-geo-user-agent`, so the plugin can count them.

## Other frameworks

Any site can proxy the routes itself:

- **`/llms.txt`**

  ```http
  GET /plugins/geo/<project>/llms.txt?origin=https://example.com
  ```

- **`/llms-full.txt`**

  ```http
  GET /plugins/geo/<project>/llms-full.txt?origin=…
  ```

- **`/<page>.md`**

  ```http
  GET /plugins/geo/<project>/md?path=/<page>&origin=…
  ```

- **`robots.txt` lines**

  ```http
  GET /plugins/geo/<project>/robots?format=txt
  ```

Notes:

- Send `Authorization: Bearer <read token>` for a private dataset.
- Send the visitor's user agent as `x-geo-user-agent` if you want hits counted. Without a token, these hits are rate-limited per address ([AI crawler hits](#ai-crawler-hits)).
- `origin` is only needed when the project has no [site](multisite.md) URL.

## The site llms.txt

The file follows the [llms.txt proposal](https://llmstxt.org) (v2):

```text
# Cactus Shop

> Hardy cacti and how to keep them alive.

Prices in EUR.

## Posts

- [How often to water a cactus](https://cactus.example/blog/water.md): Water a cactus every three weeks in summer and monthly in winter.

## Optional

- [Ada Thorn](https://cactus.example/authors/ada.md)
```

Preview it in the Studio under **AI visibility › llms.txt**, or with the MCP tool `geo_llms_txt`. The tool also lists the documents that were left out and why.

- **H1**: the option `siteName` (per site in a multisite project, per language in `variants`). Else the site name of the [SEO site defaults](seo.md#site-defaults-and-the-homepage) when the SEO plugin is on, else the [site](multisite.md) name, else the project name.
- **Summary**: the option `summary`, with the same per-site and per-language values. Else, with the SEO plugin on, the site description of the SEO site defaults, else their tagline. Else there is none, and the **Checks** tab says so.
- **Notes**: the option `notes`, per site and language too. Notes may contain paragraphs and lists. Headings are escaped, as the format requires.
- **Homepage link**: a file whose sections list no page (a site of one homepage without a document, or of app routes only) gets a `## Pages` section with the link to the homepage, so it is never just a title.
- **Sections**: by default one per document type that has a [permalink](urls-and-routing.md), last updated first. [Manage the site llms.txt](#manage-the-site-llmstxt) to choose your own sections, filters and order, and to add links and text blocks.
- **Entries** link to the page's Markdown twin, or to the page itself when Markdown pages are off.
  - The description is the summary field (option `summaryField`, default `summary`). Else it is `excerpt`, `description` or `seo.metaDescription`, cut at 30 words.
  - Titles and descriptions are plain text. HTML entities from imports (`&amp;`) are decoded, and only what Markdown needs is escaped.
  - A URL is listed once per file.
- **What is listed**: published documents with a public URL in that language.
  - Documents marked `noindex` (`seo.noindex`, `seo.robots.noindex`) or excluded (`geo.exclude`) are left out.
  - For [document-level translations](localization.md), each language lists its own member.
  - Multisite: `?site=` picks the site, `?lang=` the language.

## Manage the site llms.txt

**AI visibility › llms.txt** (a tab of **SEO** in the sidebar, Insights section) is an editor with a live preview: the editor on the left, the generated file on the right (stacked on a phone).

1. Edit the mode, blocks, header or entries. The server renders the preview with your unsaved changes, exactly as the website will get it.
2. Click **Review and save**. The dialog shows the generated file before (−) and after (+), and the llms-full.txt change.
3. Confirm. Nothing changes on the website until you do.

Saving needs the `admin` permission. Everyone with `content:read` sees the editor read-only. Agents use the same options with `geo_llms_txt { view: "config" }` and `geo_llms_txt_update`, or `update_plugin_settings` (`section: "llms"`).

### Modes

- **Generated** (default, `llmsMode: "generated"`): the header and one section per page type with a permalink. **Customize** turns these sections into editable blocks.
- **Generated + custom blocks** (`blocks`): the header, then your blocks in your order.
- **Fully custom** (`custom`): your Markdown (`customMarkdown`, per site and language), with placeholders for the generated parts.

### Blocks

Blocks (option `blocks`) make up the file after its header.

- Reorder them by dragging the handle, with Alt+↑ / Alt+↓ on the handle, or from the block's menu.
- Every block has a `_key`, its name in placeholders.
- A block may be limited to one site (`site`) or language (`lang`).

The block types:

- **Generated section** (`geoSection`): `## Title`, an optional `intro`, and published pages. **Test this section** shows how many documents match, how many are listed, and why others are left out. Its fields:
  - `types`: empty means every routed type;
  - `filter`: a GROQ filter, such as `featured == true`;
  - `order`: such as `publishedAt desc`;
  - `limit`: 1–500, default 100;
  - `descriptionField`;
  - `descriptions`: off lists titles and links only;
  - `optional`;
  - `full`: include in llms-full.txt, default on.
- **Custom links** (`geoLinks`): `## Title`, an optional `intro` and hand-written `items` (`title`, absolute `url`, `description`). Use it for external docs, pricing or an API reference.
- **Text** (`geoText`): free Markdown, such as who you are, who you work for, a references line or a second blockquote. An optional `title` adds an H2, for example "Instructions for AI assistants".
- **Citation policy** (`geoCitation`): "When citing, use the name "…" and cite … as the primary source." `name` defaults to the SEO site name, and `source` to the site URL. `markdown` replaces the sentence.
- **Usage and license** (`geoUsage`): how AI models may use the content (default: with attribution), `license` (with `licenseUrl`) and a `copyright` line. `{{year}}` is the current year.
- **Organization** (`geoOrganization`): a list with the legal name, `address`, company `ids` (registration, VAT), `contacts` per department (label, email, phone), `websites` per language and `social` profiles. With `fromSeo` (the default), empty fields come from the [SEO plugin's site identity](seo.md): name, legal name, URL, profiles, email and telephone. Nothing is entered twice.
- **Contact** (`geoContact`): one line with `label` (default "Contact"), `email`, `phone` and `url`, plus optional text.
- **Metadata** (`geoMeta`): "Last updated" (the newest listed page), a sitemap link (`sitemap`), the llms-full.txt link (when it is on), a note on the Markdown versions, and links to the llms.txt of the other languages.

Default sentences and labels of the structured blocks are in the file's language: English, German, French, Spanish, Slovak or Czech, and English otherwise. For any other language, write your own wording in `markdown`.

Optional sections merge into one `## Optional` section, placed after the last other section. Text blocks after the sections stay after it.

A block layout modelled on real-world files:

```json
{
  "llmsMode": "blocks",
  "blocks": [
    {
      "_type": "geoText", "_key": "about",
      "markdown": "We grow hardy cacti.\n\nWho we work for:\n- home growers\n- garden centres"
    },
    { "_type": "geoCitation", "_key": "cite" },
    {
      "_type": "geoSection", "_key": "guides", "title": "Guides",
      "types": ["post"], "order": "publishedAt desc", "limit": 50
    },
    {
      "_type": "geoLinks", "_key": "docs", "title": "Docs",
      "items": [{ "title": "Care sheet", "url": "https://docs.cactus.example/care" }]
    },
    {
      "_type": "geoSection", "_key": "authors", "title": "Authors",
      "types": ["author"], "optional": true, "descriptions": false
    },
    {
      "_type": "geoOrganization", "_key": "org", "title": "Company",
      "address": "Cactus Road 1, 12345 Springfield",
      "contacts": [{ "label": "Sales", "email": "sales@cactus.example" }]
    },
    { "_type": "geoUsage", "_key": "usage", "license": "CC BY 4.0" },
    { "_type": "geoMeta", "_key": "meta", "sitemap": true }
  ]
}
```

### Fully custom and placeholders

In **Fully custom** mode, the editor holds the whole file. Placeholders expand to generated parts, so new pages still appear:

| Placeholder | Expands to |
|---|---|
| `{{header}}` | The H1, the summary blockquote and the notes |
| `{{title}}`, `{{summary}}`, `{{notes}}` | One part of the header |
| `{{sections}}` | Every section (generated and custom links), with `## Optional` |
| `{{section:<key>}}` | One section by its block key, e.g. `{{section:posts}}` |
| `{{block:<key>}}` | Any block by its key, e.g. `{{block:contact}}` |
| `{{updated}}`, `{{lang}}`, `{{url}}` | The newest listed page's date, the language, the site URL |

- The blocks stay editable in this mode ("Blocks for placeholders"). Without blocks, the default sections apply.
- Unknown placeholders stay in the text and are reported under **Checks**.

### Per page: pin, override, exclude

From the preview's **Entries** list:

- **Pin to the top** puts a page first in its section. Several pins keep their order.
- **Title and description** replaces what llms.txt says about the page, for every language or only one.
- **Leave out of llms.txt** sets `geo.exclude: true` on the document through the content API, as you.

Pins and overrides are stored in the plugin option `entries`, not on the document. They are part of the llms.txt configuration, so they show in the diff, the history and a restore, and need no field in your schema.

**Leave out of llms.txt** works like an edit:

- When you may publish and the document has no other unpublished changes, it is published at once.
- Otherwise the change waits in the draft, and llms.txt changes when someone publishes it. The toast says which.
- To see the switch in the editor, add the plugin's object type to the page type, as below. Without it, the value is kept all the same, with an unknown-field warning.

  ```ts
  defineField({ name: 'geo', type: 'geoSettings' })
  ```

The **Left out** list shows every document a section matches but llms.txt does not list, with the reason and a fix:

- *No URL*: open the URL settings.
- *noindex (SEO)*: open the document.
- *Excluded*: **Include** it again.

### Languages and sites

- **One file per language** (default). The website passes `?lang=`; the Next.js helper forwards the request's `?lang=`. The header has a value per language: edit it with the language switcher. Another language is stored in `variants` and falls back to the default language's values.
- **Every language in one file** (`combine: "languages"`) or **every site and language** (`combine: "sites"`). Each entry points at its own URL, on its own site's origin. `languageLabels: "suffix"` (default) labels each entry. `"sections"` gives each language its own section, such as "Posts (German)".
- **One file per site.** In a [multisite](multisite.md) project, the site switcher edits each site's header and custom text. They are stored in the per-site values (`sites`).

### Checks

The **Checks** tab lists problems against the [llms.txt format](https://llmstxt.org) and common mistakes:

- no H1, or a second H1;
- no summary blockquote;
- headings below H2;
- empty sections;
- link entries that are not `- [name](url): notes`;
- relative or duplicate URLs;
- HTML entities;
- unknown placeholders;
- section filter errors and configuration errors.

Prose under a heading, such as an "Instructions for AI assistants" section, is fine.

### History

Every save keeps the configuration, and the last 20 can be restored. The first save also keeps the configuration it replaced.

- **History** lists them, with who saved and the note.
- **What changes** shows the diff a restore would make.
- **Restore this** brings it back. The restore is recorded as a new save.

## llms-full.txt

**AI visibility › llms-full.txt** edits and previews the file that holds every listed page as Markdown. It is the option `llmsFull`, off by default, because most agents do better with llms.txt plus Markdown pages.

It follows the same sections, mode, pins and overrides as llms.txt:

- **Sections in the file**: the generated sections, each with **Include** (`full` on the block). Optional sections are included only with `fullOptional`. Custom links and text blocks are not pages.
- **Starts with** (`fullPreamble`): `header` (default: the H1, summary, notes and the text blocks) or `index` (the whole llms.txt).
- **Size cap** (`fullMaxKb`, 16–8192, default 1024): pages that do not fit are left out, and the file says how many.
- **Markdown fields per type** (`markdownFields`): which fields make up a page, in order. They are also used for the `.md` versions.
- **Preview**: the size against the cap, pages in, pages over the cap, pages without Markdown, and every page with its section, size and status.

## Serve it on your site

**AI visibility › Serve on your site** shows how the website gets the files, with this project's values filled in:

- the plugin's URLs, per site, with copy buttons;
- the [Next.js setup](#nextjs-setup) and a note for [other frameworks](#other-frameworks);
- how caching works.

How serving works:

- The website fetches the files server-side and serves them on its own domain as `text/plain; charset=utf-8`.
- The plugin's public answers have an `ETag` and cache tags, among them `separe:<project>` and `separe:<project>:geo`. A publish or a saved configuration gives a new `ETag`.
- The Next.js helper caches for `revalidate` seconds (default 300). To refresh at once, revalidate the tags from your publish webhook.

### Check my site

**Check my site** fetches `<site URL>/llms.txt` (or `/llms-full.txt`) server-side, with an 8 second timeout. It compares it with the generated file of the saved configuration. The statuses:

- **`match`**: the website serves the current file.
- **`stale`**: an older copy (same header, mostly the same lines). Wait for `revalidate`, or revalidate the cache tag on publish.
- **`differs`**: another file answers, such as a static file, another generator or an HTML catch-all. Serve the plugin's file.
- **`missing`**: 404. Add the route and deploy.
- **`redirect`**: a 3xx answer. Serve the file at the configured origin, or update the site URL.
- **`error`, `unreachable`, `timeout`**: the website failed or did not answer. Check the site URL and the website.
- **`blocked`**: the site URL is a private or local address. Check a deployed site. A server on a loopback public URL (local development) may fetch local sites; elsewhere the operator allows private addresses with `SEPARE_ALLOW_PRIVATE_NETWORK`.
- **`off`**: the file is off in the plugin. This is fine when the website answers 404. Turn it on, or remove the route.

The answer also has the HTTP status, the content type, the cache headers and a line diff (− served, + generated). A content type other than `text/plain` or `text/markdown` gets a warning.

Only the project's own site URLs (**Settings › Websites**) are fetched, never a host from the request. The request goes through the core outbound guard. The plugin's manifest declares outbound access to the project's own websites only (`network.siteHosts`).

## Markdown pages

Every page with a public URL has a Markdown twin at the same URL plus `.md`, as the llms.txt proposal suggests. `/blog/hello` becomes `/blog/hello.md`, and `/` becomes `/index.md`:

```markdown
---
title: "How often to water a cactus"
url: "https://cactus.example/blog/water"
lang: "en"
type: "post"
datePublished: "2026-10-01T00:00:00.000Z"
dateModified: "2026-11-02T09:12:40.000Z"
author: "Ada Thorn"
summary: "Water a cactus every three weeks in summer and monthly in winter."
---

# How often to water a cactus

> Water a cactus every three weeks in summer and monthly in winter.

_By Ada Thorn._

## Why water less?
…
```

- **The byline** follows the summary: every author, then the other credits, such as `_By Mira Novak and Lena Brandt. Photos: Sam Okafor._`. The front matter's `author` names every author: `"Mira Novak and Lena Brandt"` ([Authors and bylines](#authors-and-bylines)).
- **The body** is converted from [Portable Text](content-modeling/rich-text.md#rich-text-with-portable-text) with the SDK's converter (`toMarkdown` from [`separe/portable-text`](../reference/sdk/media-and-rich-text.md#portable-text-to-markdown)). It handles headings, paragraphs, nested lists, bold, italic, code, strikethrough, links and images.
  - Internal links become the target's URL when it has one. Otherwise only the text stays.
  - Other block objects render their `text`, `caption` or `title` when they have one.
- **FAQ and how-to.** `geoFaq` and `geoHowTo` values become a FAQ section and a numbered list of steps. Page-builder sections contribute their heading and text fields.
- **Fields.** By default every rich text, FAQ, how-to and section field is rendered, in document order. Short string fields (labels, colours) are not. Choose fields per type with the option `markdownFields`:

  ```json
  [{ "type": "post", "fields": ["summary", "body", "faq"] }]
  ```
- **Corrections.** A type with a [corrections log](drafts-and-publishing.md#corrections-and-updates) ends the page with a *Corrections and updates* section, newest first, one line per note: `- **Correction** (2026-11-02): …`. The notes do not mix into the body.
- **Headers.** The response has `Link: <page URL>; rel="canonical"` and `X-Robots-Tag: noindex`, so search engines index the page, not its twin.
- **`Accept: text/markdown`.** The website may also answer such requests with the twin. `geoMarkdownRewrite` does that.

## AI crawlers and robots.txt

AI bots do three different jobs, and blocking them has different effects. The plugin and the [firewall](../self-hosting/firewall.md#ai-presets-training-and-search) share one bot catalogue (`separe/ai-bots`) and the same categories. So robots.txt and the firewall presets always name the same bots.

- **Training**
  - Firewall categories: `ai-training`, `ai-data-provider`, `ai-undocumented`.
  - Examples: GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, meta-externalagent, MistralAI-Training, Amazonbot, Bytespider, CCBot, Diffbot.
  - Blocking it means your content is not used to train future models. It has no effect on being found or cited.
  - Plugin option: `training`, `allow` (default) or `disallow`. Firewall preset: `ai-training`.
- **Search and citation**
  - Firewall category: `ai-search`.
  - Examples: OAI-SearchBot, Claude-SearchBot, PerplexityBot, meta-webindexer, Amzn-SearchBot, MistralAI-Index, DuckAssistBot.
  - Blocking it means the site disappears from AI search answers and citations.
  - Plugin option: `search`, `allow` (default) or `disallow`. Firewall preset: `ai-search`.
- **Assistant fetches**
  - Firewall categories: `ai-assistant`, `ai-agent`, `ai-coding-agent`.
  - Examples: ChatGPT-User, Claude-User, Perplexity-User, MistralAI-User, meta-externalfetcher, Google-Agent.
  - A person asked an assistant about one of your pages. Several of these ignore robots.txt by design.
  - Always allowed by the plugin. No firewall preset; the firewall list is `ai-assistants`.

`Google-Extended` and `Applebot-Extended` are robots.txt tokens only. Googlebot and Applebot read them, so blocking them affects Gemini and Apple model training, but not Google Search, AI Overviews or Apple search. The plugin does not touch regular search crawlers (Googlebot, bingbot, Applebot). Google's AI Overviews use the normal Search crawl.

### The robots route

```http
GET /plugins/geo/<project>/robots
```

- It returns `{ rules }` in the Next.js `MetadataRoute.Robots` shape, one group per category with an explicit `allow` or `disallow`. The SEO helpers and your own `app/robots.ts` can merge them.
- `?format=txt` returns robots.txt lines.
- `training` and `search` take per-site values in a multisite project (the `sites` option). Pass `?site=`.
- The bot list is from the vendors' crawler pages.
- `geo_robots` (MCP) also returns the bots of each group (`groups`) and the catalogue's version (`catalogueVersion`). The Studio shows the bots under **AI visibility › Crawlers**.
- With the [SEO plugin](seo/sitemaps.md#robotstxt) on, SEO's robots.txt includes these rules.

## The firewall and AI crawlers

robots.txt is a request. The [firewall](../self-hosting/firewall.md) enforces. It has one preset per group that can be blocked, with the same bots as robots.txt:

- **`ai-training`**: training crawlers, AI data providers, and undocumented AI crawlers and scrapers. It keeps your pages out of future models. AI search can still cite you.
- **`ai-search`**: search and citation crawlers. **Turning it on removes the site from ChatGPT, Claude and Perplexity search answers and citations**, whatever robots.txt says.

### Recommended combination

For a site that wants to be cited but not used for training:

1. Open **Settings › Modules & plugins › AI visibility › Configure › AI crawlers**.
2. Set **AI training crawlers** to **Block**, keep **AI search crawlers** on **Allow**, and save. These are the options `training: "disallow"` and `search: "allow"`.
3. Turn on only the `ai-training` firewall preset in **Settings › Firewall**.

robots.txt asks the polite crawlers to stay out of training. The firewall stops the ones that ignore it. Search crawlers keep indexing.

Agents set the options with `update_plugin_settings`, with a dry run first. The real call waits for a person in All tasks. The firewall preset is Studio only: the agent gives the user the link to **Settings › Firewall** ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "geo",
    "section": "crawlers",
    "values": { "training": "disallow", "search": "allow" },
    "dryRun": true
  }
}
```

### The Crawlers tab

**AI visibility › Crawlers** shows, top to bottom:

1. the **Policy** per kind of crawler: training, search and citation, assistant fetches;
2. the **robots.txt** rules to merge into the website's robots.txt;
3. the **Firewall** presets that enforce the policy (`firewallPresets`).

Optional rules that count the allowed groups in the firewall's analytics (`firewallRules`) are folded away under **Optional: firewall rules that count the allowed AI crawlers**. `geo_robots` (MCP) returns both. The rules use the curated lists, so a list update changes them with the presets. With the policy of the recommended combination, the rules are:

```json
[
  {
    "id": "geo-ai-search", "action": "log", "layer": "site",
    "match": { "userAgentList": ["ai-search"] }
  },
  {
    "id": "geo-ai-user", "action": "log", "layer": "site",
    "match": { "userAgentList": ["ai-assistants"] }
  }
]
```

### Conflict warnings

When the firewall module is on, the Crawlers tab compares the firewall with the policy:

- **`firewall_blocks_search`** (a warning): the `ai-search` preset is on, or a custom rule blocks the `ai-search` list or a search crawler, although the policy allows search.
- **`firewall_blocks_training`** (a note): `ai-training` is on while robots.txt still allows training. It suggests setting the policy to `disallow`, so both say the same. `ai-training` alone never raises the warning.

`geo_audit` and `geo_robots` report the same conflicts when you pass the firewall settings.

## FAQ, how-to and author data

The object types `geoFaq`, `geoHowTo` and `geoEntity` hold this data. Use them in your own types, the Sanity way:

```ts
defineType({
  name: 'post',
  type: 'document',
  fields: [
    defineField({ name: 'title', type: 'string' }),
    defineField({
      name: 'summary',
      type: 'text',
      description: 'TL;DR, 60 words or fewer, answer first',
      validation: [{ plugin: 'geo.citationReady', level: 'warning' }],
    }),
    defineField({ name: 'publishedAt', type: 'datetime' }),
    defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }] }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
    defineField({ name: 'faq', type: 'geoFaq' }),
    defineField({ name: 'howTo', type: 'geoHowTo' }),
  ],
})

defineType({
  name: 'author',
  type: 'document',
  fields: [
    defineField({ name: 'name', type: 'string' }),
    defineField({ name: 'entity', type: 'geoEntity' }),
  ],
})
```

- **`geoFaq`** renders a `FAQPage`. Fields: `title`, and `items[]` of `question` (string) and `answer` (Portable Text).
- **`geoHowTo`** renders a `HowTo`. Fields: `name`, `description`, `totalTime` (ISO 8601, e.g. `PT30M`), and `steps[]` of `name`, `text` and `image`.
- **`geoEntity`** renders a `Person` or `Organization`. Fields: `kind` (person or organization), `name`, `jobTitle`, `url`, `sameAs[]` (profile URLs), `knowsAbout[]` and `image`.

Render the FAQ and steps visibly on the page too. Google limited FAQ and HowTo rich results in 2023, so do not expect them in Google's results. The markup still helps answer engines read questions, answers and steps. The author's `sameAs` profiles are one of the strongest signals of who wrote a page.

### The JSON-LD route

```http
GET /plugins/geo/<project>/jsonld?path=/blog/hello
```

`?id=` works instead of `?path=`. The answer is `{ id, url, jsonLd }`. The `jsonLd` array has:

- an `Article`: headline, URL, dates, language, summary, the author `Person` with `sameAs`, and the `publisher`;
- a `FAQPage` and a `HowTo` for every FAQ and how-to in the document.

The `publisher` is the site identity of the SEO plugin: the `Organization` or `Person` of the site settings' `seoSite`, with its `@id`, name, URL and logo.

- GEO asks the SEO plugin for the identity on the server, with [`ctx.plugins.call`](../reference/plugin-api/context.md#ctxpluginscall) (`GET /plugins/seo/:pid/site`). GEO's manifest declares `"calls": ["seo"]`.
- With SEO off, or no site name, the Article has no publisher.
- SEO's `/meta` route asks with `&publisher=none` and adds the identity itself. It puts the full `Organization` on the homepage ([SEO: site defaults](seo.md#site-defaults-and-the-homepage)).

### Authors and bylines

The people come from the type's [byline](content-modeling/fields.md#authors-and-bylines), read like the rest of Separe reads it ([`ctx.schema.authorsOf`](../reference/plugin-api/context.md#ctxschema)).

- A type with a byline: its people, in byline order. The first author is the lead author.
- A type without one: its author field. That is the option `authorField` (default `author`): a reference, or an inline `geoEntity`.
- A person must be a document of the `authorTypes` option (default `author`, `person` and the byline's own `to` types). Only their name and entity fields are used.

How the roles map to schema.org in the `Article`:

- **`author`**: `author`, one `Person`, or an array of them when there are several authors.
- **`editing`**: `editor`.
- **`photos`**, **`contributor`** and a project's own roles: `contributor`.

```json
{
  "@type": "Article",
  "headline": "Scouting the summit venue: a photo story",
  "author": [
    {
      "@type": "Person",
      "name": "Mira Novak",
      "url": "https://example.com/authors/mira-novak"
    },
    { "@type": "Person", "name": "Lena Brandt" }
  ],
  "contributor": { "@type": "Person", "name": "Sam Okafor" }
}
```

The Markdown page puts the whole byline under the summary. Citation readiness checks the lead author's profile links.

## Citation readiness

Answer engines quote pages that state the answer early, say who wrote them and when, and back up their claims. The plugin checks a document for that.

Where to see the checks:

- **In the editor**: the **AI readiness** panel. Open it from the editor header's ✨ **AI assist** menu, under **AI panels**. It shows the checks for the document you are editing and updates as you type. It shows for types with a permalink, or the types in the option `panelTypes`. When the summary is missing, it offers a first draft from the opening sentences.
- **As a validator**: add the rule below to a field, usually the summary. Its warnings appear with the other validation messages and never block publishing.

  ```ts
  validation: [{ plugin: 'geo.citationReady', level: 'warning' }]
  ```
- **For a whole site**: **AI visibility › Pages** lists every published page, worst first.
- **For agents**: `geo_audit`. See [For agents](#for-agents).

The checks:

- **Summary (TL;DR)**: the summary field (else `excerpt` or `description`) is set, has 60 words or fewer, and starts with the answer.
- **Dates**: a publication date is set, and the page was updated within `freshnessMonths` (default 12).
- **Named author**: a person with the role `author` is set and has a website or `sameAs` profiles.
- **Sources**: the text links to outside sources.
- **Statistics cite a source**: every paragraph with a percentage or large number has a link.
- **Questions answered**: some headings are questions, or the page has a FAQ.
- **Lists or steps**: a long page (300 words or more) has lists, steps or a table.
- **Public URL** and **Markdown version**: the document has a URL and a Markdown twin.
- **Indexable** and **Open to AI search**: the page is not `noindex`, and robots and the firewall let search crawlers in.

The score is the share of passed checks, from 0 to 100. Warnings count half, and a check that does not apply (on a short page, for example) is skipped. A page is "ready" at 80 or more with no failed check.

A missing author is reported once. With the SEO plugin on, a type with authors (a byline or an author reference) gets the warning in the SEO analysis, its `author` check ([Who wrote it](seo.md#who-wrote-it)). **Named author** then shows as skipped with a pointer to it, and does not count in the score. Without SEO, **Named author** warns as above. Both plugins read the people the same way: a byline with only a photographer names no author.

## AI crawler hits

Crawlers visit your website, not the CMS. The [analytics module](../self-hosting/analytics.md) does not see them, because it records requests to the CMS API (with their user agents in the request log). The plugin counts AI crawlers itself:

- When the website serves `llms.txt` or a Markdown page through the GEO helper, it forwards the visitor's user agent.
- `geo.reportHit(request)` in your proxy counts visits to HTML pages. Hits are batched and posted every few seconds to `POST /plugins/geo/<project>/hits`.

Counts are kept per day, bot and kind (`llms`, `md`, `html`, `other`) for 90 days.

**A user agent is a claim.** Anyone can send `User-Agent: GPTBot`, so the plugin trusts a hit by who reports it:

- **With a token** (the website's read token, `POST /hits`): every hit counts. Forging one needs a project credential.
- **Anonymous:** at most 30 hits a minute count per client address and project. A script that loops over `llms.txt` with a crawler's user agent adds 30 a minute at most. The address follows [`SEPARE_TRUSTED_PROXIES`](../reference/configuration.md), like rate limits.

Give the website's GEO helper a read token (the `token` option of `createGeo`), so a busy site counts every crawler visit.

Where to read the hits:

- **AI visibility › Hits** shows them per group (`byGroup`: training, search, user) and per bot, with its firewall category.
- `geo_crawler_hits` returns them to agents.
- With the firewall module on, the `geo-ai-*` rules above also count AI crawlers on the website layer (**Settings › Firewall**).
- Turn counting off with the option `hitsTracking`.

On the project dashboard, the **AI visibility** widget shows the crawler hits of a period and the citation readiness of the pages, the least ready first. It shows where the plugin is on ([Dashboards](dashboards.md)); agents read it with `get_widget_data { widget: "geo.ai-visibility" }`.

## For agents

The plugin has seven MCP tools, in projects where it is enabled.

- Read tools need `content:read`, and `geo_llms_txt_update` needs `admin`.
- Like every plugin tool, they are not in the default (`core`) list. To list them, connect with `…/mcp?toolsets=core,geo`. Any connection can also call them by name. `get_project_context` lists them under the available toolsets.
- Agents apply fixes with the core edit tools, so validation, history and dry runs apply.

A typical session ("make the site citable"):

1. `geo_llms_txt`: check that the right pages are listed and read the `issues`.
   - To change the file, call `geo_llms_txt { view: "config" }`, then `geo_llms_txt_update` with `dryRun: true`. Read the diff, and run it again without `dryRun` (needs `admin`).
   - `geo_llms_txt_check_site` tells whether the website serves the current file.
2. `geo_audit` without `id`: find the weakest pages.
3. For each page, `geo_audit { id }`. Then, with the core edit tools (dry run first), write the summary (answer first, 60 words or fewer), add a FAQ and link sources.
4. `geo_robots` with the project's firewall settings: fix any conflict. Usually that means turning off the `ai-search` preset and keeping `ai-training`.
5. Wire the [Next.js helpers](#nextjs-setup) if the site does not serve `/llms.txt` yet.

The same procedure is the plugin's agent skill `geo` (`GET /v1/skills/geo`, MCP resource `separe://skill/geo`), served where the plugin is on. Expected failures are tool errors (`isError: true`) with `{ error: { code, message, hint } }`.

### The tools

- **`geo_audit`**: citation readiness of one document (`id`, drafts by default), with fixes and a `suggestedPatch` for a missing summary. Without `id`, it audits the whole site (up to 500 pages), worst first. The answer is paged: `page`, `pageSize` (default 20, at most 100), `total` and `pages`. `routed` counts every page with a URL. `type` limits the site audit to one document type.
- **`geo_llms_txt`**: read the site llms.txt. `view` picks what:
  - `file` (default): the site llms.txt with counts per section, the documents left out and why (`no_url`, `noindex`, `excluded`), and the checks. `detail: true` lists every entry. `full: true` adds llms-full.txt: size, cap, sections in or out and every page's status. `fullText: true` adds the text.
  - `config`: the configuration (`config`), and what is in effect for a site and language (mode, blocks, header; `header.defaultTitle` and `header.defaultSummary` are what an empty H1 and summary fall back to). Also the block types, placeholders, sites, languages, history ids and `canEdit`.
  - `section`: what a generated `section` (`types`, `filter`, `order`, `limit`) would list, before saving.
- **`geo_llms_txt_update`**: change the configuration. Needs `admin`, and is annotated as a non-destructive, idempotent write. It takes one of:
  - `options`: llms keys. `sites` merge per site.
  - `header`: `{ site?, lang?, title?, summary?, notes? }`.
  - `custom`: `{ site?, lang?, markdown }`.
  - `restore`: a history id.

  `dryRun: true` returns the llms.txt before and after, a line diff, the llms-full.txt change and the problems, without saving.

  To leave one document out, set `geo.exclude: true` on it with `edit_document`, then publish it.
- **`geo_llms_txt_check_site`**: fetch the website's `/llms.txt` (`file: "full"` for `/llms-full.txt`) and compare it with the generated file. See [Check my site](#check-my-site). Annotated with `openWorldHint`.
- **`geo_page`**: one page (`id` or `path`) as answer engines get it: `format: "markdown"` (default) the Markdown version, `format: "jsonld"` its JSON-LD.
- **`geo_robots`**: robots rules, robots.txt text, the firewall presets that match the policy (`firewallPresets`), log rules for the allowed groups (`firewallRules`), and conflicts with the `firewall` settings you pass.
- **`geo_crawler_hits`**: AI crawler hits per category, bot and day.

## Settings

Each GEO setting has one place, in each project:

- **SEO › AI visibility**, the **llms.txt** and **llms-full.txt** tabs: the content of both files, with a live preview ([Manage the site llms.txt](#manage-the-site-llmstxt), [llms-full.txt](#llms-fulltxt)). **Settings › Modules & plugins › AI visibility › Configure** lists both and links there.
- **Settings › Modules & plugins › AI visibility › Configure**: **Markdown pages**, **AI readiness** and **AI crawlers**, as forms. A field you leave alone uses the default, or the server's when its `separe.config.*` sets one.

GEO has no server-wide settings in Server admin. To give every project the same crawler policy, set it in the plugin's entry of the server's `separe.config.*`:

```js
// separe.config.mjs (server)
export default {
  plugins: [
    { use: 'builtin:geo', options: { training: 'disallow', search: 'allow' } },
  ],
}
```

### Project: Markdown pages

- **Markdown pages**: serve a Markdown version of every page at the same address plus `.md`.
- **Markdown fields per type**: the fields of a page. Empty means the title, the summary and every rich text, FAQ, how-to and section field.

More: [Markdown pages](#markdown-pages).

### Project: AI readiness

- **AI readiness panel types**: the document types that show the panel in the editor. Empty means every type with a URL.
- **Pages count as stale after**: the freshness check.
- **Fields the checks read**: the **Summary field**, **Author field**, **Author document types** and **Publication date field** of your schema. The defaults match the demo schema. Change them when your field names differ.

More: [Citation readiness](#citation-readiness).

### Project: AI crawlers

- **AI training crawlers**: **Allow** (the default) or **Block**. Blocking has no effect on AI search.
- **AI search crawlers**: keep **Allow**. **Block** removes your site from AI answers and citations.
- **Count AI crawler hits**: counts visits your website reports. They show in AI visibility.

With several sites, each site can decide for itself. What each choice writes to robots.txt: [AI crawlers and robots.txt](#ai-crawlers-and-robotstxt).

## Common questions

**Does blocking training crawlers hurt my Google ranking?**
No. Google-Extended only controls Gemini training. Googlebot, Google Search and AI Overviews are not affected.

**My site shows no llms.txt. What is missing?**
The website must serve it on its own domain. Wire the [Next.js helpers](#nextjs-setup) or proxy the URLs ([Other frameworks](#other-frameworks)). Also check that **Serve llms.txt** is on.

**A page is missing from llms.txt. Why?**
The **Left out** list in AI visibility › llms.txt says why: no URL, noindex in SEO, or excluded. Each reason has a fix.

**Should I turn on llms-full.txt?**
Only if agents ask for it. Most read llms.txt and follow the links to the Markdown pages. A large site's llms-full.txt can pass the size cap, and later pages are then left out.

## Options

Set the options in one of three ways:

- **Studio:** see [Settings](#settings).
- **Server config:** the `options` of the plugin's `separe.config.*` entry are the defaults of every project.
- **API:** one settings page at a time, as below, or MCP `update_plugin_settings`. The pages are `llms`, `full`, `markdown`, `readiness` and `crawlers`.

  ```http
  PUT /v1/projects/:pid/plugins/geo/settings/crawlers
  Content-Type: application/json

  { "values": { "training": "disallow" } }
  ```

Every path validates against the options schema and answers `422 invalid_options` with the failing paths.

| Option | Default | Meaning |
|---|---|---|
| `llmsTxt` | `true` | Serve the site llms.txt |
| `llmsFull` | `false` | Serve llms-full.txt |
| `fullMaxKb` | `1024` | Size cap of llms-full.txt (16–8192) |
| `llmsMode` | `generated` | `generated`, `blocks` or `custom` ([modes](#modes)) |
| `blocks` | `[]` | The [blocks](#blocks) after the header |
| `entries` | | Per-document overrides |
| `customMarkdown` | | The fully custom file (per site), with [placeholders](#fully-custom-and-placeholders) |
| `variants` | | The header and custom file in another language |
| `combine` | `none` | `none`, `languages` or `sites`: [several languages in one file](#languages-and-sites) |
| `languageLabels` | `suffix` | With several languages in one file: `suffix` or `sections` |
| `fullOptional` | `false` | Optional sections in llms-full.txt |
| `fullPreamble` | `header` | llms-full.txt starts with the `header` (and text blocks) or the whole llms.txt (`index`) |
| `markdown` | `true` | Serve Markdown pages |
| `markdownFields` | | Fields per type for Markdown: `[{ type, fields }]` |
| `summaryField` | `summary` | The TL;DR field |
| `authorField` | `author` | The author field of types without a [byline](#authors-and-bylines) (reference or inline `geoEntity`) |
| `authorTypes` | `author`, `person`, the byline's `to` types | Document types an author reference may point to |
| `publishedField` | `publishedAt` | The publication date field |
| `freshnessMonths` | `12` | Older pages get a freshness warning (0: off) |
| `training` | `allow` | AI training crawlers (per site) |
| `search` | `allow` | AI search and citation crawlers (per site) |
| `siteName` | site name | The llms.txt H1 (per site) |
| `summary`, `notes` | | The llms.txt summary and notes (per site) |
| `sites` | | Per-site values: `[{ site, … }]` |
| `hitsTracking` | `true` | Count AI crawler hits |
| `panelTypes` | routed types | Types that show the AI readiness panel |

Shapes and notes:

- **`blocks`**: empty means one generated section per routed type.
- **`entries`**: `[{ id, lang?, pin?, title?, description? }]`.
- **`variants`**: `[{ lang, site?, siteName?, summary?, notes?, customMarkdown? }]`.
- **`sites`**: per-site values of `training`, `search`, `siteName`, `summary`, `notes` and `customMarkdown` ([per-site options](../reference/plugin-api/options-and-hooks.md#per-site-options)).

## HTTP routes

Routes are under `/plugins/geo/:projectId`.

- "Public" means anonymous callers may read published content of a **public** dataset. Private datasets need a token with `content:read`, like the core delivery API.
- Pass `?dataset=` for another dataset.

The routes:

- **`GET /llms.txt`** (public): the site llms.txt (`?site=`, `?lang=`, `?origin=`).

- **`GET /llms-full.txt`** (public): llms-full.txt.

- **`GET /md`** (public): one page as Markdown (`?path=` or `?id=`).

- **`GET /jsonld`** (public): `{ id, url, jsonLd }`. `?publisher=none` leaves the Article publisher out.

- **`GET /robots`** (public): `{ rules }` (Next.js `MetadataRoute.Robots`). `?site=` picks the site, and `?format=txt` returns text.

- **`GET /llms-preview`** (`content:read`): the preview report.

  ```text
  { text, sections, excluded, issues, full, robots }
  ```

- **`GET /llms/config`** (`content:read`): the llms.txt configuration and what is in effect (`?site=`, `?lang=`), as `geo_llms_txt { view: "config" }`.

- **`PUT /llms/config`** (`admin`; a dry run needs `content:read`): change it with the body below. The answer has the diff, as `geo_llms_txt_update`.

  ```text
  { options?, header?, custom?, note?, dryRun?, site?, lang? }
  ```

- **`POST /llms/preview`** (`content:read`): render unsaved options from the body below. This is the editor's live preview. The answer has sections with entries, left-out documents and issues, and with `full` the llms-full.txt report.

  ```text
  { options?, header?, custom?, site?, lang?, full? }
  ```

- **`POST /llms/section-test`** (`content:read`): what a generated section would list.

  ```text
  { section, site?, lang? }
  ```

- **`GET /llms/history`** (`content:read`): the history, newest first.

  ```text
  { history: [{ id, at, actor, note, summary }] }
  ```

- **`POST /llms/history/:id/restore`** (`admin`; a dry run needs `content:read`): restore a saved configuration. The body is `{ dryRun? }`.

- **`POST /llms/exclude`** (`content:write`): set `geo.exclude` on the document. The body is `{ id, exclude }`, and the answer is shaped as below.

  ```text
  { mode: "published" | "draft", message, hint? }
  ```

- **`GET /llms/check`** (`content:read`): fetch the website's file and compare (`?site=`, `?lang=`, `?file=llms|full`).

- **`GET /audit`** (`content:read`): one document (`?id=`, `?perspective=`) or the site (`?type=`, and `?limit=`, default 50, at most 500).

- **`GET /hits`** (`content:read`): the hits report (`?days=`, 1–90, default 30).

- **`POST /hits`** (`content:read`): report hits, at most 500, with the body below. `kind` is `html`, `md`, `llms` or `other`.

  ```text
  { hits: [{ userAgent | token, kind, count }] }
  ```

Caching:

- Anonymous reads of a public dataset carry the `Cache-Control` of the project's [cache settings](../self-hosting/performance-and-caching.md). The default is `public, max-age=60, s-maxage=60, stale-while-revalidate=600`. They have an `ETag` and answer `304` to `If-None-Match`.
- Every other answer carries `private, no-store`.

## Errors

Errors use the core error envelope `{ "error": { "code", "message", "hint" } }`.

- **`geo_bad_request`** (400): `md` or `jsonld` without `path` or `id`, a body that is not a JSON object, or a bad hits body.
- **`geo_no_dataset`** (400): the call needs a dataset. Pass `?dataset=`, or use the project's default dataset.
- **`geo_not_found`** (404): no published page at that path or id.
- **`geo_not_routable`** (404): the document has no public URL (no permalink, or a private type).
- **`geo_unknown_site`** (404): `?site=` names no site of the project.
- **`geo_llms_off`, `geo_llms_full_off`, `geo_markdown_off`** (404): the file is turned off by an option.
- **`geo_history_not_found`** (404): no saved configuration with that id.
- **`plugin_disabled`** (404): the plugin is off in this project.
- **`geo_too_many_hits`** (413): more than 500 hits in one request.
- **`geo_invalid_section`** (422): a section's GROQ `filter` or `order` is invalid.
- **`geo_invalid_config`** (422): a configuration change has problems, or names an option that is not an llms.txt option. Problems are block types, keys, required titles, relative URLs, and unknown sites or languages.
- **`geo_no_site_url`** (422): Check my site, but the site has no URL (**Settings › Websites**).
- **`geo_check_unavailable`** (501): Check my site, but the server gives plugins no outbound requests.
- **`forbidden`** (403): saving or restoring without `admin`, or excluding without `content:write`.

## Privacy

Only documents with a public URL are ever exposed.

- URLs come from the [route index](urls-and-routing.md), which never indexes [private types](forms.md). Leads, form submissions and other private documents cannot reach the site llms.txt or a Markdown page, even through a section filter that names their type.
- Referenced documents contribute only their URL. The author contributes only its name and entity fields.
- Readers' permissions apply. Anonymous callers see public datasets only, and a token's read scope limits what it can list.

## See also

- [Plugins](../extending/plugins.md): built-in plugins, writing your own.
- [URLs and routing](urls-and-routing.md), [Multisite](multisite.md), [Firewall](../self-hosting/firewall.md), [Analytics](../self-hosting/analytics.md), [Next.js](frameworks/nextjs.md).
- [`plugins/geo/README.md`](../../plugins/geo/README.md): the marketplace listing and agent skill.
- [`plugins/geo/CORE-NEEDS.md`](../../plugins/geo/CORE-NEEDS.md): proposed core APIs.
