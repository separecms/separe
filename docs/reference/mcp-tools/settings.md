---
updated: 2026-12-16
---

# MCP: settings

`get_settings` and `update_settings`: scopes and every section they read and write.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [Settings](#settings)

## Settings

`get_settings` and `update_settings` cover every settings section of the project, its organization and the instance with one rule. `scope` says whose settings.

Change a section:

```json
{ "name": "update_settings", "arguments": {
  "section": "project",
  "value": { "settings": { "timeZone": "Europe/London" } }
} }
```

Read a section's manual first:

```json
{ "name": "get_settings", "arguments": {
  "scope": "instance", "section": "email", "about": true
} }
```

**`get_settings`** `{ scope?, section?, about?, organizationId? }`

- With `section`: that section. Without it: every section of the scope you may read; a section larger than 2,000 characters of JSON comes as `{ omitted: true, chars, keys }`, with a `hint` naming them: read those with `section`. A section you may not read shows `{ error: <code> }`.
- Secrets are never returned.
- `about: true` returns the manual instead of the values: `{ scope, rule, sections: { <name>: { about, dryRun?, confirm?, readOnly? } } }`. `about` describes the section's keys, its value shape and its rules.

**`update_settings`** `{ scope?, section, value, mode?, dryRun?, force?, organizationId?, confirm? }`

- `mode: "merge"` (the default) changes only the keys you send. Nested objects merge, `null` clears a key, and arrays and lists replace.
- `mode: "replace"` sets the whole section, where the section has a replace.
- `dryRun: true` previews the change, where the section has a dry run.
- `force: true` confirms removing a language or a site that content still uses.
- `confirm: true` is needed where a change applies at once to the whole server or organization: the sections `ai`, `ai.personas`, `email`, `sessions`, `signin`, `logging` and `clientDetails` in scope `instance`, and `email` and `ai.personas` in scope `organization`. A dry run needs no `confirm`.

**`scope`**

- `project` (the default): the project's settings.
- `organization`: the project's organization, or the one named by `organizationId`. The organization role decides.
- `instance`: the whole server. Only an instance admin's personal agent token or OAuth connection, with `admin` and the instance scope, reaches it. Others get `403 forbidden`.
- A credential that reaches no project gets the same two tools. Its scope defaults to `instance` or `organization`.

Sections of an optional module exist only while the module is on.

Errors:

- `400 unknown_section`: the hint lists the sections of the scope, and the scope where the section exists (the firewall is `get_firewall` and `update_firewall`, not a section);
- `400 replace_unsupported`: `mode: "replace"` on a section that only merges;
- `400 dry_run_unsupported`: `dryRun: true` on a section without a dry run;
- `400 read_only_section`: the section cannot be changed in that scope. The hint is the section's manual.

The HTTP routes behind each section follow the same rule: `PATCH` merges, `PUT` replaces ([HTTP API: settings](../http-api/projects.md#settings-one-rule)).

### Sections

The agent policy judges each call by the policy group of its section.

Scope `project`:

| Section | Merge | Replace | Dry run | Policy group |
|---|---|---|---|---|
| `project` | yes | – | yes | `settings` |
| `sites` | yes | yes | yes | `settings` |
| `cors` | yes | yes | yes | `admin.integrations` |
| `i18n` | yes | – | yes | `settings` |
| `redirects` | yes | yes | – | `settings` |
| `history` | yes | – | – | `settings` |
| `retention` | yes | – | yes | `settings` |
| `approvals` | yes | yes | yes | `settings` |
| `map` | yes | – | – | `settings` |
| `dashboard` | yes | – | – | `settings` |
| `modules` | yes | – | – | `settings` |
| `plugins` | yes | yes | yes | `plugins.config` |
| `activity` | yes | yes | – | `settings` |
| `embeds` | yes | yes | yes | `settings` |
| `translation` | yes | – | yes | `settings` |
| `analytics` | yes | – | – | `analytics` |
| `email` | yes | – | yes | `email.manage` |
| `ai` | yes | – | yes | `ai` |
| `ai.personas` | yes | – | yes | `ai` |
| `backups` | yes | – | – | `instance` |
| `feeds` | yes | – | yes | `settings` |
| `clientDetails` | yes | – | yes | `settings` |
| `previewLinks` | yes | – | yes | `settings` |
| `knowledge` | yes | – | yes | `settings` |
| `twoFactor` | yes | – | yes | `settings` |
| `brand` | yes | – | yes | `settings` |

`translation`, `analytics`, `ai`, `ai.personas`, `feeds`, `clientDetails`, `previewLinks` and `knowledge` exist while their module is on (`ai.personas` in every scope). The `get_settings` description lists the sections of every scope from the same table in the code. The firewall is `get_firewall` and `update_firewall`, in both scopes.

Scope `organization`:

| Section | Merge | Replace | Dry run | Confirm | Policy group |
|---|---|---|---|---|---|
| `email` | yes | – | yes | yes | `organizations` |
| `activity` | yes | yes | – | – | `organizations` |
| `modules` | yes | – | – | – | `organizations` |
| `plugins` | yes | – | – | – | `organizations` |
| `clientDetails` | yes | – | yes | – | `organizations` |
| `ai.personas` | yes | – | yes | yes | `organizations` |
| `twoFactor` | yes | – | yes | yes | `organizations` |
| `dashboard` | yes | – | yes | – | `organizations` |
| `brand` | yes | – | – | – | `organizations` |

Scope `instance`:

| Section | Merge | Replace | Dry run | Confirm | Policy group |
|---|---|---|---|---|---|
| `ai` | yes | – | yes | yes | `instance` |
| `ai.personas` | yes | – | yes | yes | `instance` |
| `email` | yes | – | yes | yes | `instance` |
| `sessions` | yes | – | yes | yes | `instance` |
| `signin` | yes | – | yes | yes | `instance` |
| `logging` | yes | – | – | yes | `instance` |
| `backups` | yes | – | – | – | `instance` |
| `modules` | yes | yes | – | – | `instance` |
| `plugins` | yes | yes | – | – | `plugins.config` |
| `geocode` | yes | – | yes | – | `instance` |
| `embeds` | yes | yes | yes | – | `instance` |
| `clientDetails` | yes | – | yes | yes | `instance` |
| `searchEngines` | yes | – | yes | – | `instance` |
| `security` | yes | – | yes | – | `instance` |
| `twoFactor` | yes | – | yes | yes | `instance` |

The value of each project section:

- **`project`**: `{ name?, settings? }`. `settings` holds `timeZone`, `preview { url, secret, origins }`, `exposeSchema`, `defaultDataset`, `media`, `cache` and `history`.
- **`sites`**: `{ sites: [{ id, name, url, previewUrl?, i18n?: { languages?, defaultLanguage?, routing?, frontPage? } }] }`, the whole list. `i18n.languages` is the subset of the project's languages a site serves; `routing` and `frontPage` override the project's for the site. A change to a site's `url` or `i18n` returns `urlImpact`; `path_conflict` and removing a site in use (`site_in_use`) need `force: true`.
- **`i18n`**: `{ i18n: { languages: [{ id, tag, title, enabled }], defaultLanguage, fallbacks?, routing, permalinks, frontPage?, pathnames? } }`. Languages, the default language and fallback chains are set here and nowhere else: project settings have no `locales`, `defaultLocale` or `fallbacks` keys.
  - The top-level keys you send replace the current ones, so send whole objects, for example all of `permalinks`. `languages` is the whole list.
  - **Always dry-run an `i18n` change first.** It returns `urlImpact { changed, removed, added, conflicts }`.
  - Changed URLs answer with `308` redirects.
  - `path_conflict` and `locale_in_use` need `force: true`.
- **`redirects`**: `{ auto, autoStatus }`, where `autoStatus` is `301` or `308`.
- **`twoFactor`** (every scope): two-factor authentication required by policy, as [`GET` and `PATCH …/two-factor`](../http-api/accounts.md#two-factor-policies). The value is `{ required, roles?, graceDays? }`; `roles: null` is everyone. Reading returns the policy, `counts` and the `people` without 2FA. Always dry-run first: the answer's `counts.coveredOff` and `people` are who a change affects. `call_api` on [`POST …/two-factor/reminders`](../http-api/accounts.md#two-factor-policies) emails them (dry run first).
- **`history`**: `{ retention, days, keepLast, groupWindowMinutes }` and the last clean-up.
  - Only `groupWindowMinutes` changes here. Set `retention`, `days` and `keepLast` in the `retention` section (`history` and `historyKeepLast`); another value here is `400 bad_request` with that call in the hint.
- **`retention`**: how long the project keeps each log, in one list ([Data retention](../http-api/documents.md#data-retention)).
  - Reading returns `items`: the activity log, the analytics request log, the email log, the AI log and conversations, revision history and the Trash, webhook deliveries, automation runs and form submissions. Each has `days`, `kept`, `editable`, `min`, `max` and where it is stored.
  - The value names only the logs to change:

    ```json
    { "activity": 180, "email": 30, "history": 365, "historyKeepLast": 20 }
    ```

  - Keys: `activity`, `analytics`, `email`, `ai` (instance admins), `history` (`null` keeps every revision) and `historyKeepLast` (the newest revisions per document that always stay). Each value is saved in its own section, with that section's limits.
  - It is the only way to change these values: the `activity`, `analytics`, `email`, `ai`, `history` and `project` sections show them and refuse another one.
  - Errors: `422 invalid_retention`, `409 retention_unavailable`.
- **`approvals`**: the approval rules of Tasks and the Needs you reminders ([Inbox](../../guides/inbox.md#approval-rules)): `{ rules, remindAfterHours }`.
  - `rules` is always the whole list; `mode: "merge"` keeps `remindAfterHours` when you send only `rules`.
  - `dryRun: true` stores nothing and returns `affected`: the open tasks each rule covers now.
  - Errors: `400 invalid_approval_rules` with `details.field`.
- **`map`**: `{ style, apiKey, attribution, origins }` ([Maps](../../guides/maps.md#change-the-map-style)).
- **`modules`**: `{ "<module>": false }` turns a module off for the project (`PATCH /v1/projects/:pid/modules`). `true` turns it on where the instance and the organization allow it, `null` removes the switch. A project never turns on a module that the instance or its organization keeps off. Reading lists each module with `enabled` and `source`, and `stored`.
- **`plugins`**: `{ "<plugin>": true | false }` turns plugins on or off for the project; `null` takes the default again; `mode: "replace"` stores exactly the map. The same value as the `plugins` sections of the organization and the instance. A project never turns on a plugin the instance or its organization keeps off. `409 plugin_types_in_use` when the schema uses the types of a plugin being turned off: `force: true` turns it off anyway. Reading lists each plugin with `enabled` and `source`, and `stored`. Options are not here: `update_plugin_settings`.
- **`activity`**: `{ archiveEnabled, archiveMonths, categories, agentReads }`. `retentionDays` is shown here and set in `retention`.
- **`embeds`**: `{ metaToken }` sets the Meta app token of Instagram and Facebook embeds. `null` removes it. Reading shows which token is used, never the token.
- **`translation`**: `{ defaultProvider }`: `"llm"` (the server's AI), `"agent"` or `null` (automatic: AI when the project can use it, else the agent).
- **`analytics`**: `{ enabled, sampleRate, ip, logParams, logReads, logAgents, slowQueryMs, alerts }`. `retentionDays` is shown here and set in `retention`.
- **`email`**: provider, sender and credentials (write-only). `verify: true` in the value checks the transport without sending; with `dryRun: true` it only checks.
- **`ai`**: `{ enabled, models, budget, roles, assistant, knowledge, logRetentionDays }` ([AI](ai.md#ai)). Always dry-run first.
- **`ai.personas`**: `{ personas?, enabled?, default? }`, the AI assistant's personas ([Personas](../http-api/ai.md#personas)): this level's own personas (the list replaces), `{ "<persona>": false }` to switch one off here (`null` inherits), and the default. Reading returns every persona here, the default and what the level stores. The same value in scope `organization` and `instance`.
- **`backups`**: `{ enabled, reason? }`, the project's backups switch. Instance admins only ([Server backups](instance.md#server-backups)).
- **`feeds`**: the website's RSS, Atom and JSON feeds ([Feeds](../../guides/feeds.md)). The value takes `types` (`{ "<type>": { enabled, limit, fullContent, title, description } }`), `formats`, `limit`, `fullContent`, `title`, `description`, `siteFeed`, `terms`, `authors`, `hub`, `servedFrom` and `sites` (per-site overrides; the list replaces). `null` clears a key.
  - Reading also returns `types` (each with `enabled`, `source`, `unavailable` and `reason`), `sites` (each site's feed URLs per format) and `websub` (pings sent and failed).
  - Switching on a type the schema locks is `409 feed_locked`, a private type `409 feed_private_type`, a type without a permalink `409 feed_no_urls`. Dry-run with `dryRun: true`.
  - `custom` holds the [custom feeds](../../guides/custom-feeds.md): `{ "<name>": { type, fields: [{ name, path | value, html? }], formats, title, description, limit, enabled, xml, csv } }`, and `sites[].custom` per site. A feed of the schema (`options.customFeeds`) takes only `enabled`, `title`, `description`, `limit` and `formats`.
  - A dry run returns `customPreview` (the first 5 items of each custom feed in the change, as JSON items and as each format's body). An unknown path is `400 invalid_feed_settings`: the hint lists the type's paths. Reading returns `customFeeds` (every feed with its URLs, every type with its paths).
- **`clientDetails`**: `{ forms?, security?, ip?, retentionDays? }`, what the [client details module](../../guides/client-details.md) records for the project: the areas (`true` or `false`), the IP mode (`"truncated"`, `"hashed"` or `"none"`, never the full address; every log follows it) and the retention in days (1–3650). `null` takes the organization's or the server's value again. More than the server allows is `400 invalid_client_details` (`details.max`). Hashed: the logs get a new hash each day, form submissions keep the same hash within the project. Reading returns `settings`, `effective`, `cap`, `defaults`, `geoip { database, trustedProxy }` and `module { enabled, source }`. The section exists while the module is off too, for `ip` only: another key answers `404 module_disabled` with how to turn the module on.
- **`cors`**: `{ origins: [{ origin, allowCredentials? }] }`, the browser origins allowed to call the API (`"*"` for any). `merge` adds the origins sent and updates their `allowCredentials`; `replace` makes the list exactly the one sent. `dryRun: true` answers `{ add, remove }`. Same data as `GET /v1/projects/:pid/cors`; admins only.

The value of each organization section:

- **`email`**: the organization's email transport ([Organizations](instance.md#organizations)).
- **`activity`**: `{ retentionDays, archiveEnabled, archiveMonths, categories }`, within the instance limits.
- **`modules`**: `{ "<module>": false }` turns a module off for the organization's projects. `true` or `null` removes the entry, so the organization follows the server again. An organization cannot turn on a module the server keeps off; such a value is accepted and changes nothing. Reading returns `modules` (every module with `enabled` and `source`) and `stored`.
- **`ai.personas`**: the organization's personas, the same value as the project section; an organization only switches personas off.
- **`clientDetails`**: the client details settings for the organization's projects, the same value as the project section, within the server's cap.
- **`plugins`**: `{ "<plugin>": false }` turns a plugin off for the organization's projects, with the same rules. Reading returns `stored`. Same as [`PATCH /v1/organizations/:oid/plugins`](../http-api/organizations.md#organizations).

The value of each instance section:

- **`ai`**: the server's LLM ([Storage, email and AI](instance.md#storage-email-and-ai)).
- **`ai.personas`**: the server's personas (every project and the assistant outside projects), the same value as the project section.
- **`email`**: the server's email transport ([Storage, email and AI](instance.md#storage-email-and-ai)). `organizations: false` makes every organization use it (their own transports are kept but not used), `true` allows them again.
- **`sessions`**: `{ idleMinutes?, rememberDays?, maxDays?, stepUpMinutes? }`.
  - `idleMinutes`: 5 to 43200, default 720. `rememberDays`: 1 to 365, default 30. `maxDays`: 1 to 365, default 90.
  - `stepUpMinutes`: how long "Don't ask again" in the "Confirm it's you" dialog lasts (0 = off, or 5 to 480; default 60).
  - `null` puts a value back to its default.
- **`signin`**: `{ methods: { password?, magic_link? } }` (or the methods object alone): which [sign-in methods](../../guides/sign-in-methods.md) are on. Reading lists each method (`enabled`, `usable`, `problem`), the email status and `passwordOff.checks`, what turning password sign-in off needs for the person the credential acts for. A change that could lock people out fails with `409 sign_in_lockout` (`details.checks`); `dryRun: true` runs the same checks. Agents change the methods but never ask for or use a sign-in link.
- **`logging`**: `{ activity?, limits? }`.
- **`backups`**: the server backup settings only ([Server backups](instance.md#server-backups)); the status (runs, targets, space, warnings) is `get_server_backups`.
- **`modules`**: `{ "<module>": true | false }` changes those modules, and `null` puts one back to its default. `mode: "replace"` stores exactly the given map ([Modules and plugins](instance.md#modules-and-plugins)).
- **`geocode`**: `{ enabled?, url? }`, the address search of map fields ([Maps: address search](../../guides/maps.md#address-search)). `enabled: false` turns it off; `url` is a Nominatim-compatible search URL, `null` the public OpenStreetMap Nominatim.
- **`embeds`**: `{ metaToken }`, the default Meta app token of every project.
- **`searchEngines`**: `{ hideMedia? }`, what search engines may index ([Security: Search engines](../../self-hosting/security.md#search-engines)). The administration (Studio, APIs, MCP, sign-in) is always `noindex` and disallowed in `robots.txt`; public files are always `noindex`. `hideMedia: true` adds `noindex` to images, thumbnails and share cards, which stay crawlable for link previews. Reading also returns `paths` (what each kind of path answers) and `robotsTxt`.
- **`clientDetails`**: the server's client details settings, the same value as the project section. Its `ip` and `retentionDays` are the most any organization or project may choose. Needs `confirm: true`.
- **`security`**: `{ retentionDays?, reverseDns?, traffic? }`, the [security log](../../self-hosting/security.md#sign-ins-and-live-traffic) behind `list_sign_ins` and `list_traffic`. `retentionDays` is 1 to 90 (default 7; the events keep full client addresses); `reverseDns` looks up host names (default `true`); `traffic` records firewall decisions, probes, refused requests and bans while the firewall module is on (default `true`). `null` puts a value back to its default. `400 invalid_security_settings`.

### Brand images

The section `brand` changes only the display name (`{ name }`). Reading it returns the whole brand: `name`, `logo`, `logoDark`, `mark` and `effective`, the brand after the fallback to the organization ([Branding](../../guides/branding.md)). The images are files, set with their own tool.

**`set_brand_image`** `{ scope?, slot, assetId?, url?, remove?, dryRun?, organizationId? }`

- `slot`: `logo` (for light backgrounds), `logoDark` (for dark backgrounds) or `mark` (square).
- Exactly one of:
  - `assetId`: an image of the project's media library (`list_assets`, `upload_asset`).
  - `url`: an `https` address; the server fetches it through the same guard as other remote files.
  - `remove: true`: clears the slot.
- `scope: "organization"` sets the organization's image (its administrators); the default is the project's (project `admin`).
- `dryRun: true` checks the image and returns `{ image: { format, width, height } }` without storing it.
- Answers like `PUT …/brand/:slot`, plus `source` (`asset` or `url`) ([HTTP API: brand](../http-api/projects.md#brand)).
- Annotations: not read-only, idempotent, open world. Errors: `400 invalid_brand_image` (`details.rule`), `413 payload_too_large`, `415 unsupported_media_type`, `415 invalid_svg`.

```json
{ "name": "set_brand_image", "arguments": { "project": "<id>", "slot": "logo", "url": "https://example.com/logo.svg", "dryRun": true } }
```
