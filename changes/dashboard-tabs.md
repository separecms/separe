Summary:
- Several project dashboards as tabs, each for everyone or for chosen roles: arranged in the Studio, over HTTP and MCP, or in code with `tab()`.
- Organization administrators arrange the organization home like a project dashboard, and save dashboards as templates that every project of the organization offers.
- The dashboard editor shows each widget live while you arrange it; Start from a template is a wide dialog with comparable cards.

### Added

- Project dashboard tabs (TES-817): a definition is `{ sections }` or `{ tabs: [{ key, title, roles?, sections }] }` (up to 8 tabs). A tab without `roles` is for everyone; `roles` names built-in roles or the project's and organization's custom roles. Owners and admins see every tab; a member with no tab sees the dashboard nobody arranged. A stored dashboard reads as one tab and nothing is rewritten; one untitled tab for everyone is stored as plain sections.
- Studio: tabs above the dashboard (the open tab is in the address, `?tab=`), and in Edit dashboard **Add tab**, a dialog for the name and who sees it, and a tab menu to rename, move and remove. Templates replace or extend the open tab.
- `GET /v1/dashboards/project/:id?tab=` and `get_dashboard { tab }` answer one tab with the `tabs` the caller sees; `PATCH …/definition` takes `tab` for `sections`; `POST …/templates/:template/apply` and `apply_dashboard_template` take `tab` (a new key adds a tab). Deploy and template diffs report `tab_added`, `tab_removed`, `tab_changed` and `tab_moved`.
- `separe/dashboard`: `tab(title, sections, { key, roles })` and `defineDashboard({ tabs })`; `separe schema pull --format dashboard` writes tabs.
- The organization dashboard as a definition (TES-817): its administrators arrange it with **Edit dashboard** on the organization home, `PUT`/`PATCH`/`DELETE /v1/dashboards/organization/:id/definition` or `update_settings { scope: "organization", section: "dashboard" }`. Tabs name the organization roles `developer` and `member`; the **Text** widget is in its catalogue. It is never managed in code.
- Templates of the organization: an administrator saves a dashboard or one tab with **⋯ › Save as template** (`POST /v1/dashboards/:scope/:id/templates`, up to 20, activity `dashboard.template_saved`) and deletes it from the gallery (`DELETE …/templates/:template`, `dashboard.template_deleted`). The organization's projects list them with `saved: true` and the **Saved** badge, built for each project. `list_dashboard_templates` and `apply_dashboard_template` take `scope: "organization"`. New errors: `invalid_dashboard_template`, `dashboard_template_limit`.
- Live previews in the dashboard editor: each tile draws its widget with the settings being edited (inert, faded at the bottom).
- Demo: the dashboard has an Overview tab for everyone and a Site health tab for developers; the Demo organization's home has a welcome note and a Developers tab with a go-live checklist, and its saved template **Editorial desk**.

### Changed

- Start from a template is a wide dialog with a grid of cards, like the agent recipes. Each card's preview is capped with a fade and **Show all sections**, so the cards compare and **Replace** and **Add below** stay in view.
- Dashboard change figures and warnings use the Studio's status tones in light and dark.
