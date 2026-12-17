Summary:
- The taxonomy manager and the page tree share the menus' tree: the same drag, Alt+↑↓, Alt+←→ and Enter, and every move shows at once.
- The topbar's project switcher shows each project's mark; `demo --refresh` sets the demo brand where it is missing.
- Modules and first-party plugins link to their page on separe.dev; the Next.js example's header menus open on click and close on Escape.

### Changed
- **One tree for taxonomies, page trees and menus** (TES-727). The taxonomy manager and the page tree (list and Notion-style) use the shared `SortableTree`: drag between levels, Alt+↑↓ to move, Alt+←→ to indent and outdent, Enter to open, one tab stop and spoken moves. Every move shows at once and rolls back if the server refuses it. Lazy levels, "Load more", the inline add rows, search, F2, M (Move to…) and Delete keep working. `SortableTree` gains `variant` (`card`, `list`, `compact`), `selectedId` and `onRowClick`, controlled `collapsed` with `hasChildren`, `renderAfter` and a `ref` with `focus()` ([Studio API](docs/reference/plugin-api/studio.md)).
- **Project marks in the topbar** (TES-830). The project switcher's button shows the open project's mark (or its organization's), and its list shows each project's mark.
- **`separe-server demo --organization … --refresh` sets the demo brand** (TES-830). It uploads the demo's logo, dark logo, mark and display name where the organization or the project has none, and keeps what was set by hand. The dry run lists what it would set.
- **Links to separe.dev** (TES-753). Each module in Settings › Modules & plugins, Organization settings › Modules & plugins and Server admin › Modules & plugins links to its page on separe.dev (`/modules/type-locks/` for `type_locks`), and each first-party plugin, also on its plugin page, to `/plugins/<name>/` (**On separe.dev**, a new tab).
- **Next.js example: header menus by click and keyboard** (TES-727). An item with sub-items has a toggle button (`aria-expanded`); the list opens on click or hover and closes on Escape (focus returns to the button), on a click outside and on navigation.

### Added
- End-to-end specs for the Brand card (an organization's brand, a project falling back to it, the project's own images, remove) and for the Menus plugin's editor (nesting by keyboard and by drag, a location, items that link to a deleted or unpublished page).
