# Project settings

Everything under **Settings** in the Studio, from an agent: the project's name and defaults, its optional modules, the websites it serves and their previews, languages and URLs, the Structure, the API access of websites (CORS, webhooks) and the house rules for agents. Settings reference: [Configuration: project settings](../../../docs/reference/configuration.md#project-settings); HTTP: [Settings, one rule](../../../docs/reference/http-api/projects.md#settings-one-rule).

## One model for every section

- `get_settings` without `section` returns every section you may read; with `section` one of them. Secrets (preview secret, provider keys) are never returned.
- Some sections are [Studio only](../../../docs/reference/permissions.md#agent-boundaries) (`brand`, the project's `name`, AI providers and who may use AI, email credentials and branding, `ai.personas`, `twoFactor`, `approvals`, `embeds`): `update_settings` answers `403 studio_only`; tell the user what to change and give them `details.url`. `modules`, `plugins` and `cors` always wait for a person's approval in the Inbox (a dry run runs at once).
- `update_settings { section, value }` changes one section and needs `admin`; your agent policy judges it by the section's group (`email.manage` for email, `analytics`, `settings` for the rest). The rule is the same everywhere: mode `merge` (the default) changes only the keys you send, nested objects merge, `null` clears a key, arrays and lists replace (send the whole `sites` list, or the whole `languages` list of `i18n`). `mode: "replace"` sets the whole section where it allows it.
- `dryRun: true` previews the sections `sites`, `i18n`, `translation`, `ai` and `embeds`; on other sections it answers `400 dry_run_unsupported` (read with `get_settings`, then send the change). `force: true` confirms removing languages or sites that are in use; ask first.
- Sections of the project: `project`, `sites`, `i18n` (languages and URLs), `redirects`, `history`, `map` (the Studio's map style), `modules`, `activity` (what the activity log records and keeps: [backups-and-storage](backups-and-storage.md#activity-log)), `embeds`, `email`, `backups`, and while their module is on `translation`, `analytics`, `ai` and `notificationPauses` (every scope: pause rules, digests or the chat app). The firewall is Studio only ([firewall](firewall.md)). `scope: "organization"` and `scope: "instance"` reach the organization's and the server's settings; `get_settings { about: true }` returns each section's keys. An unknown or switched-off section answers `400 unknown_section` with the list.

| Studio | Section or tool |
|---|---|
| Settings › General | `update_settings` section `project` (`settings.defaultDataset`, `timeZone`; no control in the Studio: `cache` and `history.groupWindowMinutes`); archive with `set_project_archived` |
| Settings › Media | section `project` (`settings.media`), the keys below |
| Settings › Websites | sections `sites` and `project` (`settings.preview`); `get_project_context.sites`, the preview check |
| Settings › Languages & URLs | sections `i18n`, `redirects` (the server skill `separe-i18n`) |
| Settings › Media › Embeds and maps | section `map`: `style` (a MapLibre style URL; `{key}` is replaced with `apiKey`), `apiKey` (sent to browsers, so restrict it at the provider), `attribution`, `origins`; `null` clears a key, `{ "map": null }` under section `project` resets to OpenFreeMap ([Maps](../../../docs/guides/maps.md#change-the-map-style)) |
| Settings › Structure | `get_structure`, `update_structure` (`reset: true` for the default); types pinned to the top of Content for everyone: section `project`, `settings.content.pinned` (type names, at most 10, the list replaces the old one) |
| Settings › Members | [people-and-roles](people-and-roles.md) |
| Settings › API (tokens, agents, CORS origins, webhooks) | **Public API description** on Connections: section `project` (`settings.exposeSchema`); [tokens-and-agents](tokens-and-agents.md) (tokens are Studio only); CORS and webhooks below (they wait for approval) |
| Settings › Email | [email](email.md) |
| Settings › Modules & plugins | [modules-and-plugins](modules-and-plugins.md) |
| Settings › Data (datasets, backups, export and import, promote) | [backups-and-storage](backups-and-storage.md); datasets below |
| Analytics (the sidebar's Insights section) and Settings › Firewall | [analytics](analytics.md), [firewall](firewall.md) |

## General

`update_settings { section: "project", value: { settings } }`. The project's name is Studio only. The keys under `settings`:

| Key | What it does |
|---|---|
| `defaultDataset` | The dataset MCP tools, `llms.txt` and the Studio use when none is given. Must name an existing dataset and cannot be cleared; `PATCH …/datasets/<name> { "default": true }` is the dedicated route. |
| `exposeSchema` | `true` serves `/p/<project>/v1/llms.txt` and `schema.json` without a token. Content still needs a public dataset. |
| `media` | Settings › Media ([Media settings](../../../docs/guides/images-and-media.md#media-settings)): `metadata` (`strip` default; `keepCredit`; `keep` stores files byte for byte, GPS included, because originals are public), `creditFromMetadata` (default on), `maxImageMb` / `maxFileMb` (below the server limits), `newFiles` (`public` default; `private` makes later uploads private, [Private files](../../../docs/guides/images-and-media/private-files.md#new-files-are-private)), `altText` (`optional`, `warn` default, `required` blocks publishing), `inlinePdf` (off: PDFs from other sites download), `delivery { optimize, maxDimension 2560, quality 80 }`, `upload { resize, maxDimension 4096 }`. |
| `cache` | `maxAge`, `sMaxAge`, `staleWhileRevalidate` (seconds) for anonymous reads, `query` and `ttl` for the result cache, `purge` for a CDN. Secret values are `env:NAME` references ([Performance and caching](../../../docs/self-hosting/performance-and-caching.md#configuration)). |
| `history` | Revision history: `retention`, `days`, `keepLast` (read only here: change them in the `retention` section) and `groupWindowMinutes` (see [backups-and-storage](backups-and-storage.md)). |
| `timeZone` | IANA name such as `Europe/Bratislava` (UTC without one): the zone of the calendar, reminders, digests, forms, formulas and preview pages. |

Change only what the user asked for, and say what the default was.

Sections with their own route are refused here (`400 bad_request`, the call is in `hint`): sites (section `sites`), languages (section `i18n`), modules (section `modules`), plugins (section `plugins`, options with `update_plugin_settings`), AI (section `ai`), forms (`update_form`) and the schema owner (`set_schema_owner`).

### Brand

A project and its organization each have a brand: a display name, a logo, a logo for dark backgrounds and a square mark. It shows in the switchers and project lists, the project sidebar and dashboard, the invitation page, the browser tab and the project's emails; the Studio's colours and the sign-in page never change ([Branding](../../../docs/guides/branding.md)).

`get_settings { section: "brand" }` returns the parts and `effective`, with `from` saying which come from the organization. A project without its own parts shows its organization's. Changing the brand (the name and the images) is Studio only: Settings › General for the project, the organization's Settings › General for the organization. Tell the user which image goes in which slot (`logo`, `logoDark`, `mark`): the mark is square and at least 64 px, a logo at least 32 px high, every image SVG, PNG, JPEG or WebP up to 1 MB.

### Modules of the project

Larger areas of Separe's core are modules; the list, with which are on by default, is in [modules-and-plugins](modules-and-plugins.md#modules). Email providers, Presentation, server backups, the publishing calendar, type locks and preview links are core, not modules ([Not modules](modules-and-plugins.md#modules); an instance admin turns one project's backups off with `update_settings`, section `backups`). Turning `ai` off for a project removes its AI settings, assistant, ✨ actions and AI tools; turning `forms` off stops the website's forms (intake `404 module_disabled`) and hides Submissions, while submissions stay readable in Content. `get_project_context` lists each with `enabled` and `source` (`default`, `instance`, `organization`, `project`). A project can only turn **off** what the instance and its organization allow: `update_settings { section: "modules", value: { analytics: false } }`; `true` or `null` turns it back on. Every change of the section waits for a person's approval in the Inbox. Turning a module on for the instance is an instance admin's decision ([modules-and-plugins](modules-and-plugins.md)). A module's routes answer `404 module_disabled` while it is off. Guide: [Optional modules](../../../docs/self-hosting/modules.md#turn-modules-on-or-off).

### Archive (retire a project)

Archive instead of deleting; deleting a project is Studio only, and it can be restored there for 90 days. `set_project_archived` with `archived: true` and `dryRun: true`, show the user the `effects`, then `confirm: true`. The project becomes read-only (every write returns `project_archived`), disappears from project lists, and keeps serving reads and the delivery API, so a website still pointing at it keeps working; its forms stop accepting submissions. Take a `create_snapshot` first if the user wants a copy. `set_project_archived` with `archived: false` brings it back; when a write fails with `project_archived`, tell the user and unarchive only when they ask. Details: [Archiving a project](../../../docs/guides/access-control.md#archiving-a-project).

## Websites and preview

A project serves one or more websites. Settings › Websites connects each: its address, draft previews and its read access.

1. **Sites**: `get_settings { section: "sites" }` shows them with their languages and routing (`get_schema` the site-scoped types). Change them with `update_settings { section: "sites", value: { sites: [{ id, name, url, previewUrl?, i18n?: { languages?, defaultLanguage? } }] }, dryRun: true }` (the list replaces the stored one; removing a site in use needs `force`). A site's `i18n.languages` is the subset of the project's languages it serves; the project's own languages are section `i18n`, the only place they are stored. Guide: [Multisite](../../../docs/guides/multisite.md).
2. **Draft preview**: `update_settings { section: "project", value: { settings: { preview: { url: "https://www.example.com/api/draft-mode/enable?redirect={path}", origins: ["https://preview.example.com"] } } } }`. A site's own `previewUrl` wins over the project's. The URL template takes `{path}`, `{id}`, `{type}`, `{slug}`, `{lang}` and `{site}`; never put a secret into it. The preview `secret` is Studio only: a person sets it in Settings › Websites and copies it into the site's `SEPARE_PREVIEW_SECRET`.
3. **Check it**: the MCP tool check_preview, or `call_api` `POST /p/<project>/v1/preview/<dataset>/check`, calls each site's draft-mode route from the server and reports per site `ok`, `invalid_secret` (the site's secret differs), `not_found`, `method_not_allowed`, `unreachable`, `blocked`, `no_preview_url` or `no_secret`, each with a hint. `get_document_urls` (`id`, `preview: true`) lists a document's live and preview URLs. Guide: [Check the preview connection](../../../docs/guides/visual-editing.md#check-the-preview-connection).
4. **Read token** for the site: a person creates it in Settings › API › Tokens with the `viewer` role ([tokens-and-agents](tokens-and-agents.md)).

### CORS origins

Only needed when a browser calls Separe directly (live content, client-side queries, forms posted from the browser). Every change waits for a person's approval in the Inbox. `call_api` on `/v1/projects/<project>/cors`: `GET`, `POST` with `{ "origin": "https://example.com" }` (`allowCredentials` only when the browser must send a token), `DELETE …/cors/<id>` with `confirm: true`. Guide: [Access control: CORS](../../../docs/guides/access-control/tokens.md#cors).

### Webhooks

`call_api` on `/v1/projects/<project>/hooks` ([Webhooks](../../../docs/guides/webhooks.md)). Every write waits for a person's approval in the Inbox (`status: "approval_required"`); tell the user.

- Create: `POST …/hooks` with `url`, `events` (`published`, `unpublished`, `deleted`, …), `filter` and `projection`. Filters can fire only on relevant changes with `delta::changedAny(slug)`, `delta::operation()` and `before()`/`after()` ([Filter on what changed](../../../docs/guides/webhooks.md#filter-on-what-changed)). The usual revalidation webhook: events `published`, `unpublished`, `deleted`, projection `{_id, _type, "slug": slug.current}`.
- Deploy hooks (rebuild a static site): `POST …/hooks` with `preset` (`vercel`, `netlify`, `cloudflare-pages` with `url`; `github-dispatch` with `repo` and `token`). The preset sets the deploy events and `debounceSeconds: 30`, so a burst of publishes is one build; fields you send win ([Deploy hooks](../../../docs/guides/webhooks.md#rebuild-the-website-deploy-hooks)). Prefer that the user pastes a GitHub token in the Studio dialog rather than in chat.
- `debounceSeconds` (0 to 3600) on any webhook folds the changes of that many seconds into one delivery with the last change's body. Not for revalidation by document.
- Change one: `PATCH …/hooks/<id>` with only the fields to change (`name`, `url`, `events`, `filter`, `projection`, `headers`, `includePrivate`, `debounceSeconds`, `enabled`). `includePrivate: true` sends private types (form submissions, leads) too: only for a receiver the user controls.
- Headers (an `Authorization` for the receiver, at most 20) are write-only: reads list only their names. A `PATCH` merges them: a string sets one, `null` removes one, `"headers": null` removes all. Never ask for the value in chat when the user can enter it in the Studio ([Fields](../../../docs/reference/webhooks.md#fields)).
- Test and debug: `POST …/hooks/<id>/test` (must return 200 from the site), `GET …/hooks/<id>/deliveries` (`lastResponse` is the start of the receiver's answer), `POST …/hooks/deliveries/<id>/retry` (also sends a waiting delivery now). `GET …/hooks/deliveries` lists the deliveries of every webhook (`webhookName`, `nextAttemptAt`): use it for "did the site rebuild?". A disabled webhook's deliveries wait until it is enabled again.
- The signing secret is returned only when you create the webhook or rotate it (`POST …/hooks/<id>/secret`, `confirm: true`); lists show `secretHint`, its last four characters. Hand it to the user for the receiver (`SEPARE_WEBHOOK_SECRET`). If they lost it, rotate it and have them update the receiver.

### Datasets

`call_api` `GET /v1/projects/<project>/datasets` lists them. `get_dataset` (`dataset?`) answers "what is in this dataset and what can I do with it": documents per type, drafts and versions in releases, assets and bytes, revisions and retention, the last write and who made it, requests of the last 7 days, the API URLs and a client snippet, who can reach it (tokens, roles, CORS, webhooks for admins) and `operations`, each with its route, MCP tool, permission and `allowed`/`reason` for you. Create a dataset with `update_dataset { create: "<name>", visibility: "private" }` (or `public`); change one with `update_dataset { dataset, visibility?, default: true? }` (`dryRun: true` reports the change first). A private dataset needs a token for every read; making a public dataset private breaks websites that read without a token, so say so before you change it. Each operation has its tool: `copy_dataset`, `promote_dataset` (it waits for a person's approval; its dry run runs at once), `export_dataset`. Deleting a dataset and pruning revisions are Studio only (Settings › Data). `update_dataset { dataset, frozen: true, note }` makes a dataset read-only for everyone (a content freeze; every write answers `409 dataset_frozen`), `frozen: false` lifts it, also when a promote, restore or migration froze it and stopped (`get_dataset` shows `dataset.frozen` with `operation.expiresAt`; such a freeze also ends by itself). Freeze only when the user asks. Moving content between datasets, exports and imports: [backups-and-storage](backups-and-storage.md). Guide: [Datasets](../../../docs/guides/datasets.md).

## Languages and URLs

Languages, URL strategy and permalinks (`i18n`) and automatic redirects (`redirects`, `{ auto, autoStatus }`) are settings too, but changing them affects every URL of the site: follow the server skill `separe-i18n` (always `dryRun: true` first and show `urlImpact`).

## Structure

The Structure is the editors' navigation in Content (like Sanity's Structure Builder). Guide: [Structure](../../../docs/guides/structure.md).

- `get_structure` returns the tree, its `problems` (items pointing at types that no longer exist), its `coverage` (document types it reaches, and the ones editors cannot open from Content) and who last deployed it (`updatedBy`, `updatedVia`). With `path` it resolves that pane as an editor sees it; each row carries `source`, the JSON path of the item behind it (e.g. `items[2].children[0]`).
- The Structure has the same owner as the schema. While code owns it, `update_structure` answers `409 schema_managed_in_code`: a coding agent writes `defineStructure(...)` as `structure` in `separe.config.ts` and runs `npx separe schema deploy` (the client skill `separe-best-practices`, reference `structure`).
- On a live schema: `update_structure` with the whole tree (it replaces it). Item kinds: `group`, `type`, `list`, `document` (singletons), `dynamic`, `divider`, `link`, `tool`, `documentTypes` ([Item kinds](../../../docs/guides/structure.md#item-kinds)).
- `update_structure` with `reset: true` (`dryRun: true`, then `confirm: true`) goes back to one list per type; `repair: true` also resets a code-owned Structure with problems until the next deploy.

## Instructions

House rules, brand voice and how to work here are **instructions**: every AI surface of Separe gets them (the Studio assistant, AI actions, automation steps, translation, plugins) and so do agents over MCP (`get_project_context`, the server instructions, `separe://<project>/instructions`). Writing them is Studio only (Settings › AI › Instructions); agents read them and propose new ones. Guide: [Instructions and AI actions](../../../docs/guides/ai-instructions.md). Tools in the toolset `ai`:

1. **Read first**: `list_ai_instructions` (the project's own ones and what it inherits from the server and its organization, each with its `state`), `preview_ai_prompt { surface }` for what a model receives, part by part. `builtIn` in the list is Separe's own **Write like a person** (on by default; the switch is Studio only): do not repeat its rules (no empty openings, no inflated words, nothing made up) in the project's instructions. `list_ai_instructions { templates: true }` returns ready-made texts (tone of voice, SEO, product texts, translation, …) to start from.
2. **Draft with the user**: write the text and its settings, then give the user the Studio link (`details.url` of a `403 studio_only` answer). `activation`: `always` (default), `auto` (with `appliesTo.types`, `fields` or `locales`), `on_request` (with a `description`: agents read the body with `list_ai_instructions { slug }`). `level`: `project` (default), `dataset`, `agent` (`agent: "actions"` for every AI action, or a custom agent; the Studio assistant takes none: `appliesTo: { surfaces: ["assistant"] }`, or a persona, below), `organization` or `instance`. `replaces: "<slug>"` replaces an inherited one. Or propose it with `propose_instruction` (step 3): a person accepts it with a click.

```json
{ "slug": "house-rules", "title": "House rules", "body": "Write in British English. Never publish; leave drafts for review. Product names stay in English." }
```

Read the current text first and keep what the user did not ask to change. Short, concrete rules work best. The always-on text of a prompt stays under 24,000 characters (`ai_instructions_too_large`): suggest `on_request` for reference material. Every save is a version: `list_ai_instructions { id, versions: true }`. Instructions advise a model; permissions and approvals enforce.

### Personas of the assistant

A persona sets how the Studio assistant answers (Separe, the default; Short; Detailed; Technical; and the project's own); people pick one in the chat. It never changes what the assistant may do. Guide: [Personas](../../../docs/guides/ai-assistant.md#personas).

- **Read**: `get_project_context` lists `personas { default, list }`; `get_settings { section: "ai.personas" }` adds what this level stores.
- **Change**: Studio only (Settings › AI › Personas). Describe the persona (name, description, effort, toolsets, starters) and give the user `details.url`.
- **Shape how one answers**: an instruction limited to it (`appliesTo: { personas: ["<id>"] }`). The persona's own text (**How it answers** in the Studio) is the always-on instruction with the slug `persona-<id>` at the persona's level; suggest changing that one instead of adding a second.

3. **Proposed instructions** (memory: only what a person accepts): agents propose a note with `propose_instruction { title, body, reason, level? }`; it waits as `pending` and is in no prompt. In the Studio's assistant the same tool only offers a "Remember this?" card that the person saves with a click (their role decides where; an instruction saved that way has `proposal.reason: "Saved from a chat"` and its `threadId`). `list_ai_instructions { status: "pending" }` lists them. Accepting and rejecting are a person's steps in the Studio (Settings › AI › Instructions › Proposed), so tell the user. Proposals with personal data or links to outside sites are refused (`422 ai_proposal_personal_data`, `ai_proposal_unknown_host`). Guide: [Proposed instructions](../../../docs/guides/ai-instructions.md#proposed-instructions).
4. **Expiry and use**: `expiresAt` on an instruction (a date; null for never) takes it out of every prompt after that day. `lastUsedAt` in `list_ai_instructions` shows when it was last in a prompt: suggest that a person deletes always-on ones nobody used for months.
5. **A person's preferences** (level `user`) are theirs: with their personal credential, `list_my_ai_preferences` reads them and `delete_my_ai_preference` deletes one when they ask. To add one, propose it with `propose_instruction { level: "user" }`; they accept it in Account › AI.

## New project or site

1. `create_project` ([organizations](organizations.md)). The project starts empty; there are no predefined website types. Tell the user what you will create first, or work in an existing project. An OAuth connection needs **All my projects** and the `admin` scope for it: without `admin` the call answers `403 insufficient_scope`, and the consent screen opens again with **Manage the project** ticked under **Custom**; the person confirms it (Claude Code: `/mcp`, authenticate again). The new connection replaces the earlier one. Schema changes need `schema:write` the same way.
2. Languages, URLs and permalinks: section `i18n` (`dryRun: true` first; server skill `separe-i18n`). Sites: section `sites`; with a second site send `assign: { sites: ["<first site id>"] }`, or the existing documents are on no website.
3. House rules: an instruction (above), proposed with `propose_instruction` or added by a person.
4. Schema: model what the website needs, one type per kind of page or entry. A new project starts **live** (edited in the Studio or with `upsert_type`). With the site repository at hand, a coding agent writes `defineType` code in `separe.config.ts` and runs `npx separe schema diff` and `npx separe schema deploy` (client skills `separe-content-modeling` and `separe-best-practices`); the first deploy makes the code the owner, without `--takeover` while nothing was modeled live. Without a repository, and after the user agrees: [live-schema-and-forms](live-schema-and-forms.md).
5. Website access: a read token, the site's origin in CORS (only if the browser queries Separe), a revalidation webhook and its test, the preview URL (above).
6. Forms: `defineForm` in the site's schema (client skill `separe-best-practices`, reference `forms`), or [live-schema-and-forms](live-schema-and-forms.md) without a repository.
7. What is left: `get_project_context` returns `setup` (content model, first publish, website, team, forms, email, backups, agent), each item with `done`, the Studio path and the MCP `tools` that fix it. Suggest the next open item.

## Settings as a file

`call_api` `GET /v1/projects/<project>/settings-file` returns the project's setup as one file: settings (sites, languages, modules, media, cache, preview, …), plugin project options, custom roles, webhooks, form settings (`forms`, by form type), AI settings (`ai`, custom roles by name), data retention (`retention`), the shared saved views of each dataset (`views`) and the notification channels and rules (`notifications`, by name; a channel's secret only as an `env:` reference), never a secret (no secret settings, plugin secrets, webhook secrets, headers, URLs or AI provider keys). Personal views and saved activity or analytics filters stay their owner's. To copy a setup to another project (an agency reusing one client's setup), call `import_project_settings { file, dryRun: true }` on the other project: it lists `changes`, or refuses the whole file with `422 invalid_settings_file` and every problem (unknown keys, secrets, missing plugins or datasets, a new webhook without its `url`). Show the changes, then call again with `dryRun: false` and `confirm: true`: the call always waits for a person's approval in the Inbox. It merges (keys left out stay, `null` clears one) and never deletes a plugin, role, webhook, form setting or view. A form must exist in the target already (its fields are schema), a section of a module that is off is refused (`module_disabled`), and `ai.enabled`, `ai.models`, `ai.budget` and `retention.ai` need an instance admin. Guide: [Project settings as code](../../../docs/guides/settings-as-code.md).
