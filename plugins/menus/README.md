# Menus

**The website's navigation, edited by editors.** Menu documents with nested items, named locations the website renders (header, footer, …) with a menu per site, a tree editor with drag between levels and keyboard moves, notices when a page in a menu is deleted or unpublished, and a helper that returns a location's menu with resolved URLs.

- **Name:** `menus`
- **Ships:** built in, **off** in every project until a project admin turns it on (Settings › Modules & plugins)
- **Compatibility:** Separe ≥ 0.203, plugin API 2, Node ≥ 24
- **License:** AGPL-3.0-only, like the Separe server. The Next.js helper `separe/next/menus` (`next.js`, `next.d.ts`) is MIT.

Guide: [Menus](../../docs/guides/menus.md). Reference: [Menus reference](../../docs/reference/menus.md).

## What it does

- **Menus as documents:** the type `menu` (site scoped: `_sites`) with a title, the locations it shows in and nested `menuItem`s. An item has a localized label and a core `link` (a page, a URL, an email, a phone number, an anchor or a file); without a link it is a heading. Internal links are weak references.
- **Locations:** the plugin option `locations` (`header` and `footer` by default, a list per site under Per website) and `maxDepth` (Levels, default 3).
- **Studio:** a tree editor of the items (drag a row between levels; Alt+↑↓ reorder, Alt+→← indent and outdent, Enter edits), a locations picker that says which menu wins a location, an **In a menu** badge on pages, and the **Menus** page in Content.
- **Website:** `GET /plugins/menus/:pid/location/:name?site=&lang=` (public for published menus of a public dataset, cached with the menu's tags) and `createMenus(client).location(name, { lang })` from `separe/next/menus`.
- **Agents:** `menus_location`, `menus_overview` and the skill `menus`. Menus are edited with the core document tools.

## Files

- `index.js`: the definition (reads `manifest.json`).
- `server/schema.js`, `server/validators.js`: the types and their validators.
- `server/service.js`, `server/routes.js`, `server/tools.js`: resolving a location, the overview, usage; the routes and MCP tools.
- `studio/index.js`: the Studio module; `studio/lib/menus.js`: the pure tree and location helpers the server and the Studio share.
- `next.js`, `next.d.ts`: the website helper (MIT).
- `skills/menus/SKILL.md`: the agent skill.
- `CORE-NEEDS.md`: what core gained for this plugin.
