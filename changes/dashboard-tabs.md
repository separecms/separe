Summary:
- Several project dashboards as tabs, each for everyone or for chosen roles: arranged in the Studio, over HTTP and MCP, or in code with `tab()`.

### Added

- Project dashboard tabs (TES-817): a definition is `{ sections }` or `{ tabs: [{ key, title, roles?, sections }] }` (up to 8 tabs). A tab without `roles` is for everyone; `roles` names built-in roles or the project's and organization's custom roles. Owners and admins see every tab; a member with no tab sees the dashboard nobody arranged. A stored dashboard reads as one tab and nothing is rewritten; one untitled tab for everyone is stored as plain sections.
- Studio: tabs above the dashboard (the open tab is in the address, `?tab=`), and in Edit dashboard **Add tab**, a dialog for the name and who sees it, and a tab menu to rename, move and remove. Templates replace or extend the open tab.
- `GET /v1/dashboards/project/:id?tab=` and `get_dashboard { tab }` answer one tab with the `tabs` the caller sees; `PATCH …/definition` takes `tab` for `sections`; `POST …/templates/:template/apply` and `apply_dashboard_template` take `tab` (a new key adds a tab). Deploy and template diffs report `tab_added`, `tab_removed`, `tab_changed` and `tab_moved`.
- `separe/dashboard`: `tab(title, sections, { key, roles })` and `defineDashboard({ tabs })`; `separe schema pull --format dashboard` writes tabs.
- Demo: the dashboard has an Overview tab for everyone and a Site health tab for developers.
