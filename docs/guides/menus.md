---
updated: 2026-12-31
---

# Menus

Let editors build the website's navigation: a header menu with dropdowns, footer links, a menu per site. The website asks for the menu of a location (`header`, `footer`) and gets every URL resolved for its language and site.

The built-in **Menus** plugin (`menus`) adds a **Menu** document type. A menu has nested items, and each item links with the core [link field](../reference/schema/media-and-rich-text.md#link): a page, a URL, an email address, a phone number, an anchor or a file.

Every key, route, tool and error is in the [Menus reference](../reference/menus.md).

**On this page**

- [Turn it on](#turn-it-on)
- [Locations](#locations)
- [Build a menu](#build-a-menu)
- [Several sites](#several-sites)
- [When a page is deleted or unpublished](#when-a-page-is-deleted-or-unpublished)
- [On the website](#on-the-website)
- [Agents](#agents)
- [Limits](#limits)

## Turn it on

The plugin is built in and **off in every project** until a project admin turns it on.

1. Open **Settings › Modules & plugins** and switch **Menus** on. Or over the API, with an admin token:

   ```bash
   curl -X PATCH "$SEPARE_URL/v1/projects/$PROJECT/plugins" \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{ "plugins": { "menus": true } }'
   ```

2. Add **Menus** to Content. A project with its own Structure lists it like any type:

   ```ts
   { kind: 'type', type: 'menu', title: 'Menus', icon: 'menu' }
   ```

   Without a Structure of your own, Content lists **Menus** with the other types.

3. Open **Menus** in the project sidebar (**Content** section) to see the locations and the menu each one shows.

The demo project (`npm run demo`) has it on. Its header and footer come from three menus ([What the demo shows](../getting-started/demo/what-the-demo-shows.md#website-wiring)).

A project that leaves the plugin off works as before: no menu type, no routes, no tools. Turning it off later keeps the menu documents in the dataset; they come back when the plugin is on again.

## Locations

A location is a place where the website renders a menu, such as the header or the footer. The website asks for a location by its name; editors pick the locations a menu shows in.

Open **Settings › Modules & plugins › Menus › Locations**:

- **Menu locations**: the list. Each has a **Name** (what the website asks for: lowercase letters, digits and dashes, such as `header` or `footer-legal`), a **Title** for editors and an optional **Description**. New projects start with `header` and `footer`.
- **Levels**: how deep a menu may nest. `1` is a flat list, `2` adds a dropdown under each item, `3` a level below that. The default is 3, the maximum 6.

Declare only the locations your website renders. A menu that names an undeclared location gets a warning, because it shows nowhere.

## Build a menu

1. In Content, open **Menus** and create a menu. Give it a **Title** for editors, such as *Main menu*.
2. Under **Locations**, tick where it shows, such as **Header**.
3. Under **Items**, choose **Add an item**. The item opens below the tree:
   - **Label**: the text of the item, per language. Leave it empty on an item that links to a page: the website shows the page's title.
   - **Link**: a page of this site, a URL, an email address, a phone number, an anchor or a file. **Open in a new tab** is on the link. Leave the link empty for a heading that only opens its sub-items.
4. Publish the menu. The website shows published menus only.

### Arrange the items

The items are a tree:

- **Drag** a row by its grip. Drag it to the right to put it below the item above it, to the left to move it up a level.
- **With the keyboard**, focus a row in the tree:
  - <kbd>↑</kbd> <kbd>↓</kbd> move the focus, <kbd>→</kbd> <kbd>←</kbd> open and close an item's sub-items.
  - <kbd>Alt</kbd>+<kbd>↑</kbd> <kbd>↓</kbd> move the item among its siblings.
  - <kbd>Alt</kbd>+<kbd>→</kbd> puts it below the item above it, <kbd>Alt</kbd>+<kbd>←</kbd> moves it up a level.
  - <kbd>Enter</kbd> opens the item, <kbd>Delete</kbd> removes it with its sub-items.
- The **⋯** menu of a row has the same moves, **Add a sub-item** and **Remove**.

An item moves with its sub-items. The tree never lets a menu grow deeper than **Levels**; a menu that is deeper anyway (after Levels was lowered) gets an error on the items that are too deep.

## See every menu at once

**Menus** in the project sidebar shows the places of each website, side by side:

- where the place is on a page, and which menu shows there
- the menu's items as a tree, with their addresses, as visitors get them in the site's default language
- a note when the menu is not published, has unpublished changes, or has items that need attention

From there:

- **Edit menu** opens the menu. A click on an item opens its page.
- An empty place has **Create a menu** and **Use an existing one**. Both prepare a draft: publish the menu to show it.
- **Edit locations** opens the settings, where the places are declared.
- **Menus that show nowhere** lists the menus without a location.

## Several sites

Menus are site scoped: a menu shows on the sites in its **Sites** field (all sites when it is empty). In a [multisite project](multisite.md):

- **A site's own locations.** Under **Settings › Modules & plugins › Menus › Per website**, give a site its own list of locations. A site without its own list uses the project's.
- **A site's own menu.** When several menus claim one location on a site, the menu for fewer sites wins: a menu for *blog* only wins over a menu for every site. On the same footing, the most recently changed menu wins.

The **Locations** field of a menu says when another menu shows instead, and the **Menus** page names the menus that are also set for a place.

## When a page is deleted or unpublished

Menu items link to pages with weak references, so a page in a menu can be unpublished or deleted like any other page. What happens:

- **Before:** a page that a menu links to has an **In a menu** badge in its editor header. Its tooltip names the menus.
- **On the website:** the item is left out. Its sub-items move up to its place, unless the item has a label of its own; then it stays as a heading without a link.
- **In the menu:** the row shows **Page not found** (deleted, or not shared with you) or **Not published**, and validation warns on the item's link (`reference_missing`). Publishing the page again brings the item back.
- **In the overview:** the **Menus** page lists the items that need attention in each place. Agents get them as `issues` from `menus_location`.

An item also drops out when its page has no URL on the site or in the language that is asked for.

## On the website

`separe/next/menus` returns a location's menu for a site and language:

```ts
// lib/menus.ts
import { createMenus } from 'separe/next/menus'
import { client } from './separe'

const menus = createMenus(client, { fallback: { items: [] } })

export async function headerItems(site: string, lang: string) {
  return (await menus.location('header', { site, lang })).items
}
```

Each item has `label`, `href` (`null` for a heading), `newTab`, `external`, the linked document's `id` and `type`, and `children`. Render them with your own components:

```tsx
{items.map((i) => i.href
  ? <a key={i.key} href={i.href} {...(i.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{i.label}</a>
  : <span key={i.key}>{i.label}</span>)}
```

- **Caching.** Reads carry the cache tags `separe:<projectId>`, `separe:<projectId>:type:menu` and `separe:<projectId>:routes`, and revalidate every 300 seconds. The revalidation webhook updates them when a menu, or the URL of a page in it, changes.
- **Draft mode.** Pass `draft: true` and a token with `content:read` to show the drafts in a preview.
- **Errors.** `fallback` is returned when the read fails, so a page renders without its menu instead of failing. Without it, the helper throws with the server's error code and hint.
- **Other frameworks.** Call the route directly: `GET /plugins/menus/<project>/location/header?site=main&lang=en` (public for published menus of a public dataset).

`isActive(item, pathname)` tells whether an item or one of its sub-items is the current page, for `aria-current`. The Next.js example (`examples/next-site`) renders its header with dropdowns and its footer from the demo's menus.

## Agents

- `menus_overview` lists every site's locations, the menu each one shows and the items that need attention.
- `menus_location { location, site, lang }` returns a location's menu as the website gets it, with `issues` and the competing menus.
- Menus are documents: agents create and change them with the core document tools (`get_document`, `edit_document`, `publish`). The [`menus` skill](../../plugins/menus/skills/menus/SKILL.md) has the shape of a menu.

## Limits

- A menu has at most 6 levels (the **Levels** setting).
- A location name is at most 32 characters.
- Labels are at most 80 characters.
