Summary:
- The Calm look: a quieter Studio you switch on in the account menu's Appearance (Classic stays the default), with the tools of your role in the sidebar, everything else in a searchable More, and up to 7 pins.
- Pins: keep documents, views, Structure places and tools in your sidebar, stored on the server per person and project; agents pin over MCP and HTTP (`kind: "pin"` of the saved views).
- Settings and Server admin get a search field in the Calm look; Settings are grouped by task.

### Added

- **Appearance** in the account menu: the theme (Light, Dark, System), the look (**Classic** or **Calm**) and **High contrast** (a setting of Calm). Per person, kept in this browser like the theme; the page is painted in the chosen look from the first frame. ⌘K: **Switch to the Calm look** / **Switch to the Classic look**, **Turn on high contrast**, **Collapse the sidebar** / **Expand the sidebar**.
- **Calm tokens:** every neutral and tint of the Calm look comes from three inputs per theme (base, ink, accent) and one contrast value, mixed in OKLab so the greys stay neutral (`brand/build.mjs`, `tokens.json` `calm`), with the measured contrast of each pair in light, dark and both high-contrast modes. Surfaces, lines and the selection tint stand out from the page at least as much as in Classic. All rules sit under `html[data-calm]`; Classic does not change.
- **Calm sidebar:** Dashboard, the tools of your role (editors: Content, Media, Tasks; developers with `schema:write`: also Schema and Query; admins: Content, Media, Releases, Tasks, Activity), your pins, **More** and Settings. More lists the other tools by section with a search, quiet counts (*Submissions 16 new*) and a pin button each; every tool stays in More and ⌘K. A handle on the sidebar's edge collapses it.
- **Pins** (up to 7 per person and project): from More, a Structure item's ⋯ (**Pin to the sidebar**), a view's ⋯ (**Pin this view**), the editor's document menu (**Pin to the sidebar**) and ⌘K (the same entries for the open document, view or Structure place, through the action registry). A pinned row has **Move up**, **Move down** and **Unpin**. A pin whose target is gone moves to More's **Unavailable pins** with **Remove**.
- Pins over HTTP and MCP: the saved view kind `pin` (`/v1/views/pin?scope=project:<id>`; `list_views`, `upsert_view`, `delete_view` with `kind: "pin"`), owner-only, with targets `doc:<type>/<id>`, `view:<type>/<view id>`, `place:<path>` and `tool:<id>`. Migration 052 adds a unique index for pins on both engines.
- **Find a setting** (Calm): a search over the settings sections, their descriptions and tabs (*webhook* finds **API › Webhooks**); the sections are grouped by task: Project, Content and AI, People and access, Data and safety, Delivery and extensions.
- **Find a page** in Server admin (Calm): a search over every page and sub-page (*vacuum* finds **Database › Maintenance**).
- Error codes: `pin_limit`, `pin_target_invalid`.

### Changed

- Calm top bar: search, the assistant, the bell and the account menu. Below 1440 px search is an icon with its shortcut in the tooltip; the theme, Help and Server admin are in the account menu (Help also with `?` and ⌘K). The account menu's Server admin entry says when an update is available.
- Calm pages: one header recipe (no icon before the title, a one-line description with the whole text in its tooltip), surfaces instead of borders on cards, no icons in page tabs, card titles and the settings navigation, quiet numbers instead of pills for counts other than Tasks and the bell.
- Calm dashboard: a dashboard managed in code shows a quiet **Managed in code** chip in its header; it opens the note and **Edit in the Studio**.
