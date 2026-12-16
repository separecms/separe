Summary:
- Navigation menus: the built-in **Menus** plugin (off until a project turns it on) adds menu documents edited as a tree, named locations per site, notices for items whose page is gone and `separe/next/menus` for the website. The demo's header and footer come from it.
- Link fields can store weak references (`weak: true`), and plugins get the `SortableTree` component.

### Added
- **Menus plugin** (TES-727). A `menu` document with nested items built on the `link` field, locations the website declares (`header`, `footer`, per site), a tree editor with drag between levels and keyboard moves, an **In a menu** badge on pages, the **Menus** page in Content, the route `GET /plugins/menus/:pid/location/:name`, the MCP tools `menus_location` and `menus_overview`, the `menus` skill and the Next.js helper `separe/next/menus`. Guide: [Menus](../docs/guides/menus.md).
- **Weak links.** `weak: true` on a `link` field stores internal and file links as weak references: the target can be unpublished or deleted, and the link reports `reference_missing` as a warning.
- **`SortableTree` for Studio plugins.** The sortable tree of nested items from `@separecms/studio`: drag between levels, Alt+arrow moves, a depth limit, an announcement for screen readers. Also the icons `Menu`, `ListTree`, `IndentIncrease`, `IndentDecrease` and `PanelTop`.

### Changed
- **Demo.** The Demo site turns the Menus plugin on: the header and footer navigation of both sites are menus, and the `navigation` field of the site settings is gone. The Next.js example reads them with `separe/next/menus`.
