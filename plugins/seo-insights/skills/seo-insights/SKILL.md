---
name: seo-insights
description: Improve pages with search data from Google Search Console and internal link suggestions, through the SEO insights plugin. Use when a person asks how a page or the site performs in Google, which pages lose traffic, which pages to improve first, why a page gets few clicks, or which pages should link to each other.
metadata:
  plugin: seo-insights
  audience: server
---

# Improve pages with SEO insights

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Guide: [SEO insights](../../../../docs/guides/seo-insights.md). Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

The plugin reads Google Search Console once a day. Numbers cover the last 28 days, compared with the 28 days before; the window ends three days ago because Google finishes a day's data after about two days. The built-in `seo` plugin owns the page itself (meta fields, analysis, previews); use its `seo_audit` tool for on-page fixes.

## 1. Check the connection

Call `seo_insights_site` and read its `status`.

- `connected: false`: there is no service account key. Tell the person that an instance admin adds it in Server admin › Plugin settings › SEO insights (an instance admin's agent can call `update_plugin_settings` with `scope: "instance"`, `section: "connection"` and `values.serviceAccountKey`), and link the guide. Link suggestions (`seo_insights_links`) still work.
- `error`: a named problem with a `hint`. Relay the hint. Admins can run `seo_insights_test_connection`.
- `syncedAt: null` with no error: the first refresh is running or has not run. Call `seo_insights_sync` (needs `content:write`).

## 2. Find what to improve

Call `seo_insights_opportunities` (optionally `kind`, `site`, `limit`). Items are sorted by `potential`, the clicks a month the page could gain or win back.

- `low-ctr`: few clicks for its position. Rewrite the SEO title and meta description for the `topQuery`.
- `almost-page-one`: average position 8 to 20. Improve the content for the top query and add internal links to it.
- `decaying`: clicks down against the previous 28 days. Refresh the content.

`seo_insights_site` gives the totals, the trend, top queries and top pages.

## 3. Work on one page

1. Call `seo_insights_document` with the document id. Read `pages[].current`, `change`, `queries` and `opportunities` (it adds `query-not-in-title`).
2. For titles and descriptions, write two or three candidates that contain the top query, stay under about 60 characters (titles) and 160 (descriptions), and match the page. Check them with `seo_audit`, then write the draft with the core edit tools (dry run first). Never publish without the person's go-ahead.
3. For internal links, call `seo_insights_links`: `linkTo` lists related pages this one does not link to, `linkFrom` related pages that could link here, with the `shared` words. Add links in the drafts with a short, descriptive anchor text.

## 4. Report

Say which pages you changed, what the numbers were, and that results show in Search Console after Google recrawls the page (days to weeks). Do not promise rankings.
