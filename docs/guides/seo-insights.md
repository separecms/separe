---
updated: 2027-01-02
---

# SEO insights

SEO insights shows how your pages do in Google Search and what to improve first. It reads Google Search Console and puts the numbers next to every document. It also suggests internal links between related pages, with or without Google.

- **Editors** open the **SEO insights** panel in the editor, and the **Search insights** page for the whole site.
- **Agents** use its MCP tools and the `seo-insights` skill.
- **Developers** use its HTTP routes.

It pairs with the built-in [SEO plugin](seo.md). SEO checks the page itself: meta fields, the analysis and score, previews, sitemap and robots. SEO insights covers what happens after publishing: clicks, impressions, positions, queries, and links between pages.

**On this page**

- [What it shows](#what-it-shows)
- [Turn it on](#turn-it-on)
- [Connect Google Search Console](#connect-google-search-console)
- [Test the connection](#test-the-connection)
- [Settings](#settings)
- [The panel in the editor](#the-panel-in-the-editor)
- [The Search insights page](#the-search-insights-page)
- [How the numbers work](#how-the-numbers-work)
- [Opportunities](#opportunities)
- [Link suggestions](#link-suggestions)
- [Common recipes](#common-recipes)
- [FAQ](#faq)
- [For agents](#for-agents)
- [HTTP API](#http-api)
- [Refresh at a fixed time](#refresh-at-a-fixed-time)
- [Multisite and languages](#multisite-and-languages)
- [Security and privacy](#security-and-privacy)
- [Error codes](#error-codes)
- [Demos and tests without Google](#demos-and-tests-without-google)

## What it shows

**Search performance**, from Google Search Console:

- clicks, impressions, click-through rate (CTR) and average position of each page;
- the last 28 days against the 28 days before;
- a 13-week trend and the top queries per page;
- the same for the whole site, with the daily series and the top queries.

**Opportunities**: pages that could get more clicks, each with the next step.

- Few clicks for the position: rewrite the title and description.
- Almost on page one: improve the content and link to it.
- Losing clicks: refresh the content.
- The top query is missing from the SEO title.

**Content insights**, without Google:

- the most prominent words of a document;
- related pages it should link to, and related pages that should link to it;
- how many pages link to it, and pages no other page links to.

## Turn it on

SEO insights ships with Separe as an optional plugin.

1. An instance admin installs it in **Server admin › Modules & plugins › SEO insights › Install**. A server with `plugins/separe.config.mjs` already loads it.
2. A project admin turns it on in **Settings › Modules & plugins**. It is off in new projects (`defaultEnabled: false`), because its search data needs a Search Console connection. The demo turns it on in the Demo site.

Link suggestions work right away. Search data needs the connection below.

## Connect Google Search Console

The plugin reads Search Console with a Google **service account**: a robot account with a key. It gets read-only access to your Search Console property and nothing else. You need a Google account that is an owner or full user of the property.

### 1. Create a Google Cloud project

1. Open [console.cloud.google.com](https://console.cloud.google.com/).
2. Pick a project in the top bar, or create one, for example `separe-seo`.

### 2. Enable the Search Console API

1. Go to **APIs & Services › Library**.
2. Search for **Google Search Console API**.
3. Choose **Enable**.

### 3. Create the service account and its key

1. Go to **IAM & Admin › Service accounts › Create service account**.
2. Name it, for example `separe-search-console`. Skip the optional roles: it needs none in Google Cloud.
3. Open the new account › **Keys › Add key › Create new key › JSON**.
4. Google downloads a JSON file. Keep it safe: it is the account's password.

Copy the account's email. It looks like this:

```text
separe-search-console@separe-seo.iam.gserviceaccount.com
```

Some organizations block key creation (the policy `iam.disableServiceAccountKeyCreation`). An admin of your Google organization can allow it for this project.

### 4. Add the service account to Search Console

1. Open [search.google.com/search-console](https://search.google.com/search-console) and pick your property.
2. Go to **Settings › Users and permissions › Add user**.
3. Paste the service account email and choose **Restricted**. Read access is all the plugin needs.

Repeat this for every property the project uses: one per website, or one domain property for all subdomains.

### 5. Paste the key in Separe

The key belongs to the server: one service account serves every project. An instance admin pastes it. With more than one organization on the server, say next [which property belongs to which](#several-organizations-on-one-server).

1. Open the **Plugins** tab of **Server admin › Modules & plugins** and choose **Configure** on the SEO insights row.
2. Paste the whole JSON file into **Google service account key (JSON)**.
3. Save.

The key is stored encrypted and never shown again. No project can change it or read it.

A script sets it over the API (instance admins):

```http
PUT /v1/instance/plugins/seo-insights/settings/connection
Content-Type: application/json

{ "values": { "serviceAccountKey": "<the JSON key as a string>" } }
```

An agent cannot do this step: secrets of plugins are [Studio only](../reference/permissions.md#agent-boundaries), so it asks a person.

### 6. Check it

Open **SEO › Search insights** in the project's sidebar and choose **Test connection**. The first refresh starts on its own. It takes from seconds to a minute. The plugin finds each website's property from its URL; when it picks the wrong one, [fix the property](#fix-a-wrong-property).

## Test the connection

The test signs in with the key, lists the properties the service account can read, and shows the property each site uses.

- **Studio:** **Search insights › Test connection**, or **Server admin › Modules & plugins › SEO insights › Configure › Test**.
- **MCP:** `seo_insights_test_connection` (admins).
- **HTTP** (admins):

  ```http
  GET /plugins/seo-insights/:pid/connection
  ```

The answer:

```json
{
  "ok": true,
  "email": "separe-search-console@separe-seo.iam.gserviceaccount.com",
  "properties": [
    { "property": "sc-domain:example.com", "permission": "siteRestrictedUser" }
  ],
  "sites": [
    {
      "site": "main",
      "url": "https://www.example.com",
      "properties": ["sc-domain:example.com"],
      "source": "auto",
      "error": null
    }
  ]
}
```

When something is missing, the answer names it and says how to fix it. The common problems:

- **`seo_insights_invalid_key`**: the text is not a service account's JSON key. An OAuth client file or an API key does not work.
- **`seo_insights_api_disabled`**: the Search Console API is off in the key's Google Cloud project. Enable it (step 2) and wait a minute.
- **`seo_insights_no_property`**, **`seo_insights_no_access`**: the service account is not a user of the property (step 4), or the property is spelled wrong. A domain property is written `sc-domain:example.com`.
- **`seo_insights_auth_failed`**: Google refused the key. It was deleted or disabled, or the server's clock is wrong. Create a new key.

## Settings

Each setting has one place:

- **Server admin › Modules & plugins › SEO insights › Configure**: the Google service account key. Instance admins set it.
- **Settings › Modules & plugins › SEO insights › Configure** in a project: this website's property, which types get the panel, and when a page counts as an opportunity. A field you leave alone uses the default, or the server's when its `separe.config.*` sets one.

The **Search insights** tab of SEO has a **Settings** button to the project's pages. Each screen starts with a short box: what SEO insights does, where you see the results, and a **Read the guide** link to this page.

### Server-wide: Search Console

**Google service account key (JSON)**: one key for every project of the server. The service account must be a user of every project's Search Console property ([Connect Google Search Console](#connect-google-search-console)).

### Project: Search Console

![The project's Search Console page of SEO insights: the orientation box, the Search Console property field with an example, and the Per website section for sites with their own property. The service account key is set once for the server in Server admin › Modules & plugins › SEO insights › Configure](../images/plugin-settings/seo-insights-project-connection.webp)

- **Search Console property**: leave it empty, and the plugin finds the property from the website URL (**Settings › Websites**). It prefers a domain property, and never reads two properties that cover the same pages. Set it only when the match is wrong:

  ```text
  sc-domain:example.com
  https://www.example.com/
  ```

- **Per website**: in a project with several websites, each site can have its own property. An empty value uses the one above.

### Project: Panel and opportunities

- **Document types**: the types that get the panel and link suggestions. Empty means every type with a URL.
- **When a page is an opportunity**:
  - **Minimum impressions** (default 100): how often a page must appear in Google in 28 days before it gets advice on its title or on reaching page one. A small site may lower it, so its pages get advice at all.
  - **Losing clicks at** (default 30 %): a page is losing clicks when it got this much less than in the 28 days before.

What each opportunity means: [Opportunities](#opportunities).

## The panel in the editor

Open a document and choose **SEO insights** in the editor header (in the SEO group). The panel has two tabs.

**Search** shows the page's numbers for the last 28 days:

- clicks, impressions, CTR and average position, each with its change;
- clicks per week for 13 weeks;
- **What to improve**: the page's opportunities with the next step. With AI on in the project, **Suggest titles with AI** writes three SEO titles for the top query. It only suggests: copy one into the SEO title field.
- **Top queries**: up to 10, with clicks, impressions and position.

A document with URLs in several languages or sites gets a picker for each URL.

**Links** works without Google:

- **Prominent words**: what the text is about, by weight. The title counts three times.
- **Pages linking here** and **Links to pages**: counts over the published site.
- **Link to these pages**: related pages this one does not link to yet.
- **Pages that could link here**: related pages that do not link to this one yet.

The Links tab reads the draft, so a link you add shows at once. The other pages are their published versions.

## The Search insights page

**Search insights** is a tab of **SEO** in the project's sidebar (Insights section). It has four tabs of its own. The URL keeps the tab, site and filters, so a view can be shared.

- **Overview**: the site's clicks, impressions, CTR and position with their changes, the daily chart, opportunities per kind, top queries and top pages.
- **Pages**: every page with search data, sortable by clicks, change, impressions, CTR or position, and searchable by URL or query. A page links to its document.
- **Opportunities**: every page with advice, the most potential clicks first, filtered by kind.
- **Unlinked pages**: published pages that no other page and no menu of the [Menus plugin](menus.md) links to (homepages excepted). Works without Google.

The header shows when the data was fetched, **Refresh** (needs `content:write`) and, for admins, **Test connection**.

On the project dashboard, the **Search insights** widget shows clicks and impressions of the last 28 days against the 28 before, the top queries and how many pages have opportunities. It reads the stored data and never starts a refresh. It shows where the plugin is on ([Dashboards](dashboards.md)); agents read it with `get_widget_data { widget: "seo-insights.search" }`.

## How the numbers work

- **The window.** "Last 28 days" ends three days ago, because Google finishes a day's data after about two days. It is compared with the 28 days before it.
- **Refresh.** The plugin fetches the data once a day, as a [background job](../reference/plugin-api/context.md#background-jobs) of the project. The first time someone opens the panel, the page or an MCP tool after connecting, the job starts. From then on it runs every day by itself, also after a restart. Nobody waits for it. **Refresh** fetches now, at most once a minute.
- **Failed refreshes.** When every site fails, the job tries again after 5 minutes, 30 minutes and 2 hours, then on the next day. Admins see the job with `GET /v1/projects/:pid/plugins/seo-insights/jobs` (agents: `call_api`).
- **What is kept.** Each refresh fetches 13 weeks fresh and replaces the stored data. Nothing older is kept. An admin deletes it all with `DELETE /plugins/seo-insights/:pid/data`. Removing the key ends the daily job at its next run.
- **Limits.** Up to 5,000 pages per site (those with the most impressions) and the top 10 queries per page.
- **Queries.** Google leaves out rare queries for privacy, so the queries of a page add up to fewer clicks than the page.
- **Pages and documents.** Search Console reports URLs. The plugin finds the document behind each URL through the project's URL settings (Settings › Languages & URLs), when you look. A renamed page maps to its document at once. A URL your website renders by itself shows as "No document".
- **Position.** The average of the page's best position in each search, weighted by impressions. Lower is better.

## Opportunities

Each opportunity has a **potential**: an estimate of the clicks a month the page could gain or win back. Lists show the biggest first.

- **Few clicks for its position** (`low-ctr`): at least the minimum impressions, an average position of 10 or better, and a CTR under half of what that position usually gets (about 28% at 1, 11% at 3, 2.4% at 10, from published click-through studies). Next step: rewrite the SEO title and meta description for the top query.
- **Almost on page one** (`almost-page-one`): at least the minimum impressions and an average position between 8 and 20. Next step: improve the content for the top query and link to the page from related pages.
- **Losing clicks** (`decaying`): at least 10 clicks in the 28 days before, and the decay threshold less now. Next step: refresh the page.
- **Top query missing from the title** (`query-not-in-title`, in the panel and per document): the query with the most impressions is not in the SEO title (or the title).

## Link suggestions

The plugin reads the published documents with a URL that you may read, the way a visitor sees them: private fields never count.

1. It takes each document's words without common words (English, Slovak, Czech and German lists), weights them by how rare they are on the site, and keeps the top 25.
2. Two documents are related when they share strong words. Pages in another language are left out.
3. Links count both ways: links in rich text (to a document, or to a URL of the site) and references to other documents.

A path such as `/about` in a page means that page's own website.

Links are read from every page, so **Unlinked pages** and the number of links to a page are complete. The words are compared for the first 3,000 pages: on a larger site the suggestions come from those, and the panel says so.

The result is cached until the next publish.

## Common recipes

### Several organizations on one server

The service account reads the properties of all of them, so an instance admin says which organization reads which:

1. Open **Server admin › Modules & plugins › Plugins** and choose **Configure** on the SEO insights row.
2. Write one line per property in **Properties per organization**: the organization's slug, a space, and the property.

   ```text
   acme sc-domain:acme.com
   acme https://shop.acme.com/
   globex sc-domain:globex.com
   ```

3. Save. Each project uses its organization's properties from the next refresh.

A project cannot use a property without a line for its organization, not even by naming it. Its test does not show the others. Search data it stored before is deleted with the next refresh. A server with one organization needs no lines.

### Add a new website

The server's service account reads every project's property. For a new website:

1. Add the service account's email as a user of the website's Search Console property ([step 4](#4-add-the-service-account-to-search-console)).
2. On a server with several organizations, [assign the property](#several-organizations-on-one-server).
3. Turn SEO insights on in the project (**Settings › Modules & plugins**).
4. Run **SEO › Search insights › Test connection**.

### Fix a wrong property

The test shows the property each site uses. When it is the wrong one:

1. Open **Settings › Modules & plugins › SEO insights › Configure › Search Console**.
2. Enter the property exactly as Search Console names it, for example `sc-domain:example.com`.
3. Save and test the connection again.

### Get advice on a small site

Pages with few impressions get no title or page-one advice. Lower **Minimum impressions** under **Panel and opportunities**, for example to 30. An agent does the same after a dry run:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo-insights",
    "section": "analysis",
    "values": { "opportunities": { "minImpressions": 30, "decayPercent": 30 } },
    "dryRun": true
  }
}
```

### Show the panel only on blog posts

Add only the blog post type under **Panel and opportunities › Document types**, and save.

## FAQ

**Why are there no numbers yet?**
Google needs data first. A new property has none for a few days. Also check that the service account is a user of the property: **Test connection** lists the properties it can read.

**Is the key safe in Separe?**
It is encrypted and never shown again, and the account can only read Search Console. Remove it in Search Console to revoke access at once.

**Do link suggestions need Google?**
No. They work from your published content as soon as the plugin is on.

**The numbers differ from Search Console. Why?**
Separe's "last 28 days" ends three days ago, because Google finishes a day's data late. The data refreshes once a day, and Google leaves rare queries out. See [How the numbers work](#how-the-numbers-work).

**Can each website of a project use its own property?**
Yes. Set it per site under **Per website** on the Search Console page.

## For agents

The tools are in the `seo-insights` toolset (`…/mcp?toolsets=core,seo-insights`), and any connection can call them by name. The skill `seo-insights` explains the workflow.

- **`seo_insights_site`** `{ site?, sort?, order?, page?, pageSize? }`: start here. `status` says whether Search Console is connected, when the data was fetched, the window, the property per site, and any problem with its hint. Then the site's totals, daily series, top 10 queries and pages and opportunity counts. With `sort`, one page of the page list too.
- **`seo_insights_document`** `{ id }`: one document's numbers per URL, change, trend, top queries and opportunities.
- **`seo_insights_opportunities`** `{ site?, kind?, page?, pageSize? }`: pages with advice, the most potential first, 20 per page (`pageSize` up to 100).
- **`seo_insights_links`** `{ id, limit? }`: prominent words, `linkTo`, `linkFrom`, `inbound`, and `inMenu` when a published menu links to it. Works without Google.
- **`seo_insights_sync`**: refresh now (`content:write`).
- **`seo_insights_test_connection`**: the connection test (admins).

The reading tools need `content:read` and are read-only. A typical run: `seo_insights_opportunities`, then `seo_insights_document` for a page, then a better title written to the draft with the core edit tools, checked with the SEO plugin's `seo_audit`.

## HTTP API

The routes are under `/plugins/seo-insights/:pid`, with a session or a bearer token, in the project's default dataset (`?dataset=` for another one).

Reading needs `content:read`:

- `GET /status`: the connection, the refresh state, the window and the property per site. Admins also get the service account's email.
- `GET /documents/:id`: one document's performance (`pages[]` with `current`, `previous`, `change`, `trend`, `queries`, `opportunities`).
- `GET /documents/:id/links?limit`: prominent words and link suggestions.
- `GET /site?site`: the site overview.
- `GET /pages?site&sort&order&q&page&pageSize`: the page list. `sort` is `clicks`, `impressions`, `ctr`, `position` or `change`.
- `GET /opportunities?site&kind&page&pageSize`: the opportunities, with `counts` per kind.
- `GET /orphans?site&page&pageSize`: pages of a site (default: the first) that no other page and no menu links to.

Writing needs `content:write`:

- `POST /sync`: refresh now. It waits up to 25 seconds, then answers `running: true` and finishes in the background.
- `POST /documents/:id/title-suggestions` `{ url? }`: three SEO titles from the server's AI. It needs AI for you in the project (`ai:use`, and the project allowed to use the server's models).

Admins:

- `GET /connection`: the connection test.
- `DELETE /data`: delete the stored search data.

Paged lists answer `{ items, page, pageSize, total, pages }`.

## Refresh at a fixed time

The daily job runs a day after the last refresh, at whatever time that was. To have fresh numbers at a fixed time, for example every morning, add an automation with a schedule trigger and the step `plugin:seo-insights/sync`:

```json
{
  "id": "search-data",
  "title": "Refresh search data",
  "trigger": { "type": "schedule", "cron": "0 6 * * *", "timezone": "Europe/Bratislava" },
  "steps": [{ "id": "sync", "type": "plugin:seo-insights/sync", "with": {} }]
}
```

The step returns `{ syncedAt, sites, error }`. See [Automations](automations.md).

## Multisite and languages

- Each site (Settings › Websites) reads its own property, found from its URL and its language domains, or set per site.
- A domain property covers its subdomains too. When one of them is another site of the project, its pages are left out of this site's pages, totals and queries.
- A document with field-level languages has one URL per language. The panel shows each.
- With document-level translations, each language is its own document with its own numbers.
- The site pickers on the page and the `site` parameter of the routes and tools choose the site.

## Security and privacy

- The key is a plugin secret, encrypted with `SEPARE_SECRET_KEY` and never returned by the API.
- The service account only reads Search Console (scope `webmasters.readonly`). Remove it in Search Console to revoke access at once.
- The plugin calls only `oauth2.googleapis.com` and `www.googleapis.com`, through the server's outbound guard.
- Search Console has no personal data: it counts searches. Queries are aggregated, and rare ones are left out by Google.
- Every caller sees documents through their own permissions. A role limited to some types sees only those documents in the lists. URLs without a readable document show as "No document".
- Refreshing, testing and deleting data are in the project's audit log (`plugin.seo-insights.sync`, `.test`, `.delete-data`).

## Error codes

- `seo_insights_not_connected` (409): no key is set.
- `seo_insights_invalid_key` (422): the key is not a service account's JSON key.
- `seo_insights_auth_failed` (422): Google refused the key.
- `seo_insights_api_disabled` (422): the Search Console API is off in the key's Cloud project.
- `seo_insights_no_access` (422): the service account cannot read the property.
- `seo_insights_no_property`, `seo_insights_no_site_url`: a site has no property that covers it, or no URL. Reported per site in the status.
- `seo_insights_google_unavailable` (502), `seo_insights_google_error` (502): Google failed. Try again later.
- `seo_insights_sync_failed` (502): a refresh failed without a more specific code. The message says why.
- `rate_limited` (429): Google's quota, or a second refresh within a minute.
- `llm_not_configured` (409): title suggestions without AI.
- `not_found` (404), `bad_request` (400): an unknown document, site, sort or kind.

## Demos and tests without Google

Start the server with `SEPARE_SEO_INSIGHTS_MOCK=1` and use the key `mock`:

```bash
SEPARE_SEO_INSIGHTS_MOCK=1 SEPARE_CONFIG=plugins/separe.config.mjs npm start
```

The plugin then answers with made-up, stable numbers for the project's own published pages, with no network. It also works when `NODE_ENV=test`. Never set it in production.
