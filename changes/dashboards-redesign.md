Summary:
- Dashboards redesigned: the project, organization and instance dashboards use the screen's width, every widget is one card with an icon, a title, a short status and its link, and stat tiles show larger figures with their change.
- Edit dashboard shows the dashboard as it will look: each widget draws live with a slim edit bar (drag handle, width, settings, ⋯), sections have a labelled **Section title**, and a sticky bar holds **Undo**, **Redo**, **Add widget**, **Templates**, **Cancel** and **Save** with the unsaved-changes state.
- **Add widget** opens a searchable catalogue by category that says what each widget shows and who sees it; drag and drop moves widgets between sections and shows where they land.

### Added
- **Undo and Redo** in Edit dashboard (⌘Z, ⇧⌘Z) for every change since editing started; removing a widget shows a message with **Undo**. ⌘S saves, and leaving the page with unsaved changes asks first.
- **Move to section** in a widget's ⋯ menu, and dragging a widget into another section (a dashed outline shows where it lands; every widget shrinks to its title while you drag).
- **Who sees a widget** in the catalogue ("Seen by owners and admins"), from the new `roles` field of `GET /v1/dashboards/:scope/:id/catalog`: the built-in roles that would see the widget.
- **Catalogue search and filters** (Content, Marketing, Technical, From plugins), and **Add to** to pick the section when the catalogue is opened from the top bar.
- Tooltips on every control of the editor: the width, the settings, the tab's **Shown to**, Templates, Undo and Redo.

### Changed
- The project, organization and instance (Server admin › Health) dashboards use the screen's width up to a wide limit instead of a narrow column.
- Widget cards: one card level with an icon, the title, a short count or status, and an **Open …** link; empty widgets say so in one line; loading shows skeleton cards; section headings have a rule.
- Stat tiles: larger figures, a change pill with an arrow, and the sparkline below.
- The width of a widget is a control in its title row (a bar and a fraction, such as ½) instead of an entry of the ⋯ menu.
- A section's title is a labelled **Section title** field with a hint, instead of a bare text box.
