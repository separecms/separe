# Modules and plugins

Which modules and installed plugins are on, for the instance and for a project, and their options. Writing a plugin is the client skill `separe-best-practices` (reference `plugins`). Guides: [Modules](../../../docs/self-hosting/modules.md), [Plugins](../../../docs/extending/plugins.md#install-and-enable-a-plugin), [Plugins in Server admin for agents](../../../docs/extending/plugins.md#plugins-in-server-admin-for-agents).

Modules are parts of Separe's core: always installed, only switched on or off. Plugins are extensions with their own versions and settings (SEO, Menus, SEO insights, AI Assets…). Use the module tools for the first and the plugin tools for the second.

## Modules

These 14 areas are modules (this is the one list; other references link here). `ai`, `forms`, `workspace` and `workspace.discussions` are on until an admin turns them off; the others are off until an instance admin turns them on:

- `agents` (off by default, needs `ai`): custom AI agents with their own instructions, tools, role, autonomy and budget, background runs (held calls in the Inbox, cancel, revert), the kill switches and the `ai.agent` automation step ([custom-agents](custom-agents.md)). The assistant, AI actions and instructions stay in `ai`.
- `ai`: Server admin › AI and project AI settings, the assistant, instructions, ✨ AI assist and saved AI actions, AI automation steps, translating with AI, the AI log and the AI tools; plugins with `"llm": "required"` are off with it. Agents over MCP and the knowledge tools keep working.
- `forms`: the public form intake, Submissions, form settings, notifications, the form tools and form triggers. Form types and their submissions stay (readable in Content); the website's forms get `404 module_disabled`.
- `craft` (off by default, needs `ai`): the full screen for building with AI in a conversation.
- `automations`, `firewall`, `translation` (jobs, review, glossary), `analytics`, `profiles` (user profiles, custom profile fields, public profiles and author archives), `notifications` (rules, channels, digests and the chat app, which also needs `ai`), `feeds` (RSS, Atom and JSON Feed of the website, and custom XML, JSON and CSV feeds; its settings are below), `graphql` (a read-only GraphQL address per dataset for websites that use GraphQL; it has no settings, and you keep reading with `query`), `mcp_servers` (custom MCP servers with chosen content and their own tokens, [mcp-servers](mcp-servers.md)).
- `workspace` (what the team writes for itself), with three parts that each have a switch of their own at every level. A part is on only while its switch and `workspace` are on; `workspace: false` turns all three off and keeps their switches. No part needs another:
  - `workspace.comments` (off by default): private comment threads on documents, mentions, notifications; the toolset `collaboration`;
  - `workspace.discussions` (on by default): a forum per project: categories, pin, lock, the answer, follow, notifications and emails; the toolset `collaboration`;
  - `workspace.notes` (off by default): notebooks, personal or shared notes, subscribers, reminders, a discussion under each note; the toolset `collaboration`.
- Not modules (core, or set on their own page; a module switch that names one answers `400 not_a_module` with a `hint` to where it is set, and changes nothing):
  - email providers, Presentation (visual editing) and server backups: always available;
  - the publishing calendar (`list_calendar`, `reschedule_calendar_entry`) and type locks (`set_type_locked`): always available;
  - preview links: always available; who may make them is the project setting `share` of section `previewLinks` (below);
  - the magic link: a sign-in method, Server admin › Sign-in methods, Studio only for agents ([people-and-roles](people-and-roles.md#sign-in-methods-instance-admins));
  - answering other servers' Check from outside: `call_api` `PUT /v1/instance/site-address/serve-probe` `{ enabled }`, always waits for approval ([site-address-and-setup](site-address-and-setup.md#check-from-outside)); turn it on only when the user wants this server to be someone's probe;
  - client details: the areas `forms` and `security` of section `clientDetails` (below), off until the server turns one on.
  - `knowledge`: a knowledge base is ordinary content (a document type with the `tree` option); cite its passages with `get_passages` and `search_documents { passages: true }` (core).

While a module is off its tools are not offered, its routes answer `404 module_disabled` (`details.module` names it, `details.requires` the module to turn on instead) and its background work stops. Turning it off keeps its data. `get_instance_status { part: "modules" }` says for each module what stops (`offSummary`, one or two sentences) and what keeps working while it is off (`whenOff`): tell the person `offSummary` before you turn one off, especially `forms` (the website stops accepting submissions) and `ai` (AI agents and plugins that need a language model stop with it; `requires` names the modules that need another). The Studio asks the same before every switch goes off; the tools do not, so you are the confirmation.

Three levels, with one value shape everywhere, `{ "<module>": true | false }`. The instance turns a module on or off; an organization and a project only turn it off for themselves. Every change of the `modules` and `plugins` sections, at every level, and installing, uninstalling and configuring plugins [always wait for a person](../../../docs/reference/permissions.md#always-approval): the call is held in the Inbox (a project) or Approvals (an organization, the server) and runs once a person approves it. A dry run runs at once. Tell the user where it waits.

1. **Instance** (instance admins, toolset `instance`): `get_instance_status { part: "modules" }` shows each module with `enabled`, `source` (`default`, `instance`), `defaultOn`, a one-line `summary`, `whenOff`, `offSummary`, `category` (`ai`, `content`, `collaboration`, `website`, `insights`, `security`; `categories` lists them in order) and `docs` (its guide), plus `stored`. Change them with `update_settings`, `scope: "instance"`, `section: "modules"`: `value: { "<module>": true | false }` changes those modules and leaves the others; `null` puts one back to its default (`ai`, `forms`, `workspace` and `workspace.discussions` on, the others off). `mode: "replace"` stores exactly the given map. Without the Studio or MCP, the person runs `separe-server instance on|off <module>` on the host (`separe-server instance` lists them); `separe-server instance off firewall` is the way out when a firewall rule locked everyone out.
2. **Organization** (organization administrators): `update_settings` with `scope: "organization"`, `section: "modules"` and `value: { "<module>": false }`. `true` or `null` removes the entry (the organization follows the server again). Turning on a module the server keeps off is accepted and changes nothing: say so instead of reporting success.
3. **Project** (project admins): turn one off with `update_settings { section: "modules", value: { analytics: false } }`; `true` or `null` turns it back on. A project cannot turn on what the instance or organization keeps off.

`get_project_context` returns the project's module list with the `source` that decided each one: `default`, `instance`, `organization` or `project`.

Preview links have five settings per project: `get_settings` and `update_settings` with `section: "previewLinks"` (`dryRun: true` first): `share` (who makes links: `"editors"`, the default, every holder of `preview:share`; `"admins"` project admins only; `"nobody"` no new links, and the links made do not open; setting `nobody` is yours, `editors` or `admins` waits for a person's approval), `defaultExpiryDays` (7), `maxExpiryDays` (30; links that exist keep their expiry), `releases` (`true`; `false` shares only documents and files and stops the links of releases) and `retentionDays` (30: how long expired and revoked links stay listed). Each number is 1 to 365, `null` is the default. Who may share: `preview:share` ([people-and-roles](people-and-roles.md)). On a server with `SEPARE_SECRET_KEY` the maker of a link can copy it again; otherwise it is shown once ([Preview links](../../../docs/guides/preview-links.md#copy-a-link-again)).

The parts of `workspace` have no settings of their own: files on comments and posts are at most 25 MB and 10 per comment (images, PDF, office files, text, CSV, ZIP), within the organization's storage quota; reactions are always on; each person chooses in Account › Notifications whether their emails come at once or in the daily digest. With comments on, every document type except forms has comments; a type opts out with `options.comments: false` in the schema (`upsert_type`, or `separe.config.ts` while the schema is managed in code).

Settings of `feeds` (Settings › Feeds: Website feeds, Custom feeds; project admins):

- Read `get_settings { section: "feeds" }`: every type with `enabled`, `source` and, when it cannot have a feed, `unavailable` (`private`, `locked`, `no_urls`) with the `reason`; each site's feed URLs; the WebSub stats.
- Switch a type on: `update_settings { section: "feeds", value: { types: { "post": { enabled: true, fullContent: true, limit: 30 } } }, dryRun: true }`, then without `dryRun`. Feeds are opt-in. `terms: true` and `authors: true` add a feed per taxonomy term and per author; `hub` sets a WebSub hub (a public address).
- `409 feed_locked` means the schema has `options.feed: false`; tell the person to change the type in code instead of retrying. Private types never get a feed (`409 feed_private_type`), and a type needs a permalink first (`409 feed_no_urls`). Details: [Feeds](../../../docs/guides/feeds.md).
- Custom feeds (one type as XML, JSON or CSV, for exports and partner feeds): `update_settings { section: "feeds", value: { custom: { "products": { type: "product", formats: ["csv"], fields: [{ name: "sku", path: "sku" }, { name: "price", path: "price.amount" }, { name: "link", path: "_url" }] } } }, dryRun: true }`. Check `customPreview` (the first items in each format), then save without `dryRun`.
- A path is a field path of the type: `title`, `price.amount`, `gallery[]` (each member), `author->name` (a field of the referenced document), built-ins `_id`, `_url`, `_published`. An unknown path is `400 invalid_feed_settings`; its hint lists the type's paths, and `get_settings { section: "feeds" }` returns them under `customFeeds.types[].paths`.
- A feed defined in the schema (`options.customFeeds`) takes only `enabled`, `title`, `description`, `limit` and `formats` here; change its fields in code. `null` deletes a feed of the settings. Details: [Custom feeds](../../../docs/guides/feeds.md#custom-feeds).

Settings of client details, section `clientDetails` (instance admins set the cap; organization administrators and project admins choose within it):

- Read `get_settings { section: "clientDetails" }` (add `scope: "instance"` or `scope: "organization"`): `settings` (this level), `effective`, `cap` (`forms`, `security`, `ip`, `retentionDays`) and `geoip { database, trustedProxy }`. Neither source means no country is recorded: tell the person (a country database, `SEPARE_GEOIP_DB`, or a trusted proxy's geo header).
- Change it: `update_settings { section: "clientDetails", value: { forms: true, security: false, ip: "hashed", retentionDays: 30 }, dryRun: true }`, then without `dryRun` (scope `instance` needs `confirm: true`). `ip` is `truncated`, `hashed` or `none`, never the full address; more than the server's cap is `400 invalid_client_details` (`details.field`, `details.max`): say what the server allows instead of retrying. The areas are off until the server turns them on (scope `instance`); below the server send only `false`. Recording more (an area `true` or `null`) waits for a person's approval; turning one off and the IP mode do not. Hashed: the logs get a new hash each day, form submissions keep the same hash within the project.
- Turn an area on only when the person wants those details recorded.
- Agents read `_client` of submissions (`list_submissions`) and `clientDetails` of activity events without any IP address. Tell the person to say so in their privacy policy when they turn an area on. Details: [Client details](../../../docs/guides/client-details.md).

## Plugins

1. `list_plugin_catalog`: every plugin with what it adds (tools, steps, routes), its permissions, the hosts it calls, whether it uses the server LLM and where it is on. `get_plugin` (instance admins) shows one in full, with the instance options.
2. **Switch it** with `update_settings` and `section: "plugins"`, the same value at every level: `{ "<plugin>": true | false }`, `null` takes the default again, plugins left out keep their state (`get_settings { section: "plugins" }` shows each plugin with `enabled` and the level that decided, `source`):
   - **Instance** (instance admins): `scope: "instance"`. Installed plugins are on until someone turns them off; off here is off in every project.
   - **Organization** (organization administrators): `scope: "organization"`, `value: { "<plugin>": false }`; `true` or `null` follows the server again.
   - **Project** (project admins): the default scope. A project turns on only what the server and its organization leave on. Turning off a plugin whose types the schema uses answers `409 plugin_types_in_use`; `dryRun: true` checks, `force: true` turns it off anyway (confirm with the user).
3. **Configure it** in the project: change its settings one page at a time, as the person sees them in Settings › Modules & plugins: `get_plugin_settings { plugin }` lists the pages and shows one (values in effect, `overridden`, what a reset gives, which secrets are set), then `update_plugin_settings { plugin, section, values, dryRun: true }` and again with `confirm: true` (it waits for approval). Only the keys you send change; `null` goes back to the server's value. Secret options are Studio only (`403 studio_only` with `details.url`). A plugin that is off answers `409 plugin_not_active`.
4. **Which types get SEO and share images**: one "Applies to" list per plugin, public types with a URL by default, never private types; `options.seo` / `options.og` in the schema wins. Change it with the plugin's own tools, not raw options: `seo_configure { types: { "tag": false }, dryRun: true }` and `seo_card_types { types: { … }, dryRun: true }` (admin; `null` restores the default), then without `dryRun` (it waits for approval). `seo_settings_check` and `seo_card_templates` list every type with its reason. Details: [Which types get SEO](../../../docs/guides/seo.md#which-types-get-seo).
5. Before turning on a plugin that calls out (`network.hosts`) or uses the server LLM, tell the person which servers it talks to and that LLM calls cost money.

### Install a bundled first-party plugin

First-party plugins with `install.installable: true` (for example `ai-assets`, `seo-insights`) install without a restart:

1. `call_api` `POST /v1/instance/plugins/<name>/install` with `dryRun: true`; tell the person what the preview says it uses (permissions, hosts, the server LLM).
2. The same call with `confirm: true` after they agree; it waits in the instance admins' Inbox.
3. Remove it with `POST /v1/instance/plugins/<name>/uninstall` (dry run first). `restartRecommended: true` means a restart finishes the job.

Built-in plugins (`seo`, `menus`) always load, without a config entry; `seo` is on by default, and an instance admin turns one off for the whole server with `update_settings { scope: "instance", section: "plugins", value: { "<name>": false } }`. `seo` has three parts with their own switches in the same maps: `seo.search`, `seo.ai` (AI visibility) and `seo.images` (Share images, off until a project turns it on). Any other plugin is a server deploy: add it to `plugins: [...]` in `separe.config.*` and restart. Tell the person; that is not an MCP call.

### Instance options and secrets

Plugin options live on settings pages, and one pair of tools reads and changes them at both levels:

- `scope: "project"` (the default): the project's pages, Settings › Plugin settings (project admins change them).
- `scope: "instance"`: the server's pages, Server admin › Plugin settings (instance admins). They hold only the options a plugin keeps for the server (its manifest's `instanceOnlyOptions`: API keys, providers, server limits, such as SEO insights' service account key or AI Assets' image provider). Every other option is set per project; the server's `separe.config.*` entry gives every project its default.

`get_plugin_settings { scope, plugin?, section? }` lists the plugins and their pages, or shows one page: its fields, the values in effect, what Reset gives, which secrets are set. `update_plugin_settings { scope, plugin, section, values, dryRun: true }` changes only the keys you send, and only keys on that page (`null` puts one back to the inherited value); then call it again with `confirm: true` (it waits for approval). Secrets are Studio only: a person sets them in the Studio, and they are sealed and never shown again. Keys the config file sets answer `422 plugin_option_set_by_config`. Turning a plugin on or off is `update_settings` with `section: "plugins"` at each scope. `call_api` `POST /v1/instance/plugins/<name>/test` (body `{ project? }`) runs the plugin's own check; report its result.

### Plugin tools and skills

A plugin's MCP tools are offered while it is on for the project; load them with the plugin's name as a toolset (for example `?toolsets=core,seo`). Plugin skills (`seo`, `menus`, `seo-insights`, `ai-assets`) are served as MCP resources only where the plugin is on: read the one for the plugin you use.

### Plugin background jobs

Plugins can run work in the background (`ctx.jobs`: once, later or every N, with retries). When a plugin's results are stale or it reports failures, `call_api` `GET /v1/projects/<project>/plugins/<plugin>/jobs` with `query: { status: "failed" }` (project admins) shows its jobs with `lastError`, attempts and who each runs as. A job fails with `plugin_job_run_as_missing` when the user or token that scheduled it was removed or revoked: have someone with access trigger the plugin again. `call_api` `DELETE /v1/projects/<project>/plugins/<plugin>/jobs/<id>` (`confirm: true`) stops a pending job, a recurring one for good.

## Errors

| Code | Meaning |
|---|---|
| `module_disabled` | The module is off for the instance, organization or project. Say which level and who can turn it on. |
| `bad_request` on a switch | The value is not a map like `{ "automations": false }`, names an unknown module, or holds something other than `true`, `false` or `null`. |
| `plugin_incompatible` | The plugin's `compatibility` range does not include this server version. |
| `plugin_option_set_by_config` | The server config fixes that option. |
| `plugin_not_active` | The plugin is off (for the server or in the project), so its settings are hidden. Turn it on first. |
| `plugin_settings_page_not_found` | No such settings page; `details.pages` lists the ones there are. |
