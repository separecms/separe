---
updated: 2026-12-23
---

# Error codes: plugins, structure and clients

The error codes of plugins, the desk structure, the CLI and API clients.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

## Plugins and desk structure

| Status | Code | When it happens · what to do |
|---|---|---|
| 422 | `invalid_options` | Plugin options that do not match its `optionsSchema` (`details` lists the problems). `GET /v1/projects/:projectId/plugins` returns the schema. |
| 409 | `plugin_types_in_use` | Disabling a plugin whose types the schema still uses (`details.types`), or uninstalling it (`details.projects`). Remove those fields first, or resend with `force: true`. |
| 404 | `plugin_not_bundled` | `POST /v1/instance/plugins/:name/install` for a plugin that does not ship with the server. |
| 409 | `plugin_installed_by_config` | Installing or uninstalling in Server admin a plugin that the server's `separe.config.*` loads: the config file wins. |
| 409 | `plugin_builtin` | Installing or uninstalling a built-in plugin. Turn it off with `PATCH /v1/instance/plugins`. |
| 409 | `plugin_not_installed` | Uninstalling, testing or setting the instance options of a plugin that is not installed. Install it first (`POST /v1/instance/plugins/:name/install`). |
| 409 | `plugin_not_enabled` | `POST /v1/instance/plugins/:name/test` while the plugin is on in no project (or off in the named one). Turn it on in a project's Settings › Modules & plugins. |
| 404 | `plugin_test_unavailable` | `POST /v1/instance/plugins/:name/test` for a plugin whose manifest has no `test` route. |
| 422 | `plugin_option_set_by_config` | An instance settings page changes a key that the server's `separe.config.*` entry sets (`details.keys`). |
| 422 | `plugin_option_instance_only` | A project settings page (`PUT /v1/projects/:projectId/plugins/:name/settings/:page`) or the settings file sends an option the manifest lists in `instanceOnlyOptions`. |
| 422 | `plugin_option_per_project` | The instance options would hold an option each project sets (`details` names the keys). Set it per project, or as every project's default in the plugin's `separe.config.*` entry. |
| 409 | `plugin_not_active` | A settings page of a plugin that is off for the server (instance pages) or in the project (project pages). Turn it on first: its settings appear then. |
| 404 | `plugin_settings_page_not_found` | A settings page the plugin does not have in that scope (`details.pages` lists the ones it has). |
| 404 | `plugin_settings_no_preview` | `POST …/settings/:page/preview` for a page without `preview`, or a plugin without `settingsPreview`. |
| 502 | `plugin_settings_preview_invalid` | A plugin's `settingsPreview` answered something else than a PNG, JPEG, WebP or GIF image of at most 5 MB. Fix the plugin. |
| 409 | `plugin_type` | Editing a type that a plugin provides. Disable the plugin, or define your own type with another name. |
| 409 | `member_name_conflict` | `POST …/schema/types/:name/members` (MCP `add_field_member`): the field has an inline member with the name of the type to add (`details.inlineType`). |
| 400 | `field_not_array` | `POST …/schema/types/:name/members` (MCP `add_field_member`) names a field that is not a list of objects. The hint lists the array fields that can take the type. |
| 404 | `plugin_disabled` | A plugin route called for a project where the plugin is not enabled. Enable it under Settings › Modules & plugins. |
| 422 | `plugin_rejected` | A plugin's `beforeWrite` hook refused the write (`details.plugin`, `details.documentId`). Fix the content as the message says. |
| 400 | `plugin_job_unknown` | `ctx.jobs.schedule` or `every` with a name the plugin does not declare in `jobs` (the hint lists the declared ones). Also the `lastError` of a job whose handler a new version of the plugin removed. |
| 403 | `plugin_job_principal` | `ctx.jobs` called for a caller whose access cannot be checked again later. |
| 404 | `unknown_dashboard_widget` | `…/widgets/:widget/data` names a widget the dashboard does not have. `GET /v1/dashboards/:scope/:id` (MCP `get_dashboard`) lists them. A project dashboard's definition that places such a widget answers `400` with `details.path` and `details.widget`; `…/catalog` lists the widgets to place. |
| 403 | `dashboard_widget_hidden` | The widget needs a permission, a module or a plugin you do not have on this dashboard. |
| 400 | `invalid_widget_settings` | The settings of a widget data read, or of a widget in a project dashboard's definition (`details.path`), do not fit its schema (`details.issues`), or name a saved view that is missing, personal or not readable. A View or Query widget read without its `view` answers it too. `GET /v1/dashboards/:scope/:id` shows each `settingsSchema`. |
| 403 | `widget_call_read_only` | A dashboard widget's data provider called a route with another method than `GET`. Widgets only read; fix the widget (its plugin). |
| 429 | `plugin_jobs_limit` | The plugin has 1,000 pending jobs in the project. Use a `key` so a job replaces the earlier one, or batch the work. |
| 500 | `plugin_error` | A plugin hook or route threw. The server log has the stack; report it to the plugin's author. A failing validator is skipped instead (a warning with code `plugin_error`). |
| 400 | `seo_no_dataset` | A route of the SEO plugin (`/plugins/seo/:pid/…`) that reads or changes content ran without a dataset: the call named none and resolved none from the project. Pass `?dataset=<name>`, or call it in a project with a default dataset. The other codes of AI visibility are in [AI visibility: Errors](../../../guides/geo.md#errors), those of the share cards in [Share images: Errors](../../share-images.md#errors). |
| 422 | `invalid_structure` | A Structure that does not validate (`details` lists the problems with paths). Fix them; `separe schema deploy --dry-run` checks the Structure before it is saved. |
| 409 | `structure_conflict` | Saving a desk structure that changed since you loaded it (`details.version`). Reload, re-apply your change and save again. |

- **`plugin_option_instance_only`**: An instance admin sets it in Server admin › Modules & plugins.
- **`member_name_conflict`**: Both would store the same `_type`. Rename the inline member first.
- **`plugin_job_principal`**: An organization or instance token, a "see as" session, a scoped agent login. Schedule from a user, a project token or an agent credential.
- **`plugin_not_bundled`**: Server admin › Modules & plugins installs only the bundled first-party plugins. Add others to `separe.config.*` and restart.
- **`plugin_installed_by_config`**: Remove the entry there and restart, or turn it off with `PATCH /v1/instance/plugins`.
- **`plugin_option_set_by_config`**: Change it there and restart, or remove it there to manage it in Server admin.

## CLI and API clients

| Status | Code | When it happens · what to do |
|---|---|---|
| any | `remote_error` | The CLI called a remote server (`--url`) that answered an error without a Separe envelope (a proxy page, a wrong URL). Check `--url` and the proxy. |
| any | `request_failed` | The HTTP call of an MCP tool (or `call_api`) failed without a Separe envelope. The message has the first 300 characters of the response. |
| CLI | `unknown_module` | `separe-server instance on\|off` with an unknown name. The hint lists the modules, the sign-in methods and `allowed_addresses`; nothing changed. |
