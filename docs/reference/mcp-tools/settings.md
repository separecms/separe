---
updated: 2026-12-24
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

- `400 unknown_section`: the hint lists the sections of the scope, and the scope where the section exists (the firewall is not a section: it is Studio only);
- `400 replace_unsupported`: `mode: "replace"` on a section that only merges;
- `400 dry_run_unsupported`: `dryRun: true` on a section without a dry run;
- `400 read_only_section`: the section cannot be changed in that scope. The hint is the section's manual.

The HTTP routes behind each section follow the same rule: `PATCH` merges, `PUT` replaces ([HTTP API: settings](../http-api/projects.md#settings-one-rule)).

### Sections

The agent policy judges each call by the policy group of its section.

Each section also has a tier ([Agent boundaries](../permissions.md#agent-boundaries)):

- **agent**: runs by the caller's role and agent policy.
- **approval**: always waits for a person in the Inbox, whatever the agent policy. A dry run runs at once.
- **Studio**: agents get `403 studio_only` with the Studio link in `details.url`. Give the person the link.
- **by key**: Studio only for some keys, agent work for the rest. In `project`: `name`, `settings.brand` and `settings.preview.secret` are Studio only. In `email`: the transport, its credentials, the sender and the branding. In `ai`: `enabled`, `models`, `budget` and `roles`.

Scope `project`:

| Section | Merge | Replace | Dry run | Policy group | Tier |
|---|---|---|---|---|---|
| `project` | yes | – | yes | `settings` | by key |
| `sites` | yes | yes | yes | `settings` | agent |
| `cors` | yes | yes | yes | `admin.integrations` | approval |
| `i18n` | yes | – | yes | `settings` | agent |
| `redirects` | yes | yes | – | `settings` | agent |
| `history` | yes | – | – | `settings` | agent |
| `retention` | yes | – | yes | `settings` | agent |
| `approvals` | yes | yes | yes | `settings` | Studio |
| `map` | yes | – | – | `settings` | agent |
| `dashboard` | yes | – | – | `settings` | agent |
| `modules` | yes | – | – | `settings` | approval |
| `plugins` | yes | yes | yes | `plugins.config` | approval |
| `activity` | yes | yes | – | `settings` | agent |
| `embeds` | yes | yes | yes | `settings` | Studio |
| `translation` | yes | – | yes | `settings` | agent |
| `analytics` | yes | – | – | `analytics` | agent |
| `email` | yes | – | yes | `email.manage` | by key |
| `ai` | yes | – | yes | `ai` | by key |
| `ai.personas` | yes | – | yes | `ai` | Studio |
| `backups` | yes | – | – | `instance` | agent |
| `feeds` | yes | – | yes | `settings` | agent |
| `clientDetails` | yes | – | yes | `settings` | agent |
| `previewLinks` | yes | – | yes | `settings` | agent |
| `twoFactor` | yes | – | yes | `settings` | Studio |
| `brand` | yes | – | yes | `settings` | Studio |
| `notificationPauses` | yes | – | – | `admin.integrations` | agent |

`translation`, `analytics`, `ai`, `ai.personas`, `feeds`, `clientDetails`, `previewLinks` and `notificationPauses` exist while their module is on (`ai.personas` and `notificationPauses` in every scope). The `get_settings` description lists the sections of every scope from the same table in the code. The firewall is Studio only, in both scopes.

Scope `organization`:

| Section | Merge | Replace | Dry run | Confirm | Policy group | Tier |
|---|---|---|---|---|---|---|
| `email` | yes | – | yes | yes | `organizations` | by key |
| `activity` | yes | yes | – | – | `organizations` | agent |
| `modules` | yes | – | – | – | `organizations` | approval |
| `plugins` | yes | – | – | – | `organizations` | approval |
| `clientDetails` | yes | – | yes | – | `organizations` | agent |
| `ai.personas` | yes | – | yes | yes | `organizations` | Studio |
| `twoFactor` | yes | – | yes | yes | `organizations` | Studio |
| `dashboard` | yes | – | yes | – | `organizations` | agent |
| `brand` | yes | – | – | – | `organizations` | Studio |
| `notificationPauses` | yes | – | – | – | `organizations` | agent |

Scope `instance`:

| Section | Merge | Replace | Dry run | Confirm | Policy group | Tier |
|---|---|---|---|---|---|---|
| `ai` | yes | – | yes | yes | `instance` | Studio |
| `ai.personas` | yes | – | yes | yes | `instance` | Studio |
| `email` | yes | – | yes | yes | `instance` | by key |
| `sessions` | yes | – | yes | yes | `instance` | Studio |
| `signin` | yes | – | yes | yes | `instance` | Studio |
| `logging` | yes | – | – | yes | `instance` | agent |
| `backups` | yes | – | – | – | `instance` | agent |
| `modules` | yes | yes | – | – | `instance` | approval |
| `plugins` | yes | yes | – | – | `plugins.config` | approval |
| `geocode` | yes | – | yes | – | `instance` | agent |
| `embeds` | yes | yes | yes | – | `instance` | Studio |
| `clientDetails` | yes | – | yes | yes | `instance` | agent |
| `searchEngines` | yes | – | yes | – | `instance` | agent |
| `security` | yes | – | yes | – | `instance` | Studio |
| `notificationPauses` | yes | – | – | – | `instance` | agent |
| `twoFactor` | yes | – | yes | yes | `instance` | Studio |

The value of each project section:

- **`project`**: `{ name?, settings? }`. `settings` holds `timeZone`, `preview { url, secret, origins }`, `exposeSchema`, `defaultDataset`, `media`, `cache` and `history`. `name`, `settings.brand` and `settings.preview.secret` are Studio only; the other keys are agent work.
- **`sites`**: `{ sites: [{ id, name, url, previewUrl?, i18n?: { languages?, defaultLanguage?, routing?, frontPage? } }], assign? }`, the whole list. `i18n.languages` is the subset of the project's languages a site serves; `routing` and `frontPage` override the project's for the site. A change to a site's `url` or `i18n` returns `urlImpact`; `path_conflict` and removing a site in use (`site_in_use`) need `force: true`.
  - `assign: { sites: ["main"], types?: { "<type>": ["main", "blog"] } }` gives the documents that are on no site to these sites first, so a second site takes nothing from the first ([Add a second website](../../guides/multisite.md#add-a-second-website)). A dry run returns `unassigned` with their number per type.
- **`i18n`**: `{ i18n: { languages: [{ id, tag, title, enabled }], defaultLanguage, fallbacks?, routing, permalinks, frontPage?, pathnames? } }`. Languages, the default language and fallback chains are set here and nowhere else: project settings have no `locales`, `defaultLocale` or `fallbacks` keys.
  - The top-level keys you send replace the current ones, so send whole objects, for example all of `permalinks`. `languages` is the whole list.
  - **Always dry-run an `i18n` change first.** It returns `urlImpact { changed, removed, added, conflicts }`.
  - Changed URLs answer with `308` redirects.
  - `path_conflict` and `locale_in_use` need `force: true`.
- **`redirects`**: `{ auto, autoStatus }`, where `autoStatus` is `301` or `308`.
- **`twoFactor`** (every scope): two-factor authentication required by policy, as [`GET` and `PATCH …/two-factor`](../http-api/accounts.md#two-factor-policies). The value is `{ required, roles?, graceDays? }`; `roles: null` is everyone. Reading returns the policy, `counts` and the `people` without 2FA. Changing the policy and sending reminders are Studio only.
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
- **`approvals`** (every scope): the [approval rules](../../guides/approvals.md#approval-rules) of the level, as [`GET …/approval-rules`](../http-api/collaboration.md#approval-rules): `{ rules }`, with `inherited`, the rules of the levels above and their `state`. A project's also has `remindAfterHours`, the Needs you reminders. A review rule with `takedown: true` also holds unpublishing and deleting. Agents read them; changing them is Studio only.
- **`notificationPauses`** (every scope): pauses one part of the [notifications module](../../guides/notification-channels.md#pause-rules-digests-or-the-chat-app) here and below, as [`PUT …/notification-pauses`](../http-api/automations-and-webhooks.md#notifications-to-channels).
  - The value is one part a call: `{ part: "rules" | "digests" | "chat", paused, until? }`.
  - Reading returns each part with `own`, the pause of this level, and `effective`, the one in force.
  - A pause an upgrade left (`reason: "upgrade"`) ends only with a person's approval. This section answers `403 approval_required` for it; send the same body with `call_api`, which waits for the person.
- **`map`**: `{ style, apiKey, attribution, origins }` ([Maps](../../guides/maps.md#change-the-map-style)).
- **`modules`**: `{ "<module>": false }` turns a module off for the project (`PATCH /v1/projects/:pid/modules`). `true` turns it on where the instance and the organization allow it, `null` removes the switch. A project never turns on a module that the instance or its organization keeps off. Reading lists each module with `enabled` and `source`, and `stored`. A change waits for a person's approval.
- **`plugins`**: `{ "<plugin>": true | false }` turns plugins on or off for the project; `null` takes the default again; `mode: "replace"` stores exactly the map. The same value as the `plugins` sections of the organization and the instance. A project never turns on a plugin the instance or its organization keeps off. `409 plugin_types_in_use` when the schema uses the types of a plugin being turned off: `force: true` turns it off anyway. Reading lists each plugin with `enabled` and `source`, and `stored`. Options are not here: `update_plugin_settings`. A change waits for a person's approval; a dry run runs at once.
- **`activity`**: `{ archiveEnabled, archiveMonths, categories, agentReads }`. `retentionDays` is shown here and set in `retention`.
- **`embeds`**: `{ metaToken }` sets the Meta app token of Instagram and Facebook embeds. `null` removes it. Reading shows which token is used, never the token. Studio only.
- **`translation`**: `{ defaultProvider }`: `"llm"` (the server's AI), `"agent"` or `null` (automatic: AI when the project can use it, else the agent).
- **`analytics`**: `{ enabled, sampleRate, ip, logParams, logReads, logAgents, slowQueryMs, alerts }`. `retentionDays` is shown here and set in `retention`.
- **`email`**: provider, sender and credentials (write-only), and the branding of emails. These keys are Studio only. Reading shows which credentials are set, never their values.
- **`ai`**: `{ enabled, models, budget, connection, roles, knowledge, privateMedia, logRetentionDays }` ([AI](ai.md#ai)). `enabled`, `models`, `budget` and `roles` are Studio only. Always dry-run first.
- **`ai`** (scope `organization`, administrators): the organization's AI connections, shaped as the instance section, with `projects` (whose connection each project uses). Reading only: changing them is Studio only ([Connections of an organization](../../guides/ai/projects.md#connections-of-an-organization)).
- **`ai.personas`**: `{ personas?, enabled?, default? }`, the AI assistant's personas ([Personas](../http-api/ai.md#personas)): this level's own personas (the list replaces), `{ "<persona>": false }` to switch one off here (`null` inherits), and the default. Reading returns every persona here, the default and what the level stores. The same value in scope `organization` and `instance`. Studio only at every scope.
- **`backups`**: `{ enabled, reason? }`, the project's backups switch. Instance admins only ([Server backups](instance.md#server-backups)).
- **`feeds`**: the website's RSS, Atom and JSON feeds ([Feeds](../../guides/feeds.md)). The value takes `types` (`{ "<type>": { enabled, limit, fullContent, title, description } }`), `formats`, `limit`, `fullContent`, `title`, `description`, `siteFeed`, `terms`, `authors`, `hub`, `servedFrom` and `sites` (per-site overrides; the list replaces). `null` clears a key.
  - Reading also returns `types` (each with `enabled`, `source`, `unavailable` and `reason`), `sites` (each site's feed URLs per format) and `websub` (pings sent and failed).
  - Switching on a type the schema locks is `409 feed_locked`, a private type `409 feed_private_type`, a type without a permalink `409 feed_no_urls`. Dry-run with `dryRun: true`.
  - `custom` holds the [custom feeds](../../guides/feeds.md#custom-feeds): `{ "<name>": { type, fields: [{ name, path | value, html? }], formats, title, description, limit, enabled, xml, csv } }`, and `sites[].custom` per site. A feed of the schema (`options.customFeeds`) takes only `enabled`, `title`, `description`, `limit` and `formats`.
  - A dry run returns `customPreview` (the first 5 items of each custom feed in the change, as JSON items and as each format's body). An unknown path is `400 invalid_feed_settings`: the hint lists the type's paths. Reading returns `customFeeds` (every feed with its URLs, every type with its paths).
- **`clientDetails`**: `{ forms?, security?, ip?, retentionDays? }`, what [client details](../../guides/client-details.md) records for the project: the areas (`true` or `false`; off by default at the server, and only the server turns one on), the IP mode (`"truncated"`, `"hashed"` or `"none"`, never the full address; every log follows it) and the retention in days (1–3650). `null` takes the organization's or the server's value again. More than the server allows is `400 invalid_client_details` (`details.field`, `details.max`). An area `true` or `null` waits for a person's approval; `false` does not. Hashed: the logs get a new hash each day, form submissions keep the same hash within the project. Reading returns `settings`, `effective`, `cap` (`forms`, `security`, `ip`, `retentionDays`), `defaults` and `geoip { database, trustedProxy }`.
- **`cors`**: `{ origins: [{ origin, allowCredentials? }] }`, the browser origins allowed to call the API (`"*"` for any). `merge` adds the origins sent and updates their `allowCredentials`; `replace` makes the list exactly the one sent. `dryRun: true` answers `{ add, remove }`. Same data as `GET /v1/projects/:pid/cors`; admins only. A change waits for a person's approval; a dry run runs at once.

The value of each organization section:

- **`email`**: the organization's email transport ([Organizations](instance.md#organizations)). The transport, its credentials, the sender and the branding are Studio only.
- **`activity`**: `{ retentionDays, archiveEnabled, archiveMonths, categories }`, within the instance limits.
- **`modules`**: `{ "<module>": false }` turns a module off for the organization's projects. `true` or `null` removes the entry, so the organization follows the server again. An organization cannot turn on a module the server keeps off; such a value is accepted and changes nothing. Reading returns `modules` (every module with `enabled` and `source`) and `stored`. A change waits for a person's approval.
- **`ai.personas`**: the organization's personas, the same value as the project section; an organization only switches personas off. Studio only.
- **`clientDetails`**: the client details settings for the organization's projects, the same value as the project section, within the server's cap.
- **`plugins`**: `{ "<plugin>": false }` turns a plugin off for the organization's projects, with the same rules. Reading returns `stored`. Same as [`PATCH /v1/organizations/:oid/plugins`](../http-api/organizations.md#organizations). A change waits for a person's approval.
- **`sso`**: the [single sign-on](../../guides/single-sign-on.md) of the organization: the provider, the domains, the last test and what is missing, never the client secret. Reading is for administrators' agents. Studio only.

The value of each instance section:

- **`ai`**: the server's LLM ([Storage, email and AI](instance.md#storage-email-and-ai)). Studio only.
- **`ai.personas`**: the server's personas (every project and the assistant outside projects), the same value as the project section. Studio only.
- **`email`**: the server's email transport ([Storage, email and AI](instance.md#storage-email-and-ai)). The transport, its credentials, the sender and the branding are Studio only.
- **`sessions`**: `{ idleMinutes?, rememberDays?, maxDays?, stepUpMinutes? }`, how long Studio sign-ins last. Studio only.
- **`signin`**: `{ methods: { password?, magic_link? } }`: which [sign-in methods](../../guides/sign-in-methods.md) are on. Studio only.
- **`sso`**: the [single sign-on](../../guides/single-sign-on.md) of every organization, and what a sign-in with it opens. Studio only.
- **`logging`**: `{ activity?, limits? }`. `limits` are the [logging limits](../../guides/activity.md#limits), with `analytics.maxLogGb` for the size of the request logs. A lower size deletes the oldest requests.
- **`backups`**: the server backup settings only ([Server backups](instance.md#server-backups)); the status (runs, targets, space, warnings) is `get_server_backups`.
- **`modules`**: `{ "<module>": true | false }` changes those modules, and `null` puts one back to its default. `mode: "replace"` stores exactly the given map ([Modules and plugins](instance.md#modules-and-plugins)).
- **`geocode`**: `{ enabled?, url? }`, the address search of map fields ([Maps: address search](../../guides/maps.md#address-search)). `enabled: false` turns it off; `url` is a Nominatim-compatible search URL, `null` the public OpenStreetMap Nominatim.
- **`embeds`**: `{ metaToken }`, the default Meta app token of every project. Studio only.
- **`searchEngines`**: `{ hideMedia? }`, what search engines may index ([Security: Search engines](../../self-hosting/security.md#search-engines)). The administration (Studio, APIs, MCP, sign-in) is always `noindex` and disallowed in `robots.txt`; public files are always `noindex`. `hideMedia: true` adds `noindex` to images, thumbnails and share cards, which stay crawlable for link previews. Reading also returns `paths` (what each kind of path answers) and `robotsTxt`.
- **`clientDetails`**: the server's client details settings, the same value as the project section. Its `ip` and `retentionDays` are the most any organization or project may choose. Needs `confirm: true`.
- **`security`**: `{ retentionDays?, reverseDns?, traffic?, alerts?, alertMinutes?, alertServerFailures?, alertAccountFailures? }`, the [security log](../../self-hosting/security.md#sign-ins-and-live-traffic) (sign-ins and live traffic) and its [alert on failed sign-ins](../../self-hosting/security.md#alert-on-failed-sign-ins). Studio only.

### Brand images

The brand (the display name and the images) is Studio only: the section `brand` answers agents `403 studio_only`, and a person sets it in the Studio ([Branding](../../guides/branding.md), [Agent boundaries](../permissions.md#agent-boundaries)). Reading the section returns the whole brand: `name`, `logo`, `logoDark`, `mark` and `effective`, the brand after the fallback to the organization.
