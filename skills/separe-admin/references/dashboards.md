# Dashboards: widgets, widget data, the definitions and templates

The project dashboard, each organization dashboard and the instance dashboard (Server admin › Health, the superadmin's) are built from widgets. Every dashboard is role-aware: a person sees only the widgets their permissions, modules and plugins allow. A project admin can arrange the project dashboard: sections, widgets with a width of a 12-column grid, their settings and headings. The organization's administrators arrange the organization dashboard the same way and save dashboards as templates for its projects. The instance dashboard is fixed. Toolset `analytics`, policy group `dashboards` (reads, `list_dashboard_templates`) and `settings` (the definition, `apply_dashboard_template`). Guide: [Dashboards](../../../docs/guides/dashboards.md); tools: [MCP › Dashboards](../../../docs/reference/mcp-tools/instance.md#dashboards).

## Read

1. `get_dashboard { scope?, organizationId?, tab? }`: the widgets this credential sees, in order. A project dashboard can have several tabs: `tabs` lists those this credential sees, the answer is the first, and `tab` reads another. Each has `key`, `section`, `width` (3–12), `itemTitle` (its own heading or null), `settings` (the values the card uses) and `settingsSchema` (what `get_widget_data` takes). `sections` groups them; `dashboard.custom` says whether it has a stored definition, and `dashboard.owner` whether code (`separe.config.ts`) or the Studio (`live`) arranges it.
2. `get_widget_data { widget, settings?, dataset? }`: what a card shows, as data (recently edited documents, API traffic, activity, usage, a plugin's widget). Use it to answer "what is on my dashboard" or "what changed this week" without screenshots. Pass the placed widget's `settings` from `get_dashboard` to read that card, or other settings (`{ "period": "30d" }`) for another report.

`scope` is `project` (the default while you have a project), `organization` (with `organizationId`, else the credential's organization) or `instance` (a personal agent token of the superadmin).

## Which widget answers what

Pick by the question:

- **Project, editorial:** `tasks` (tasks the person may decide), `recently-edited` (newest edits; `types`, `limit`, `by: "me"` for the documents the person edited last), `getting-started`, `publish-blockers`, `submissions` (new form submissions): the built-in dashboard in this order. `quick-links` (returns its links) is placed by a project admin; it is not on the built-in dashboard.
- **Project, purpose widgets** (the templates place them; not on the built-in dashboard): `content-stats` (per type: documents, published, drafts, created in `period` with the change and 12 points), `upcoming` (scheduled publishes, releases and planned dates of the next 7 days), `comments-for-you` (the person's unread mentions and replies; comments module), `site-status` (the websites, the last publish, the last deploy hook delivery for admins), `agent-activity` (background runs of `period`: done, failed, waiting, the last 3; the AI spend for admins).
- **Project, generic** (placed by a project admin, any number of times):
  - `view { view }`: a shared saved view's rows in its layout.
  - `query { view, display, limit, by }`: a saved view as a number (`total`), a list, a table, or a chart counted per value of a field.
  - `text { text }`: a Markdown note.
  - `intro { eyebrow?, title, body?, image?, layout?, tone?, ctas? }` (once per tab, always 12 columns; put it first): a banner that says what the project is and where to start. `body` is Markdown, `image` a library image id (`image-…`, from `list_assets`; hidden for a viewer who cannot read it), `layout` `image-right` (default), `image-left` or `none`, `tone` `default` or `brand`, `ctas` at most two `{ label, url }` (the first is primary). A `url` is a project screen (`content/post`), a Studio path (`/organizations`) or `https://…`; anything else is `invalid_widget_settings`. Templates leave it out.

  `view` is the id of a shared saved view of the dataset. Nobody types a query, and personal views are refused.
- **Project, technical:** `api` (requests, error rate, p95; `period` 24h, 7d, 30d, 90d), `activity` (`period`), `health` (what needs fixing: failing emails, webhooks or backups; project admins), `backups` (the last snapshot, the next run, failing schedules; project admins), `webhook-deliveries` (project admins).
- **Project, marketing:** `seo.score`, `seo-insights.search`, `seo.ai-visibility` (each only where its plugin is on).
- **Organization:** `projects`, `attention`, `usage`, `activity`; `text { text }` (a note an administrator places); `intro` (as above, without `image` and `layout`).
- **Instance (the superadmin):** `server-setup`, `instance-health` (the doctor's quick checks, no content scan; `get_instance_status { part: "health" }` runs them all), `backups`, `storage` (free space of the data and backup disks, the database, the media the organizations hold), `updates` (the last daily check, never the network; `checked: false` until the first; nothing is installed).

The data never holds more than the person could read directly; for details, follow up with the tool of that area (for example `get_instance_status`, `list_tasks`, or the analytics, seo, geo and seo-insights tools).

## Arrange the project dashboard (project admins)

Everyone in the project sees the dashboard, so change it only when the user asks.

First check `dashboard.owner` in `get_dashboard`. While it is `code`, the site's repository defines the dashboard (`defineDashboard` in `separe.config.ts`, deployed with `separe schema deploy`), and every write below answers `409 dashboard_managed_in_code`:

- Prefer changing the code: `call_api GET /v1/dashboards/project/<id>/definition/code` (needs `schema:write`) returns the definition as a `separe.dashboard.ts` module for the developer or their coding agent.
- Hand it to live editing only when the user asks: `update_settings { section: "dashboard", value: { owner: "live" }, dryRun: true }`, then without `dryRun` (project admins; `PUT …/owner`). The definition stays. Tell the user that the next deploy from code stops with `dashboard_managed_live` until it runs with `--takeover`.

Start from a template when the user wants a dashboard "for" something (a website, a workspace, leads) or asks for a better one:

1. `list_dashboard_templates`: the project's `useCases` (computed from its facts, never stored) and each template built for it, with `recommended`, its sections and what it `skipped` and why. Tell the user which one is suggested and what it leaves out.
2. `apply_dashboard_template { template, mode: "replace" | "append", tab?, dryRun: true }` (`tab`: the tab it changes on a dashboard with tabs, the first by default; a new key adds a tab): show the user the `changes` ("adds 6 widgets, removes 3"), then run it without `dryRun` once they agree. `append` adds the template's sections below, without widgets already placed.
3. On a dashboard managed in code it answers `409 dashboard_managed_in_code`: `call_api GET /v1/dashboards/project/<id>/templates/<template>/code` returns the template as `defineDashboard` code for the repository.

To arrange it by hand:

1. Read the definition: `get_settings { section: "dashboard" }` (or `call_api GET /v1/dashboards/project/<id>/definition`). Without a stored one it is the default, to start from.
2. See what can be placed: `call_api GET /v1/dashboards/project/<id>/catalog`. Each widget has its `width`, whether it is `repeatable`, its `settingsSchema`, and `roles`: the built-in roles that would see it (a widget whose data a role cannot read is hidden from that role).
3. Send the whole definition with a dry run first: `update_settings { section: "dashboard", value: { sections: [...] }, dryRun: true }`, then without `dryRun`. That is `PUT …/definition`.
4. Change one widget without resending the rest: `call_api PATCH /v1/dashboards/project/<id>/definition { "widgets": { "<key>": { "width": 6, "title": "Posts" } }, "dryRun": true }`. `null` for a title or settings removes it; `null` for the widget removes the widget. Keys come from step 1.
5. Tabs for roles: send `value: { tabs: [{ title: "Overview", sections: [...] }, { title: "Site health", roles: ["developer"], sections: [...] }] }`. Every tab needs a `title`; `roles` takes built-in role names or custom role ids (empty: everyone). Owners and admins see every tab. A `PATCH` with `sections` on a dashboard with tabs needs `tab`.
6. Reset to the default: `update_settings { section: "dashboard", value: { sections: null } }` (`DELETE …/definition`).

A definition looks like this:

```json
{ "sections": [
  { "title": "Blog", "widgets": [
    { "widget": "query", "width": 3, "title": "Posts", "settings": { "view": "all-posts" } },
    { "widget": "text", "width": 9, "settings": { "text": "**This week:** the spring issue." } },
    { "widget": "quick-links", "width": 6, "settings": { "links": [{ "label": "Posts", "url": "content/post" }] } }
  ] }
] }
```

The limits:

- 1 to 12 sections, at most 24 widgets in a section and 48 in all.
- `width` is 3 to 12. A `view` widget of a board, calendar or timeline is widened to at least 8.
- Titles are at most 80 characters.
- A widget that is not `repeatable` is placed once.
- Keys you leave out are assigned (`s1`, `w1`).
- A Quick links `url` is a project screen such as `content/post`, a Studio path such as `/organizations` or an `https://` address; at most 12 links.

## The organization dashboard and its templates (administrators of the organization)

The organization dashboard follows the same rules as the project dashboard, with the organization's widgets:

- Read and arrange it: `get_settings { scope: "organization", section: "dashboard" }`, then `update_settings { scope: "organization", section: "dashboard", value: { sections: [...] } | { tabs: [...] }, dryRun: true }`. Tab `roles` are `developer` and `member` (administrators see every tab). `{ sections: null }` resets it. It is never managed in code.
- Its templates: `list_dashboard_templates { scope: "organization" }` (`default` and the ones saved from it), `apply_dashboard_template { scope: "organization", template, dryRun: true }`.

Saved templates belong to the organization. Every project of it lists them in `list_dashboard_templates` with `saved: true`, built for that project like the built-in ones; `saveable: true` says the credential may save and delete them. Save one only when the user asks:

1. Arrange and save the dashboard first: the stored definition is what is saved.
2. `call_api POST /v1/dashboards/project/<id>/templates { "title": "Client site", "description": "…", "tab"?: "<key>", "dryRun": true }`, then without `dryRun` (`/v1/dashboards/organization/<id>/templates` saves the organization dashboard's). The same title replaces the template (`replaced: true`).
3. Delete: `call_api DELETE /v1/dashboards/project/<id>/templates/<template>?dryRun=1`, then without it.

At most 20 templates per organization (`400 dashboard_template_limit`); a title of 1 to 80 characters (`400 invalid_dashboard_template`). A project admin who does not administer the organization applies saved templates but gets `403` on saving or deleting.

## Errors

- `400 invalid_dashboard`: the definition's shape, a width or a title (`details.path`).
- `400 unknown_dashboard_widget`: no such widget in this project (`details.path`, `details.widget`); read the catalogue.
- `400 invalid_widget_settings`: settings outside the widget's `settingsSchema`, or a saved view that is missing, personal or not readable (`details.path`, `details.issues`).
- `403 dashboard_widget_hidden`: the widget needs a permission, a module or a plugin the caller does not have here. Explain which; do not look for a workaround.
- `403` on the definition: arranging the project dashboard needs `admin` on the project, the organization dashboard an administrator of the organization.
- `409 dashboard_managed_in_code`: the dashboard is deployed from code. Change the code (`call_api GET …/definition/code` returns it), or hand it to live editing with `value: { owner: "live" }` when the user asks.
- `404 unknown_dashboard_template`: no such template; the hint lists them.
- `400 template_not_applicable`: the template places nothing here, or `append` would add nothing new. Pick another template.
- `404 not_found` on the instance's definition (it is fixed), or on an organization dashboard's `owner` or `code` (it is never in code).
- `403 forbidden`: the instance dashboard is the superadmin's.
