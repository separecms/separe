Summary:
- **Dashboards by purpose.** Separe works out whether a project is a website, a workspace, a knowledge base or a lead inbox, and **Start from a template** builds the matching dashboard from its own views, types and modules, with a dry run and the list of changes. Agents use `list_dashboard_templates` and `apply_dashboard_template`.
- **Six new dashboard widgets:** Content at a glance, Coming up, Comments for you, Website, Knowledge bases and AI agents; Recently edited can list only your own edits.
- **Calmer dashboard cards:** shared stat tiles with curves (for plugins too), widgets that keep their place with an all-clear line on an arranged dashboard, and wider board and calendar views.

### Added
- **Purposes.** A project's purposes (website, workspace, knowledge, leads) are computed from its websites, types with a slug, modules, plugins, webhooks, saved views, knowledge bases and forms; nothing is stored. `get_project_context` returns them as `purposes`.
- **Templates.** `GET /v1/dashboards/project/:id/templates` lists a template per purpose and the default, each built for the project: a widget whose module, plugin, permission or saved view is missing is left out with the reason. `POST …/templates/:template/apply` replaces the dashboard or adds the template's sections below (`mode: "append"`), with `dryRun` and a change list, and records `dashboard.updated`. Errors: `unknown_dashboard_template`, `template_not_applicable`.
- **Start from a template** in Edit dashboard and on an empty dashboard: a gallery with a preview of each template, the suggested one, what it leaves out, and a confirmation that says what changes.
- **Copy as code.** On a dashboard managed in code the gallery copies a template as `defineDashboard` code (`GET …/templates/:template/code`, `schema:write`); applying answers `409 dashboard_managed_in_code` with a hint to it.
- **MCP:** `list_dashboard_templates` (read-only) and `apply_dashboard_template` (destructive, idempotent; policy group `settings`, like `update_settings`).
- **Widgets:** `content-stats` (a tile per type: documents, published, drafts, created in the period with the change and a curve), `upcoming` (the next 7 days of the calendar), `comments-for-you`, `site-status` (the websites, the last publish and deploy hook delivery), `knowledge` (each base with its stale entries) and `agent-activity` (background runs and the AI spend). `recently-edited` takes `by: "me"` and can be placed more than once.
- **Plugins:** `@separecms/studio` exports `StatTile`, `StatGrid`, `ChangeBadge`, `Sparkline` and `BarList`, the figures of the built-in widgets.
- **Demo:** the dashboard shows the new widgets; the gallery suggests the Website template for the demo project.

### Changed
- A project nobody arranged that has a purpose shows its template (in sections) instead of the one built-in grid; a general project keeps the built-in dashboard.
- On an arranged dashboard, Tasks for you, Submissions, API traffic, Recent activity, Webhook deliveries and the publish blockers keep their place: a skeleton while they load, an all-clear line when there is nothing, the error with Retry. The built-in dashboard still hides them.
- The publish blockers are a card like the other widgets. API traffic, Submissions and the Query widget's number use the shared stat tiles; the Query chart uses the shared bar list.
- A Saved view widget of a board, calendar or timeline is at least 8 columns wide (a narrower one is widened when saved and shown).
- A Text widget without its own heading has no title row. Webhook deliveries name the event in words ("Published") instead of its code.
