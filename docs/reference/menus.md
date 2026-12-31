---
updated: 2026-12-31
---

# Menus reference

This page lists every type, setting, route, MCP tool and error of the built-in **Menus** plugin (`menus`). To set it up, read the [Menus guide](../guides/menus.md).

**On this page**

- [Types](#types)
- [Settings](#settings)
- [Which menu a location shows](#which-menu-a-location-shows)
- [Resolved items](#resolved-items)
- [HTTP routes](#http-routes)
- [MCP tools](#mcp-tools)
- [Next.js helper](#nextjs-helper)
- [Studio](#studio)
- [Errors](#errors)

## Types

The plugin merges two types into the schema of every project where it is on. They are marked `plugin: "menus"`.

### menu

A document type, site scoped (`siteScoped: true`, so it has `_sites`).

- **`title`** (`string`, required, at most 80 characters): for editors.
- **`locations`** (`string[]`): the location names it shows in. Validator `menus.locations`: a warning for a name that none of the menu's sites declares, and for a name listed twice.
- **`items`** (`menuItem[]`): the top level.

```json
{
  "_type": "menu",
  "title": "Main menu",
  "_sites": ["main"],
  "locations": ["header"],
  "items": [
    { "_key": "about", "_type": "menuItem", "label": { "en": "About", "de": "Über uns" },
      "link": { "_type": "link", "kind": "internal", "reference": { "_type": "reference", "_ref": "about", "_weak": true } },
      "children": [] }
  ]
}
```

### menuItem

An object type. Validator `menus.item` (on the item): an item needs a label, or a link to a page whose title it uses.

- **`label`** (`string`, localized, at most 80 characters): empty on an item that links to a page uses the page's title.
- **`link`** (`link`, `weak: true`, `options.text: "none"`): kinds `internal`, `external`, `email`, `phone`, `anchor` and `file`. Empty: the item is a heading. Internal and file links store weak references ([link](schema/media-and-rich-text.md#link)).
- **`children`** (`menuItem[]`): the sub-items. Validator `menus.depth`: an error on the first list deeper than **Levels**.

## Settings

**Settings › Modules & plugins › Menus › Locations**, or `get_plugin_settings` and `update_plugin_settings { plugin: "menus", section: "locations" }`.

- **`locations`** (per site): `[{ name, title, description? }]`.
  - `name`: `^[a-z][a-z0-9-]{0,31}$`, unique in its list.
  - Default: `header` (Header) and `footer` (Footer).
  - A site's own list goes in `sites: [{ site, locations }]`. A site without one, or with an empty one, uses the project's list.
- **`maxDepth`** (Levels): 1 to 6, default 3. `1` is a flat list.

Saving a name that is not valid or that is listed twice answers `422 invalid_options` with the path of the entry.

## Which menu a location shows

For a location on a site, the candidates are the menus whose `locations` contain the name and whose `_sites` contain the site (or that have no `_sites`). Of these:

1. The menu with the fewest sites wins. A menu for one site wins over a menu for every site.
2. On the same number of sites, the newest `_updatedAt` wins.

The losers on the same footing are `others` in the answer: a conflict an editor should resolve.

The route and the tool read published menus. With `perspective=drafts` (`draft: true`) they read the drafts.

## Resolved items

```json
{
  "location": "header", "title": "Header", "site": "main", "lang": "de",
  "menu": { "id": "menu-main-header", "title": "Main menu", "updatedAt": "2026-12-16T08:00:00.000Z" },
  "items": [
    { "key": "about", "label": "Über uns", "href": "/de/about", "kind": "internal", "newTab": false, "external": false,
      "id": "about", "type": "page", "children": [] }
  ],
  "issues": [],
  "others": []
}
```

- **`label`**: the item's label in `lang` (with the project's language fallbacks), else the linked document's title: its `title`, `name`, `headline` or `heading`, else the field its type names documents by (`preview.select.title`).
- **`href`**: the link resolved like `separe::href(link, $lang, $site)`: a page's path in the language on the site, `mailto:` and `tel:` URLs, `#anchor`, a file's URL. `null` for a heading.
- **`external`**: an absolute `http(s)` URL of an external link.
- **`id`**, **`type`**: the linked document of an internal link.
- **`menu`**: `null` when no menu claims the location; `items` is then `[]`.

Items the website leaves out:

- **`target_missing`**: the linked page was deleted, or you may not read it (a restricted document).
- **`target_unpublished`**: the linked page exists only as a draft.
- **`no_url`**: the link has no URL on this site in this language.
- **`no_label`**: no label and no page to take a title from.

A left-out item's sub-items move up to its place, unless the item has a label of its own; then it stays as a heading (`href: null`).

`issues` and `others` are only in answers to callers with `content:read`. Each issue has `key`, `path` (the item's path in the menu document, such as `items[0].children[1]`), `problem`, `label`, `target` and `message`.

## HTTP routes

All under `/plugins/menus/:projectId`, with `?dataset=` (default: the project's default dataset).

- **`GET …/location/:name?site=&lang=&perspective=`**: the [resolved menu](#resolved-items) of a location.
  - Public for published menus of a public dataset; `perspective=drafts` and private datasets need `content:read`.
  - `site` defaults to the project's first site. `lang` defaults to the site's default language.
  - Cached like the delivery API: an ETag, the project's `Cache-Control`, and the cache tags `separe:<projectId>`, `separe:<projectId>:type:menu` and `separe:<projectId>:routes`.
- **`GET …/locations?site=`** (`content:read`): the overview of every site: `{ sites: [{ site, language, locations: [{ name, title, menu, issues, others, draft?, draftOthers? }] }], menus, unassigned, undeclared, maxDepth }`. `draft` is the menu that would show after publishing, when it differs.
- **`GET …/usage/:id`** (`content:read`): the menus (drafts included) that link to a document: `{ id, menus: [{ id, title, locations, sites }] }`. The Studio's **In a menu** badge.

## MCP tools

The tools are in the toolset `menus`:

```text
…/mcp?toolsets=core,menus
```

- **`menus_location`** (`content:read`, read-only, idempotent): `{ location, site?, lang?, draft? }`. A location's menu with `issues` and `others`.
- **`menus_overview`** (`content:read`, read-only, idempotent): `{ site? }`. The answer of `GET …/locations`.

Menus are documents: create, change and publish them with the core document tools.

## Next.js helper

`separe/next/menus` (MIT, `plugins/menus/next.js`):

- **`createMenus(client | { apiHost, projectId, dataset?, token? }, defaults?)`** returns `{ location, tags }`.
- **`location(name, { site?, lang?, draft?, token?, next?, cache?, fallback? })`** returns the [resolved menu](#resolved-items). `defaults` sets any of these for every call.
  - Reads revalidate every 300 seconds with `tags` unless `next` or `cache` is given.
  - `fallback` is returned when the read fails; without it, the helper throws an `Error` with `status`, `code` and the server's hint.
- **`flattenMenu(items)`**: every item, depth first, with `depth`.
- **`isActive(item, pathname)`**: the item or one of its sub-items is the page at `pathname`.

## Studio

- **Menu editor:** the **Items** field is a tree ([Arrange the items](../guides/menus.md#arrange-the-items)) with an item editor below it, and rows marked **Page not found** or **Not published**. The **Locations** field lists the declared locations of the menu's sites and says when another menu shows instead.
- **In a menu:** a badge in the editor header of documents with a URL that a menu links to.
- **Menus page:** **Content › Menus** in the sidebar: every site's locations, the menu each shows, a draft assignment, competing menus and the items that need attention.

## Errors

- **`menus_unknown_location`** (404): the location is not declared for the site. The hint lists the declared ones.
- **`menus_unknown_site`** (400): the site does not exist, or the project has no sites.
- **`menus_unknown_language`** (400): the language is not a language of the site.
- **`menus_bad_request`** (400): `…/usage/` without a document id.
- **`menus_no_dataset`** (400): the request names no dataset the caller can read.
- **`invalid_options`** (422): a location name that is not valid or that is listed twice.
