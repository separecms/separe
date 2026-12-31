# Changelog: Menus

All notable changes to the `menus` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

## [Unreleased]

## [1.3.1] - 2026-12-31

### Fixed
- **Items take the title of every kind of page.** An item without a label, linked to a page whose type names its documents by `headline` or a field of its own, was left out of the website with `no_label`. It now has that title, in the menu editor too.
- **A page you may not open is not called deleted.** The menu editor says **Page not found**, and `target_missing` says that the page was deleted or is not shared with you.
- **`isActive` skips links to a place on the page.** An item linked to `#contact` was marked as the current page on the homepage.
- `menus_location` says that `site` defaults to the first site; its description called it required.

## [1.3.0] - 2026-12-24

### Changed
- **A request without `site` gets the first site** in a project with several sites, so a website keeps its menus when the project gets a second one. The error `menus_site_required` is gone.
- **The Menus page** shows the places of each website side by side, with the items of each menu as a tree with their addresses. An empty place has **Create a menu** and **Use an existing one**.

## [1.2.0] - 2026-12-21

### Changed
- **The Menus page uses the width of the window**, like every tool page in the Studio: its title starts at the same left edge as the built-in tools instead of in a centred column.

## [1.1.0] - 2026-12-18

### Changed
- **The menu editor's tree is the Studio's shared tree.** The taxonomy manager and the page tree now use the same `SortableTree`, so dragging, Alt+↑↓, Alt+←→ and Enter work alike in all three. The menu editor itself is unchanged; `CORE-NEEDS.md` says the follow-up is done.

## [1.0.0] - 2026-12-17

### Added
- **The Menus plugin.** Built in and off until a project turns it on. A `menu` document (site scoped) holds nested items: a localized label and a core `link` (a page, a URL, an email, a phone number, an anchor or a file), with a depth limit (Levels, 1 to 6, default 3).
- **Locations.** The website declares named locations (`header` and `footer` by default; a site can have its own list), and a menu picks the locations it shows in. A menu for fewer sites wins over one for every site; on the same footing the newest wins, and the menu editor and the Menus page say so.
- **Tree editor.** The items of a menu are a tree: drag a row up, down and between levels, or move it with the keyboard (Alt+↑↓ reorder, Alt+→← indent and outdent, Enter edits). An item opens in the core object input, with localization and validation.
- **Broken items.** Menu items link with weak references, so a page in a menu can still be unpublished or deleted. The menu then shows the item as **Page deleted** or **Not published**, the website leaves it out (its sub-items move up), and readers of the API and agents get the item in `issues`. A page that a menu links to shows an **In a menu** badge.
- **Website helper and agents.** `GET /plugins/menus/:pid/location/:name` returns a location's menu with URLs resolved for a language and site (`createMenus(client).location('header', { lang })` from `separe/next/menus`). The MCP tools `menus_location` and `menus_overview`, the **Menus** page in Content and the `menus` skill.
