---
updated: 2027-01-02
---

# SEO: broken links

Links on your published pages that lead nowhere or go through a redirect: where to see them, how links to other websites are checked, and how to fix a page that moved.

The guide, with the site defaults, the `seo` field and the content analysis, is [SEO](../seo.md).

**On this page**

- [See the links](#see-the-links)
- [The problems](#the-problems)
- [Check links to other websites](#check-links-to-other-websites)
- [Fix a link](#fix-a-link)
- [Pages your website renders itself](#pages-your-website-renders-itself)
- [Agents and the API](#agents-and-the-api)

## See the links

1. Open **SEO › Audit** and pick the view **Links**. In a project with several sites, pick the site at the top.
2. Each row is one link with a problem, the worst first, and the pages it is on.
3. Click a page to open it in the editor.

The **SEO analysis** tab of a document names its own broken links, and they lower its score. The **Pages** view counts the documents that have some under **Issues**.

The check reads links in rich text, mentions of documents, and the links, buttons and calls to action in other fields (`href`, or the `url` of such an object). Hidden sections are left out. Only published, public documents are read, never drafts or private ones.

## The problems

- **No such page** (`missing_page`): the link goes to your website, and no page has this address.
- **Not published** (`unpublished`): the link points to a document that is not published.
- **Broken** (`broken`): the address answers 404 or 410.
- **No answer** (`unreachable`): the website did not answer, or answered with an error, twice in a row.
- **Redirects** (`redirected`): the address on your website redirects to another one.
- **Moved** (`moved`): another website moved the page for good (301 or 308).

Links between your own pages are checked as you look, without a request. **Broken**, **No answer** and **Moved** need the check of other websites.

## Check links to other websites

It is off by default, because the server sends requests to the websites you link to.

1. Open **Settings › Modules & plugins › SEO › Configure › Analysis**.
2. Turn on **Check links to other websites** and save.
3. Open **SEO › Audit › Links**. The first check starts within a minute. **Check now** starts one by hand.

How it works:

- **Once a day**, in the background. A link that answered is asked again after six days, one that did not in the next run.
- **A short request.** It asks for the headers, and for the first byte where a server does not answer that. Nothing about your project is sent. The user agent is `SepareLinkCheck`.
- **Slowly.** One website gets at most one request at a time and about three a second. A run asks up to 2,000 links, 200 of one website; the rest waits for the next run.
- **Refusals are no problem.** Many websites answer robots with 401, 403 or 429. Such a link is not listed.
- **Private addresses are never asked** ([outbound requests](../../reference/plugin-api/context.md#ctxfetch)). A link to one is listed as broken.
- Files of your own website (`/files/menu.pdf`) and pages Separe does not know are asked too. When your website answers, the link is fine.

Turning the check off ends it and deletes what the websites answered.

## Fix a link

- **The page moved.** When exactly one page's address ends like the missing one, the row names it. **Add redirect** sends visitors of the old address there. Check first that it is the right page: it was found by its address only. This needs the right to publish.
- **Anything else.** Open the page, change or remove the link, and publish.

A redirect keeps old links working everywhere, in Google too. Changing the link itself is faster for visitors, so do that where you can ([Redirect manager](../urls-and-routing.md#redirect-manager)).

## Pages your website renders itself

A page that only the website's code knows, such as `/search`, has no document. List it in the site defaults: **Content › Site settings › SEO › App routes** ([App routes](../seo.md#app-routes)). Links to it count as fine, and it gets a title and a place in the sitemap.

## Agents and the API

- **`seo_audit`** `{ links: true, site?, code?, page?, pageSize? }` returns one page of the links with a problem. Each has `code`, `severity`, `href` or `ref`, `count`, and `pages` with the document and the field (`path`).
- `to` is the new address of a redirected link. `suggestion` is the page a missing one most likely meant.
- `redirects` has the proposed redirects of the rows, ready for a dry run:

  ```json
  { "upsert": [{ "from": "/old-blog/coffee", "to": "/blog/coffee", "site": "main" }], "dryRun": true }
  ```

  Pass it to `update_redirects` ([Redirects](../../reference/mcp-tools/content.md)).

Over HTTP:

- **`GET /plugins/seo/:pid/links`** (`content:read`): the same answer. Query: `?site=&code=&page=&pageSize=`.
- **`POST /plugins/seo/:pid/links/check`** (`content:write`): starts a check of other websites in the background, `202 { started }`. `409 seo_external_links_off` while the setting is off.
