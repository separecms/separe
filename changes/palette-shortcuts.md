Summary:
- The command palette knows the screen: on an open document or selected rows, `⌘K` lists their actions first (Publish, Schedule, Add to release, Copy link, AI actions, Delegate to an agent, the bulk actions), and `→` previews a document.
- One set of keyboard shortcuts across the Studio: `?` shows them all, `⌘J` opens the assistant, `G` then a letter goes to a screen, and `J`, `K`, `X`, `F` and `/` work in lists.

### Added

- **Actions in the palette:** with a document open, the palette lists what you can do with it under its title: Publish or Schedule, Schedule…, Add to release…, Copy link, Copy document ID, each saved AI action of the type, Delegate to each custom agent that is on, and the document menu's other actions. With documents selected in a list or a database it lists the selection bar's actions under "N selected". Only actions you can run now are offered, with the same checks as the menu.
- **Delegate to an agent** from the palette opens the agent's Run dialog with a task that names the open document.
- **Document preview in the palette:** from 1024 px wide, `→` on a document shows its status, last edit, image, description, slug, validation and references beside the list; `←` closes it.
- **The keyboard shortcuts sheet:** `?` (or Help › Keyboard shortcuts in the palette) lists every shortcut by area, with a search field.
- **New shortcuts:** `⌘J` opens or closes the AI assistant; `G` then `D`, `C`, `M`, `R`, `T` or `S` goes to the Dashboard, Content, Media, Releases, Tasks or Settings; `J` and `K` move through the document list, `X` selects the focused document and `F` opens the filter.
- Menus, tooltips and palette rows show the keys of an action next to it.

### Changed

- The editor's document menu, the selection bar and the palette are built from one list of actions, and every shortcut comes from one registry. Single-key shortcuts never fire while you type, inside the editor's form, or while a dialog or menu is open.
- The Studio guide's Keyboard shortcuts section is grouped by area and lists every shortcut; a test keeps it in step with the Studio.
