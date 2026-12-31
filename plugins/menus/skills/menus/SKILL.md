---
name: menus
description: Build and check the website's navigation menus with the Menus plugin: menu documents with nested items (a page, a URL, an email, a phone number, an anchor or a file), the locations a site declares (header, footer, …) and which menu each shows, and items whose page was deleted or unpublished. Use when a person asks to add, reorder or nest menu items, to change the header or footer navigation, why a link is missing from a menu, or which menu a location shows.
metadata:
  plugin: menus
  audience: server
---

# Navigation menus with the Menus plugin

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

The plugin `menus` adds the document type `menu`. It is built in and off until a project admin turns it on. Load its tools with `…/mcp?toolsets=core,menus`. Guide: [Menus](../../../../docs/guides/menus.md). Reference: [Menus reference](../../../../docs/reference/menus.md).

## Start here

`menus_overview` returns, for every site:

- `locations[]`: the locations the site declares, each with the published `menu` it shows, `issues` (items left out) and `others` (menus that claim the same location on the same footing);
- `draft`: present when the drafts would show another menu after publishing;
- `unassigned`: menus without a location; `undeclared`: location names menus use that no site declares;
- `maxDepth`: the levels a menu may nest (1 is a flat list).

`menus_location { location, site, lang }` returns one location's menu as the website gets it: `items[]` with `label`, `href` (resolved for the language and site), `newTab`, `external`, the linked document's `id`, and `children`. Add `draft: true` to read the drafts.

## The shape of a menu

```json
{
  "_type": "menu",
  "title": "Main menu",
  "locations": ["header"],
  "_sites": ["main"],
  "items": [
    { "_key": "company", "_type": "menuItem", "label": { "en": "Company", "de": "Firma" }, "children": [
      { "_key": "about", "_type": "menuItem", "link": { "_type": "link", "kind": "internal", "reference": { "_type": "reference", "_ref": "page-about", "_weak": true } } }
    ] },
    { "_key": "docs", "_type": "menuItem", "label": { "en": "Docs" }, "link": { "_type": "link", "kind": "external", "href": "https://docs.example.com", "newTab": true } }
  ]
}
```

- `label` is localized. Leave it out on an item that links to a page: the website shows the page's title.
- An item without `link` is a heading that only opens its sub-items.
- `link` is the core link field with `kind` `internal`, `external`, `email`, `phone`, `anchor` or `file`. Internal links are weak references: the page can be unpublished or deleted, and the menu leaves the item out.
- Every item needs a unique `_key` within the menu.
- A menu for fewer sites (`_sites`) wins a location over one for every site; on the same footing the newest wins.

## Change a menu

Menus are documents: use the core tools.

1. Read it with `get_document { id }`.
2. Change `items` or `locations` with `edit_document` (dry run first). To move an item, rewrite the list with the item at its new place; keep its `_key`.
3. Publish with `publish { id }`. The website shows published menus only.

## Fix items that need attention

Each entry of `issues` has the item's `key`, its `path` in the menu document and a `problem`:

- `target_missing`: the page was deleted, or you may not read it (a restricted document: ask before you change the item). Point the item at another page, or remove it.
- `target_unpublished`: the page is a draft only. Publish the page, or leave the item: it comes back when the page is published.
- `no_url`: the page has no URL on this site in this language. Check `_sites` of the page and its permalink.
- `no_label`: the item has neither a label nor a page to take one from. Give it a label.

Before you unpublish or delete a page, check the menus that link to it with `query { query: "*[_type == \"menu\" && references($id)]{_id, title, locations}", params: { id } }` and tell the person which menus lose the item.

## Locations

The locations are plugin options: Settings › Modules & plugins › Menus › Locations, with a list per site under Per website. Read and change them with `get_plugin_settings` and `update_plugin_settings { plugin: "menus", section: "locations", values }` (a site's own list goes in `values.sites: [{ site, locations }]`). A change [always waits for a person](../../../../docs/reference/permissions.md#always-approval) in Tasks; its dry run runs at once. Names are lowercase letters, digits and dashes (`header`, `footer-legal`); the website asks for a location by its name.
