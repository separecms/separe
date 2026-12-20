Summary:
- Breaking: the Modules page lists 16 modules. The publishing calendar, type locks and preview links are always available. The magic link, answering other servers' reachability checks and client details are switched on their own pages. A module switch that names one of the six answers `400 not_a_module` with where it is set.
- One **Share** dialog in the editor and on a release, with the **People** and **Preview link** tabs. A new project setting, **Who can share** (nobody, editors or project admins only), decides who makes preview links.

### Changed

- **Fewer modules** (TES-888). `calendar`, `type_locks`, `preview_links`, `magic_link`, `reach_probe` and `client_details` leave the module list, at the instance, organization and project levels. The Studio's Modules & plugins page, `GET …/modules`, `get_instance_status { part: "modules" }`, `get_project_context` and `docs/releases/modules.json` list 16 modules. `AI`, `Forms and submissions` and `Discussions` are on by default.
  - **Publishing calendar** and **type locks** are core. The Calendar screen, its routes and the tools `list_calendar` and `reschedule_calendar_entry` are there for everyone with `content:read`. Locking a type stays a choice per type (`options.locked`, `set_type_locked`); nothing unlocks every type at once, and the deploy warning `type_locks_off` is gone.
  - **Preview links** are core. The project setting **Who can share** (`share` in `previewLinks`: `editors` by default, `admins`, `nobody`) decides who makes links. A caller it leaves out gets `403 preview_sharing_not_allowed` from the route and from `create_preview_link`. With `nobody`, the links already made do not open. `GET …/preview-links/settings` answers `canShare`. An agent may set `nobody`; `editors` and `admins` wait for a person's approval.
  - **Magic link**: switched only in **Server admin › Sign-in methods** (`PATCH /v1/instance/sign-in-methods`, `separe-server instance on|off magic_link`). While it is off, the link routes answer `403 magic_link_disabled` instead of `404 module_disabled`.
  - **Reachability probe for other servers**: **Be a probe for other servers** in **Server admin › Site address**, over HTTP `PUT /v1/instance/site-address/serve-probe { "enabled": true | false }`. `GET /v1/instance/site-address` answers `serveProbe`. Off, `POST /v1/reach-probe` answers `404 probe_not_served`. An agent's change waits for a person's approval; each change is recorded as `instance.serve_probe_changed`.
  - **Client details**: the areas `forms` and `security` are the switches. Both are off until an instance admin turns them on in **Server admin › Client details**. An organization or a project turns an area off for itself and cannot turn on one the server keeps off (`400 invalid_client_details`, `details.max: false`). The settings answer `cap.forms` and `cap.security` and no `module`. An agent turning an area on waits for a person's approval.
- **One Share dialog** (TES-888). The editor's **Share** button and **⋯ › Share…** open one dialog with **People** (who can open and change the document) and **Preview link** (a link for someone without an account). It opens on People for a restricted or locked document, otherwise on Preview link. A release's **⋯ › Share…** opens the preview link part. **Share preview…** is gone from the menus. Settings › Preview links has **Who can share**.
- **Demo**: the seed turns on the magic link, both areas of client details and **Be a probe for other servers** next to the modules.

### Upgrade notes

Migration `101_modules_trim` carries every stored switch over, so a server keeps its behaviour:

- `calendar` and `type_locks`: their stored switches are removed. The calendar is there for every project, and a type locked before is locked again where `type_locks` was off.
- `preview_links` off for a project, its organization or the server: the project gets **Who can share** `nobody`. Elsewhere it keeps the default, `editors`.
- `magic_link` on: the sign-in method `magic_link` is on.
- `reach_probe` on: **Be a probe for other servers** is on.
- `client_details` on for the server: both areas on, except an area the server had turned off. Off for an organization or a project: both areas off there.

What to change in scripts, configuration and agents. The six names answer `400 not_a_module` at every level, and nothing is changed:

- `calendar`, `type_locks`: remove them from `PATCH /v1/instance/modules`, `…/organizations/:oid/modules`, `…/projects/:pid/modules`, `update_settings { section: "modules" }`, `separe-server instance on|off` and settings files.
- `preview_links`: `PATCH /v1/projects/<project>/preview-links/settings { "share": "nobody" | "editors" | "admins" }`, or `update_settings { section: "previewLinks", value: { share } }`.
- `magic_link`: `PATCH /v1/instance/sign-in-methods { "methods": { "magic_link": true | false } }`, or `separe-server instance on|off magic_link`.
- `reach_probe`: `PUT /v1/instance/site-address/serve-probe { "enabled": true | false }`.
- `client_details`: `PATCH /v1/instance/client-details { "forms": true, "security": true }` (and `…/organizations/:oid/client-details`, `…/projects/:pid/client-details` with `false` to turn an area off there), or `update_settings { section: "clientDetails" }` at the scope.
- A project settings file or archive made earlier still imports: its `modules.preview_links: false` becomes `previewLinks.share: "nobody"`, `modules.client_details: false` turns both areas off, and the other former names are dropped.
- Error codes: `instance_only_module` and the warning `type_locks_off` are gone. `magic_link_disabled` (403) replaces `module_disabled` on the sign-in link routes, and `probe_not_served` (404) on `POST /v1/reach-probe`. `not_a_module` (400) and `preview_sharing_not_allowed` (403) are new.
- `modules.json` keeps `instanceOnly` and `manage` in format 1, always `false` and `null`.
