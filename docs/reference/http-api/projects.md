---
updated: 2026-12-31
---

# HTTP API: projects, members and tokens

Projects and their settings, members and invitations, API tokens, custom MCP servers, instance tokens, CORS origins and user profiles.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Projects](#projects)
- [Deleted projects](#deleted-projects)
- [Members](#members)
- [Tokens](#tokens)
- [MCP servers](#mcp-servers)
- [Instance tokens](#instance-tokens)
- [CORS origins](#cors-origins)
- [Profiles](#profiles)

## Projects

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/projects?archived=&include=status&organizationId=` | S, T, O | – | Your projects with your role, each with `organizationId` and `organization: { id, name, slug, suspended? }`. |
| POST | `/v1/projects` | S, O | organization `administrator` or `developer`, an organization token, or an instance admin | `{ name, dataset?, organizationId? }`. |
| GET | `/v1/projects/:projectId/onboarding` | S, T | `content:read` | The [Getting started checklist](../../guides/projects.md#getting-started-checklist), computed from the project's state. |
| PUT | `/v1/projects/:projectId/onboarding` | S, T | `content:read` | `{ dismissed: true \| false }`: hide or show the checklist for the signed-in user (a personal agent token acts for its user). |
| GET | `/v1/projects/:projectId` | S, T, O | `content:read` | `{ project, role, customRole, permissions, datasets, organization, organizationRole, scope, modules, mediaLimits, api, brand }`. |
| PATCH | `/v1/projects/:projectId` | S, T | `admin` | `{ name?, settings?, force?, dryRun? }` (`force` and `dryRun` also as query parameters). |
| DELETE | `/v1/projects/:projectId?confirm=<projectId>` | S | `owner` or `admin` role, administrator of the project's organization, or an instance admin; a person, never an agent or token (`403 studio_only`) | [Deletes the project](#deleted-projects): it can be restored for 90 days. |
| POST | `/v1/projects/:projectId/archive` | S, T | `admin` | `{ archived?: true (default) \| false, dryRun? }` → `{ dryRun, changed, project: { id, name, archivedAt, archivedBy }, effects }`. `archived: false` makes it writable and listed again; `changed: false` when nothing changes. |

- **GET `/v1/projects?archived=&include=status&organizationId=`**:
  - Administrators of an organization see every project of it, with role `admin`.
  - An organization token sees every project of its organization. A project token sees its own project.
  - `organizationId` keeps one organization's projects.
  - Archived projects are left out unless `archived=include` (all) or `archived=only`. `archivedCount` counts the hidden ones.
  - Each project has `brand`: its [brand](#brand) after the fallback to its organization (`{ name, logo, logoDark, mark }`), or `null`.
  - `include=status` adds `status: { done, total, next, health?, members? }` per project. `next` is the next [Getting started](../../guides/projects.md#projects-home) step the caller can do. `health` (project admins) lists failing email, webhooks or backups. `members` (project admins) is the number of the project's members.
- **POST `/v1/projects`**: creates a new, empty project with one public dataset (`dataset`, default `production`) in the [organization](organizations.md#organizations) `organizationId`. Its schema starts edited live (owner `live`); the first `schema/deploy` from code takes it over. MCP: `create_project`. See [New projects](../../guides/projects.md#new-projects).
  - You become the owner. A project an organization token creates has no owner.
  - The answer is `201 { project, hint }`. `project` includes `organizationId` and `organization`.
  - Without `organizationId`, it goes into your only organization. For an instance admin, that is the only one they are a real member of, else the instance's only organization. Several organizations give `400 organization_required` (`details.organizations`), also to an instance admin who is a member of none of them. None gives `403 forbidden`.
  - The organization's `projects` quota applies (`409 quota_exceeded`). A suspended organization answers `423 organization_suspended`. Project tokens get `403 forbidden`.
  - Any other key is refused with `400 bad_request` (`details.unknown`). The hint names the route or MCP tool for it: content types (`separe schema deploy`, or `upsert_type` on a live schema), forms (`defineForm`, or `create_form`), the preview URL and languages (`update_settings`), and CORS origins, datasets and members (`call_api`).
  - Errors: `400 bad_request`, `400 invalid_dataset`.
- **GET `/v1/projects/:projectId/onboarding`**: not for anonymous requests. MCP: `get_project_context` (`setup`).

  ```text
  { projectId, items: [{ id, title, description, done, detail, href, docs, adminOnly, tools }],
    done, total, complete, dismissed, dismissedAt, next, health? }
  ```

  - `tools` lists the MCP tools that do the item.
  - `next` is the first open item the caller can do. `health` (admins) is `{ status, issues }`. `status` is `error`, `warning`, `setup` (nothing fails, but the content model or the first publish is missing) or `ok`.
  - Item ids: `content_model`, `first_publish`, `website`, `team`, `email`, `backups` and `agent`.
  - The `email` item follows the project's email settings and its last email. It carries `email`, the [delivery status](../../self-hosting/email.md#delivery-status).
- **PUT `/v1/projects/:projectId/onboarding`**: Returns the checklist. A token without a user gets `400 onboarding_needs_user`.
- **GET `/v1/projects/:projectId`**:
  - A project the caller is not in answers `404 not_found` "Project <id> not found", the same body as an unknown id, for a malformed request too. This holds for every route of the project, `/v1/projects/:projectId/…` and `/p/:projectId/…` alike ([Projects a caller cannot see](../../self-hosting/security.md#projects-a-caller-cannot-see)).
  - `role` is only there for sessions.
  - `customRole` is `{ id, name }` when the caller has a custom role.
  - `organization` is `{ id, name, slug, suspended? }`.
  - `organizationRole` is `"administrator"` when your admin access comes from your organization role (for an organization token: its role). Otherwise it is `null`.
  - `scope` is `{ datasets, types: { read, write }, writeScopes }`, the caller's [type scope](../permissions.md#type-scope), where `null` means unrestricted, and the [write scopes](../permissions.md#write-scope) that apply. With a write scope, `create` maps each type the caller can create to its start values.
  - `mediaLimits` is the server's upload limits, `{ maxImageMb, maxFileMb }` (`SEPARE_MAX_IMAGE_MB`, `SEPARE_MAX_FILE_MB`).
  - `api` is where the project API answers: `{ url, projectHost }`. `url` is `<site address>/p/<projectId>/v1`. `projectHost` is `null`, or with a base domain `{ origin, url, sdk: { apiHost, useProjectHostname: true } }` ([Project hosts](../http-api.md#project-hosts)).
  - `brand` is the project's [brand](#brand) with `effective`.
  - Only admins see `settings.preview.secret`.
- **PATCH `/v1/projects/:projectId`**: the name and the settings without a route of their own. A refused patch changes nothing. `dryRun` (body or query) returns `{ dryRun, project }` without saving. Settings deep-merge: nested objects merge key by key, `null` clears a key, arrays replace (see [Configuration](../configuration.md#project-settings)).
  - Sections with their own route answer `400 bad_request`, and the `hint` names the call:
    - `settings.sites`: `PUT /v1/projects/:projectId/sites` ([Sites and localization](sites-and-localization.md)).
    - `settings.i18n`: `PATCH /v1/projects/:projectId/i18n`.
    - `settings.modules`: `PATCH /v1/projects/:projectId/modules`, `{ "modules": { "<module>": true | false | null } }`, the body of the instance and organization routes; the answer is `{ modules, stored }`.
    - `settings.plugins`: `PATCH /v1/projects/:projectId/plugins` to switch plugins, the plugin settings pages for their options ([Plugins](schema-and-structure.md)).
    - `settings.firewall`: `PATCH /v1/projects/:projectId/firewall` ([Operations](operations.md)).
    - `settings.clientDetails`: `PATCH /v1/projects/:projectId/client-details` ([Client details](../../guides/client-details.md#api-and-mcp)).
    - `settings.ai`, `settings.forms` and `settings.schemaOwner`: their own routes too.
    - `settings.brand` takes only `{ name }`. The images have their own routes ([Brand](#brand)).
- **POST `/v1/projects/:projectId/archive`**: the project becomes read-only and is hidden from project lists. Writes answer `409 project_archived`. Reads and delivery keep working. See [Archiving a project](../../guides/access-control.md#archiving-a-project).

```bash
curl "$SEPARE/v1/projects/$PROJECT" -H "Authorization: Bearer $TOKEN"
```

```json
{
  "project": { "id": "38mtb72w", "name": "Demo site", "schemaVersion": 1, "createdAt": "…",
    "archivedAt": null, "archivedBy": null, "organizationId": "org_default",
    "settings": { "defaultDataset": "production", "cache": { "maxAge": 60 },
      "exposeSchema": false, "i18n": { "languages": [{ "id": "en", "tag": "en-US", "title": "English",
        "nativeName": "English", "enabled": true }], "defaultLanguage": "en", "…": "…" }, "sites": [ "…" ],
        "…": "…" } },
  "permissions": ["content:read"],
  "datasets": [{ "id": "dst_…", "projectId": "38mtb72w", "name": "production", "visibility": "public",
    "contentVersion": 15, "createdAt": "…" },
               { "id": "dst_…", "projectId": "38mtb72w", "name": "staging", "visibility": "private",
                 "contentVersion": 0, "createdAt": "…" }],
  "organization": { "id": "org_default", "name": "Demo organization", "slug": "demo" },
  "organizationRole": null,
  "scope": { "datasets": null, "types": { "read": null, "write": null }, "writeScopes": [] },
  "modules": [ "…" ],
  "mediaLimits": { "maxImageMb": 25, "maxFileMb": 200 },
  "api": { "url": "https://cms.example.com/p/38mtb72w/v1", "projectHost": null }
}
```

### Brand

A project's logo, dark logo, mark and display name ([Branding](../../guides/branding.md)). The display name is `settings.brand.name` (`PATCH /v1/projects/:projectId`, at most 24 characters, `null` clears it). The images:

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| PUT | `/v1/projects/:projectId/brand/:slot` | S, T | `admin` | The body is the image (SVG, PNG, JPEG or WebP, at most 1 MB). `slot` is `logo`, `logoDark` or `mark`. `?dryRun=1` checks it and stores nothing. |
| DELETE | `/v1/projects/:projectId/brand/:slot` | S, T | `admin` | Clears the slot (`changed: false` when it was empty). `?dryRun=1` too. |
| GET | `/v1/brand/:file` | public | – | A brand file. `Cache-Control: public, max-age=31536000, immutable`: a changed image has a new file name. |

- **PUT** answers `{ dryRun, changed, image: { slot, format, width, height, stored, bytes }, brand }`. **DELETE** answers `{ dryRun, changed, brand }`.
- `brand` (also in `GET /v1/projects/:projectId`):

  ```text
  { name, logo, logoDark, mark,
    effective: { name, logo, logoDark, mark, from: { name, logo, mark } } }
  ```

  - Each image is `{ url, png }` or `null`; a mark also has `icon32` and `icon180`. `png` is a PNG copy 96 px high.
  - `effective` fills what the project leaves empty with its organization's brand. `from` says where each part comes from: `project`, `organization` or `null`. The logo and the dark logo come as a pair.
- Rules: a logo is at least 32 px high and at most 4096 px on each side; a mark is square (within 5%) and at least 64 px. SVG goes through the sanitizer and needs a `viewBox`.
- Errors: `400 invalid_brand_image` (`details.rule`: `square`, `min_size`, `min_height`, `max_size`, `dimensions`, `unreadable`), `413 payload_too_large`, `415 unsupported_media_type`, `415 invalid_svg`, `404 not_found` for another slot.
- Each change is recorded as `project.brand_updated`. The brand is Studio only for agents and tokens (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)); `get_settings { section: "brand" }` reads it.

### Settings: one rule

Every settings route follows one rule: **`PATCH` changes** only the keys you send (`null` puts a key back to its default), and **`PUT` replaces** the whole section. A section has one of the two, never both.

| Section | Read | Merge (`PATCH`) | Replace (`PUT`) |
|---|---|---|---|
| Project name and settings | `GET /v1/projects/:projectId` | `/v1/projects/:projectId` | – |
| Sites | `GET …/sites` | – | `…/sites` |
| Languages and URLs | `GET …/i18n` | `…/i18n` | – |
| Automatic redirects | `GET …/redirect-settings` | `…/redirect-settings` | – |
| Modules | `GET /v1/projects/:projectId` (`modules`) | `…/modules` | – |
| Plugins (on or off) | `GET …/plugins` | `…/plugins` | – |
| Social embeds | `GET …/embed/settings` | `…/embed/settings` | – |
| Activity log | `GET …/activity/settings` | `…/activity/settings` | – |
| Revision history | `GET …/retention` (`history`) | `…/retention` (days, `historyKeepLast`); `/v1/projects/:projectId` (`settings.history.groupWindowMinutes`) | – |
| Data retention (every log's days) | `GET …/retention` | `…/retention` | – |
| Map style | `GET /v1/projects/:projectId` | `/v1/projects/:projectId` (`settings.map`) | – |
| Member emails (a person only) | `GET /v1/projects/:projectId` | `/v1/projects/:projectId` (`settings.members`) | – |
| Translation provider | `GET …/translation/settings` | `…/translation/settings` | – |
| Analytics | `GET …/analytics/settings` | `…/analytics/settings` | – |
| Email | `GET …/email` | `…/email` | – |
| Firewall | `GET …/firewall` | `…/firewall` | – |
| AI | `GET …/ai` | `…/ai` | – |
| Client details | `GET …/client-details` | `…/client-details` | – |
| Preview links (Who can share, expiry, releases) | `GET …/preview-links/settings` | `…/preview-links/settings` | – |

Paths start with `/v1/projects/:projectId`. Agents use `get_settings` and `update_settings` with the section name; see [MCP tools: settings](../mcp-tools/settings.md#settings).

### Settings file

A project's setup as one file, for review and for another project ([Project settings as code](../../guides/settings-as-code.md)).

An agent's or a token's `PUT` always waits for a person's approval in the project's Inbox (`202` with the held request; MCP `import_project_settings`). A dry run runs at once.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/settings-file` | `admin` | The file: `{ format: "separe-project-settings", version: 1, project: { id, name }, settings, plugins, roles, webhooks, forms?, ai?, retention, views }`, keys sorted the same way every time. |
| PUT | `/v1/projects/:projectId/settings-file` | `admin` | The body is the file. |

- **GET `/v1/projects/:projectId/settings-file`**: Never a secret. `forms`, `ai`, `retention` and `views` ([Settings as code](../../guides/settings-as-code.md#what-the-file-holds)).
- **PUT `/v1/projects/:projectId/settings-file`**: `?dryRun=true` only reports. Answers `{ dryRun, project, changed, changes: [{ section, path, action, from?, to? }], applied, warnings }`. A section of a module that is off is refused (`module_disabled`); `enabled`, `models`, `budget` and `retention.ai` need an instance admin (`forbidden`).

- **GET**: `settings` holds `exposeSchema`, `timeZone`, `preview`, `sites`, `i18n`, `modules`, `media`, `cache`, `analytics`, `redirects`, `history` (only `groupWindowMinutes`), `activity` (without `retentionDays`), `map` and `members`.
  - Left out: secret-looking keys (a `secret`, `token`, `apiKey` or `password`) unless the value is an `env:NAME` reference, CDN purge headers that are not `env:` references, the generic CDN purge `url`, retention values, the default dataset, the firewall, form and AI settings and the schema owner.
  - `ai` also holds `agents` (`{ assistant: { name, enabled }, actions: { name, enabled } }`) and `instructions`, the project's own [instructions](../../guides/ai-instructions.md#instructions-as-code) matched by level, dataset or agent and slug. Push creates and changes them, and never deletes one.
  - `plugins`: `{ "<name>": { enabled?, options? } }` without secret and server-wide options. `roles`: like `GET …/roles`, without ids. `webhooks`: `{ name, dataset, url: null, host, events, filter, projection, includePrivate, debounceSeconds, enabled }`; secrets, headers and URLs never travel.
- **PUT**: checks the whole file first and answers `422 invalid_settings_file` with `details.problems: [{ path, code, message, hint? }]` (codes `unknown_key`, `secret_in_file`, `not_found`, `invalid`, `conflict`, or the code of the failed check). Nothing is written then.
  - It merges like `PATCH /v1/projects/:projectId`: keys left out stay, `null` clears one, arrays replace.
  - Plugins, roles and webhooks are matched by name (webhooks by name and dataset) and created or updated, never deleted. `url: null` keeps a webhook's URL; a new webhook needs one.
  - Alert webhook ids that are not the project's, and plugin image options naming an asset it does not have, are dropped with a warning each. An `env:` reference the project does not have needs an instance admin (`env_reference_forbidden` in `problems`).
  - The parts are saved through their usual routes as the caller (`PATCH /v1/projects/:projectId`, `PUT …/plugins/:name/settings/:page` per settings page, `POST`/`PATCH …/roles`, `POST`/`PATCH …/hooks`), in that order. The push is not atomic: when one fails while saving, it stops, and `details.applied` lists the parts saved before it.
  - A push that changed something is recorded as `project.settings_file_pushed`. MCP: `import_project_settings`, and `call_api` for the export. CLI: `separe pull settings|diff|push`.

## Deleted projects

A deleted project is off at once and can be restored until its time is over. What that means is in [Deleted projects](../../guides/projects.md#deleted-projects). Until then every route of the project answers `404 not_found`, as for an unknown id.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| DELETE | `/v1/projects/:projectId?confirm=<projectId>` | S | as [above](#projects) | Delete a project. `?dryRun=true` says what would happen. |
| GET | `/v1/organizations/:oid/deleted-projects` | S, T, O | organization `administrator` | The organization's deleted projects. |
| POST | `/v1/organizations/:oid/deleted-projects/:id/restore` | S | organization `administrator` (a person) | Restore one. `{ dryRun? }` |
| DELETE | `/v1/organizations/:oid/deleted-projects/:id?confirm=<name>` | S | organization `administrator` (a person) | Delete it for good. |
| GET | `/v1/instance/deleted-projects` | S | instance admin | The deleted projects of every organization, and the setting. |
| PATCH | `/v1/instance/deleted-projects` | S | instance admin | `{ days, dryRun? }`: how long projects are kept, 0 to 3650. |

- **DELETE `/v1/projects/:projectId`** answers `{ ok, id, name, trashed, deletedAt, restoreUntil, organizationId, canRestore }`.
  - `trashed: false`: the server keeps deleted projects for 0 days, so it is gone for good. Only then `&snapshots=delete` is allowed, which deletes its snapshots too. `snapshotsWaiting` in the answer counts those that could not be deleted; the server tries again every hour.
  - `canRestore`: you may restore it.
  - The dry run answers `{ dryRun, id, name, organizationId, trashed, days, canRestore, snapshots }`.
- **GET** the list answers `{ days, projects }`:

  ```text
  { id, name, organization: { id, name }, archived, deletedAt, deletedBy: { id, name },
    restoreUntil, daysLeft, state: "restorable" | "deleting", datasets, fileBytes,
    snapshots: [{ targetId, name, kind, snapshots, bytes, path?, stays? }] }
  ```

  - `state: "deleting"`: its final deletion began and cannot be stopped.
  - `path` is where the project's files are: under the data folder for the server disk, under the target's root for a target of the organization.
  - `stays` marks snapshots that cannot be deleted with the project. `unreachable`: the target was removed, or belongs to an organization the project left. `organization`: the organization keeps them and you are not its administrator.
- **POST `…/restore`** answers `{ id, name, organizationId, dryRun, missed: { total, items }, warnings }`.
  - `missed.items` lists what was due in the meantime: `{ kind, name, dueAt, count, outcome, nextAt? }`. `outcome` is `next` (its schedule goes on) or `stopped` (it does not run).
  - Errors: `409 quota_exceeded` (projects), `409 project_deleting`, `409 project_trash_busy`, `423 organization_suspended`.
- **DELETE** for good takes the project's name in `confirm`, and `&snapshots=delete` for its snapshots too. It answers `{ ok, id, name, keptSnapshots }`. What stays is in [`GET …/backups/kept`](organizations.md#organization-backups).
  - Errors: `502 snapshots_not_deleted` (nothing was deleted), `502 project_delete_unfinished` (the server goes on by itself), `409 project_trash_busy`.
- **PATCH `/v1/instance/deleted-projects`** answers `{ settings: { days, default, projects, due } }`. `due` is how many projects the server deletes for good with the next pass of the hourly job; try it with `dryRun: true`.

Agents and tokens read the lists. Everything else answers them `403 studio_only`. MCP: `list_projects` with `deleted: true`.

Activity: `project.trashed`, `project.restored` and `project.deleted` (for good, with `details.keptSnapshots`), and `instance.project_trash_updated`.

## Members

Every write of this section (members, invitations, roles, bulk changes) is Studio only for agents and tokens: `403 studio_only` with the Studio screen in `details.url` ([Agent boundaries](../permissions.md#agent-boundaries)). Reads stay open.

| Method | Path | Permission | Body | Description |
|---|---|---|---|---|
| GET | `/v1/projects/:projectId/members` | `content:read` (sessions), `admin` (API tokens) | `?role=&profile=` | `{ members: [{ ...user, role, roleId, roleName, roleSource, profilePublic? }] }`. |
| GET | `/v1/projects/:projectId/members/export` | `content:read` (sessions), `admin` (API tokens) | `?format=&ids=&role=&profile=&twoFactor=` | The members as a CSV or JSON file, with the profile fields the caller may see ([Export the members](#export-the-members)). |
| GET | `/v1/projects/:projectId/members/:userId` | `content:read` (sessions), `admin` (API tokens) | – | `{ member }`: one member with the details. `:userId` may be `me`. |
| POST | `/v1/projects/:projectId/members` | `admin` | `{ email, role? \| roleId? }` | Adds an existing user who already belongs to the project's organization (an organization role or another of its projects) as a member (default role `editor`). Another address gets an invitation. An owner's address is `409 already_owner`; the instance admin's is `409 instance_admin_not_member` (they reach every project without a seat). |
| PATCH | `/v1/projects/:projectId/members` | `admin` | `{ userIds, role \| roleId \| remove, handOver?, dryRun? }` | One role for several people, or removal ([Bulk member changes](#bulk-member-changes)). |
| PATCH | `/v1/projects/:projectId/members/:userId` | `admin` | `{ role }` | Changes the role. Only owners can change owners or grant `owner`. `role` may be an organization role of the project's organization. |
| DELETE | `/v1/projects/:projectId/members/:userId` | `admin` | `{ handOver?, dryRun? }` | Removes the member. The last owner cannot be removed. With `handOver`, one person takes over first ([Hand over](#hand-over)). |
| GET | `/v1/projects/:projectId/hand-over` | `content:read` | `?users=` | What people leave in the project ([Hand over](#hand-over)). |
| POST | `/v1/projects/:projectId/hand-over` | `admin` | `{ from, to, documents?, dryRun? }` | Hands over what people have to one person, without removing anybody. |
| DELETE | `/v1/projects/:projectId/members/:userId/onboarding` | `admin` | – | The member sees the Studio's welcome and tour again at their next visit ([Welcome and tour](accounts.md#welcome-and-tour)). `{ ok: true }`. `404 not_member` for someone who is not a member. Recorded as `member.onboarding_reset`. |

- **GET `/v1/projects/:projectId/members`**: `roleSource` is `project` or `organization` for a custom role, else `null`. `role` filters before paging: see [Filter members by role](#filter-members-by-role).
  - What a caller sees: see [Who sees which member fields](#members).
  - `names`: the name in parts, for an account that has them ([Names](accounts.md#names)).
  - `profilePublic`: with the profiles module on, whether the member's profile is public on the project's websites. Left out while the module is off.
  - `profile=public` or `profile=private` filters by it before paging, and `sort=profile` sorts by it. With the module off, `profile=` is `404 module_disabled`; another value is `400 bad_request` with `details.allowed`.

- **GET `/v1/projects/:projectId/members/:userId`**: the Studio's member page, and agents through `call_api`.
  - `member` for an admin: `{ id, name, names, email, role, roleId, roleName, roleSource, status, isInstanceAdmin, twoFactor, joinedAt, createdAt, lastLoginAt, emailVerifiedAt, organization, profilePublic? }`. Others get fewer fields: see [Who sees which member fields](#members).
  - `names` is the name in parts (`{ firstName, middleName, lastName, nickname, display }`, each part only when set), or `null` for a single name ([Names](accounts.md#names)).
  - `profilePublic`: with the profiles module on, whether the profile is public on the project's websites.
  - `organization` is `{ id, name, role }` (the person's role in the project's organization, `null` for a member of a project only) or `null` for a project without an organization.
  - The profile is a separate read: `GET /v1/projects/:projectId/profiles/:userId`.
  - `404 not_found` for a person who is not a member.

- **Who sees which member fields**: the member list, one member and the export follow the same rule.
  - Project admins and the instance admin: every field, the account details included (`status`, `isInstanceAdmin`, `twoFactor`, `createdAt`, `lastLoginAt`, `emailVerifiedAt`).
  - Other people signed in to the Studio (`content:read`): `id`, `name`, `names`, `role`, `roleId`, `roleName`, `roleSource`, `joinedAt`, and `profilePublic` with the profiles module on.
  - `email` for those of them whose role may publish (`content:publish`), and for everyone when `settings.members.showEmails` is `true`. A person always gets their own. The Studio's pickers and assignees then show the email next to the name and search by it.
  - Agents of a person without `admin` (MCP, a personal agent credential): never `email`, whatever the setting.
  - `sort=name` and `sort=email` use only the fields the caller gets.

- **POST `/v1/projects/:projectId/members`**:
  - For anyone else, with or without an account, it creates an **invitation** instead (`member: null`). So the answer does not reveal which addresses have accounts.
  - The superadmin adds existing accounts directly.
  - Only owners can add owners.

```json
{ "member": null,
  "invitation": { "id": "inv_m19yjh1wxa6zv3eyjw4p", "email": "new-editor@example.com", "role": "editor",
    "status": "pending",
                  "expiresAt": "2026-11-13T08:55:21.333Z", "sendCount": 1, "…": "…" },
  "inviteUrl": "http://localhost:4400/admin/accept#ticket=or_0I28Sl06vQo5_HsSO8g6vAgksWkSkJnwrCBDZG5c",
  "emailSent": true }
```

**Invitations and custom roles** (guide: [Access control](../../guides/access-control.md)):

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/invitations` | `admin` | `{ invitations }`; `?status=pending\|accepted\|revoked\|expired`. |
| POST | `/v1/projects/:projectId/invitations` | `admin` | `{ email, role? \| roleId? }` (default `editor`) → `201 { invitation, inviteUrl, emailSent, emailError? }`. Only owners invite owners. `409 already_member`. With `emails` instead of `email`: [several people](#bulk-invitations). |
| POST | `/v1/projects/:projectId/invitations/:id/resend` | `admin` | A new link; the old one stops working. `409 invitation_closed`. |
| DELETE | `/v1/projects/:projectId/invitations/:id` | `admin` | Revokes the invitation. |
| GET | `/v1/projects/:projectId/roles` | `content:read` | `{ builtin, roles, organizationRoles }`: the built-in roles, the project's custom roles (`source: "project"`) and its organization's roles (`source: "organization"`, with `members` in this project). |
| POST, PATCH, DELETE | `/v1/projects/:projectId/roles[/:id]` | `admin` | Manage custom roles. |
| POST | `/v1/projects/:projectId/roles/check` | `admin` | What a [write scope](../permissions.md#write-scope) would allow, before you save it. |

- **POST, PATCH, DELETE `/v1/projects/:projectId/roles[/:id]`**: The body is `{ name, description?, permissions, datasets?, types?, writeScope? }`, with `types` the [type scope](../permissions.md#type-scope) `{ read, write }` and `writeScope` the [write scope](../permissions.md#write-scope) `{ filter, fields, locales }` or `null`. A role with a write scope is listed with `writeLimit`, the limit in words. The response lists `warnings` for type names the schema does not define. `DELETE …?reassign=<role>` moves the members first. `409 role_exists`, also for the name of one of the organization's roles.
- **POST `/v1/projects/:projectId/roles/check`**: the body is `{ writeScope, permissions?, types?, dataset?, person? }`. Nothing is saved. `person: false` checks a limit for a token or an AI agent, which nobody is behind: a filter with `identity()` is then refused. A wrong filter answers `422 invalid_write_filter` with `details.position`. The answer has:
  - `limit`: the limit in words;
  - `warnings`: what the filter may not mean, field names no document type has, and languages the project does not have;
  - `matches`: `{ dataset, total, of, byType, examples }`, the documents that match now. `identity()` counts as you;
  - `create`: the types a new document can be created of, with its start values.

### Export the members

`GET /v1/projects/:projectId/members/export` answers a file: `Content-Disposition: attachment; filename="members-<projectId>-<date>.<format>"` and `Cache-Control: private, no-store`. Guide: [Export the members](../../guides/access-control/members.md#export-the-members).

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$SEPARE/v1/projects/$PROJECT/members/export?format=json&role=editor"
```

- **Who**: the permission of the member list. A session needs `content:read`, an API token `admin`. Otherwise `403 forbidden`.
- **`format`**: `csv` (default) or `json`. Anything else is `400 bad_request` with `details.allowed`.
- **`ids`**: user ids, comma separated or repeated: only those members. More than 1000 is `400 bad_request`.
- **`role`**: only the members with that role, as in [Filter members by role](#filter-members-by-role).
- **`profile`**: `public` or `private`, with the profiles module on: only the members whose profile is (not) public on the websites.
- **`twoFactor`**: `on` or `off`: only the members with (without) two-factor authentication, as the member list's filter. Admins only: anyone else gets `403 forbidden`; another value is `400 bad_request` with `details.allowed`.
- **JSON**: `{ project: { id, name }, exportedAt, count, members, definition? }`. Each member has the fields of `GET …/members/:userId` the caller gets, without `organization`, and with the profiles module on `profilePublic` and `profile` (as `GET …/profiles` shows it to the caller) and `definition` (the custom fields in the file: `[{ name, title, audience }]`).
- **CSV**: UTF-8 with a byte order mark, one row per member. The columns are `id, name, firstName, middleName, lastName, nickname, nameDisplay, email, role, status, joined, lastSignIn, twoFactor`. `status`, `lastSignIn` and `twoFactor` are for admins, and `email` as in [Who sees which member fields](#members). `name` is the display name; the name parts are empty for an account with a single name. With the profiles module on: `profileName, title, pronouns, bio, links, phone, profile, slug` and `fields.<name>` per custom field. `profileName` is the name on the profile; `profile` is `public` or `private`. `phone` is left out when the caller sees no phone number. A cell that starts with `=`, `+`, `-` or `@` is written as text.
- **Profile fields**: the caller's view. Admins (and instance admins) get every custom field; others the public and team fields. Private basic fields (the phone number by default) only reach the person and instance admins.
- **Activity**: `member.exported` (Data) with `{ format, count, selected, role?, profile?, twoFactor? }`.

### Filter members by role

`GET /v1/projects/:projectId/members?role=<role>` lists only the members with that role. It filters before paging, so `total` and `pages` count the filtered members.

```http
GET /v1/projects/:projectId/members?role=editor&page=1&pageSize=50
```

- **A built-in role** (`owner`, `admin`, `developer`, `editor`, `contributor`, `viewer`) matches the members without a custom role. A custom role keeps `viewer` as its fallback, so `role=viewer` does not list its members.
- **A project role:** its id (`rol_…`) or its name.
- **An organization role** of the project's organization: its id (`orl_…`) or its name. A project role of the same name wins.
- **Anything else**, a role of another organization included: `400 unknown_role`. `details.allowed` lists the roles, and the hint names `GET /v1/projects/:projectId/roles`.

The permissions are those of the list. MCP: `list_members` takes the same `role`, and `profile` for the public flag.

`?twoFactor=on` or `off` (project admins; `403` for others) lists the members with or without two-factor authentication. Admins also get `twoFactorRequired: { state, deadline }` on each member whom a [two-factor policy](accounts.md#two-factor-policies) requires to set it up.

### Hand over

What somebody leaves in a project, and one person who takes it over. The rules are in [What somebody leaves](../../guides/access-control/members.md#what-somebody-leaves).

`GET /v1/projects/:projectId/hand-over?users=usr_a,usr_b` lists it for up to 50 people, former members included:

```text
{ projects: [{ project: { id, name, dataset }, canHandOver, people: [{
    user: { id, name, former? },
    planned:     { total, hidden, items: [{ kind, dataset, id, title, action, at, timezone, documentId?, type?, documents? }] },
    documents:   { total, hidden, items: [{ dataset, id, type, title, fields }] },
    access:      { total, hidden, items: [{ dataset, id, type, title }] } | null,
    automations: { total, hidden, items: [{ id, title }] } | null,
    agents:      { total, hidden, items: [{ id, slug, title }] },
    authors:     { total, hidden, items: [{ dataset, id, type, title, credits }] },
    nothing }] }],
  candidates: [{ id, name, email?, projects }], notes }
```

- `total` counts everything, `items` has at most 50, and `hidden` is how many the caller may not read.
- `documents`: they name the person in a `user` field. `access`: only this person has full access; `null` for a caller who is not a project admin. `automations`: `null` without `automations:read`, or with the module off.
- `planned` leaves out what already [waits for a person](../../guides/inbox.md#all-tasks).
- `candidates`: who can take over. Empty when the caller may hand over nowhere.
- `notes`: personal notes are in use. Nothing else is said about them.

Hand over, here as a dry run:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/hand-over" \
  -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{ "from": ["usr_…"], "to": "usr_…", "documents": true, "dryRun": true }'
```

```text
{ dryRun, people: [{ user, planned, documents, access, hidden,
  kept: [{ kind, dataset, id, title, code, message }] }] }
```

- `documents: true` also replaces the person in `user` fields, as drafts. The default is `false`.
- `planned`, `documents` and `access` are how many moved (dry run: would move). `kept` is what stays with the reason: `hand_over_not_allowed`, or the write's own code. `kind` is `planned`, `document` or `access`.
- Errors: `403 forbidden` without `admin`, `400 hand_over_target`, `409 project_archived`, `423 organization_suspended`.
- Agents and tokens may read the list. Handing over is Studio only (`403 studio_only`).

The same step is part of a removal, as `handOver: { to, documents? }` in the body:

- `DELETE /v1/projects/:projectId/members/:userId` and `PATCH /v1/projects/:projectId/members` with `remove: true`. The answer has `handedOver`, a list like `people`.
- `DELETE /v1/organizations/:oid/members/:userId` and `DELETE /v1/instance/users/:id`: every project at once. `handedOver` is `[{ project, people, skipped? }]`; `skipped: { code, message }` says why nothing moved in a project. Their lists are `GET …/hand-over` under the same path.

A removal that is not possible hands nothing over. The hand-over runs before the removal: when it fails, nobody is removed, and the same request finishes the rest.

### Bulk member changes

`PATCH /v1/projects/:projectId/members` and `PATCH /v1/organizations/:oid/members` give several people one role, or remove them. Guide: [Bulk changes](../../guides/access-control/members.md#bulk-changes).

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/members" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "userIds": ["usr_…", "usr_…"], "role": "editor", "dryRun": true }'
```

The project route answers:

```text
{ dryRun, changed, project: { id, name, organizationId }, ok,
  role: { label, source, id },
  changes: [{ userId, email, name, action, from, to, reason? }],
  problems: [{ status, code, message, hint?, userId? }],
  counts: { change, add, remove, unchanged, skip } }
```

- The body: `userIds` (at most 500, `400 too_many_members`), and `role` or `roleId` (a built-in role, a project role or an organization role of the project's organization), or `remove: true`. `dryRun` in the body or `?dryRun=1`.
- `action`: `change`, `add` (not a member yet), `remove`, `unchanged` or `skip` (`reason: "not_activated"`: the account has not been activated; invite it instead).
- People who are not members are added only when they belong to the project's organization, or when the caller is the superadmin. Anyone else is a `not_member` problem, named by user id only.
- All or nothing: a dry run returns `200` with `ok: false` and the problems. A real call with a problem fails with the first one's status and code, and lists all of them in `details.problems`. Nothing changes.
- The problems: `403 forbidden` (no admin; only owners give, change or take `owner`), `409 last_owner` (no owner would be left), `404 not_member`, `409 account_disabled`, `409 quota_exceeded`, `409 project_archived`, `400 unknown_role`.
- Each applied change records `member.role_changed`, `member.added` or `member.removed` with `bulk: true`.
- With `remove: true`, `handOver: { to, documents? }` hands over what they have first, and the answer adds `handedOver` ([Hand over](#hand-over)). With a role it is `400 bad_request`.
- After applying, the answer adds `members`: the project's member list.

The organization route takes `projectIds` too: a list of the organization's project ids (at most 200), or `"all"` (every project that is not archived). The caller is an organization administrator: a session, an organization token with the administrator role, or a personal agent token with `admin`.

```text
{ dryRun, changed, results: [ <the project answer above, per project> ],
  summary: { projects, ok, failed } }
```

- `role` is a built-in role or an organization role (`orl_…` or its name). A project role (`rol_…`) is refused with `400`: use the project route.
- Each project is planned and applied on its own, with the caller's access in it. A project with problems is left out; the others apply.
- A project id that is not in the organization answers `404 not_found` for the whole request.

### Bulk invitations

`POST /v1/projects/:projectId/invitations` with `emails` instead of `email` invites several people with one role. Guide: [Invite several people](../../guides/access-control/members.md#invite-several-people).

```text
{ dryRun, role: { label, source, id },
  results: [{ email, status, retryAfter?, invitation?, emailSent?, inviteUrl?, error? }],
  summary: { invite, add, member, invited, invalid, disabled, rate_limited, sent? } }
```

- `emails`: a list, or one string with addresses separated by commas, semicolons, spaces or new lines. Lower-cased, duplicates removed. At most 100 (`400 too_many_addresses`).
- `dryRun: true` with a single `email` instead of `emails` previews that one address the same way.
- `status`: `invite` (a new invitation), `member` (already a member), `invited` (pending; not sent again), `invalid`, `rate_limited` (the address got five invitation emails from this project, or this organization, in the last hour; `retryAfter` in seconds).
- Without `dryRun`, each `invite` line is sent and gets its `invitation`. The answer is `201` when at least one was sent, else `200`. Each one records `invite.created`.
- The checks are those of a single invitation: `admin`, only owners invite owners, the organization's members quota for all new addresses together (`409 quota_exceeded`).

`POST /v1/organizations/:oid/members` with `emails` does the same for an organization, with `role` (the organization role, default `member`) and optionally `projectIds` (a list or `"all"`) with `projectRole` (a built-in role except owner, or an organization role; default `editor`):

- Accounts the organization knows are added at once (`status: "add"`, with `member`), with `projectRole` in each project. People already in the organization are `member`; disabled accounts are `disabled`.
- New addresses get an invitation (`status: "invite"`). Accepting it gives the organization role and `projectRole` in each listed project that is still in the organization.
- The answer has `projects: [{ projectId, name, role }]`, and `summary.sent` and `summary.added`.
- `403 studio_only` for any agent; `403 forbidden` for `projectRole: "owner"`; `404 not_found` for a project of another organization.

## Tokens

Creating, changing and revoking tokens is Studio only for agents and tokens (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)). Agents list them with `list_tokens`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/tokens` | `admin` | `{ defaults, tokens }`. |
| POST | `/v1/projects/:projectId/tokens` | `admin` | `{ label?, role?, permissions?, datasets?, types?, writeScope?, rateLimit?, policy?, agentId? }`. `agentId`: the token acts as that custom agent. |
| GET | `/v1/projects/:projectId/tokens/:tokenId` | `admin` | `{ token, origin, originSummary, policy, summary }`. |
| PATCH | `/v1/projects/:projectId/tokens/:tokenId` | `admin` | `{ rateLimit?, types?, writeScope?, policy?, agentId? }`: limits, the type scope, the write scope, the agent policy and the custom agent it acts as (`null` removes the link) in one call. Activity: `token.agent_linked`. |
| DELETE | `/v1/projects/:projectId/tokens/:tokenId` | `admin` | Revokes the token immediately. |

- **GET `/v1/projects/:projectId/tokens`**: each token is metadata only, never the secret. `defaults` is `{ tokenRateLimit, oauthRateLimit, actionsPerMinute }`. Each token carries:
  - its `role`, permissions and datasets;
  - `rateLimit` and `effectiveRateLimit`;
  - `types`, its [type scope](../permissions.md#type-scope) `{ read, write }`;
  - `writeScope`, its [write scope](../permissions.md#write-scope) or `null`, and `writeLimit`, the limit in words;
  - `agentPolicy`, and `policySummary`, a short text;
  - `origin`: who created it;
  - `oauth`: `{ grantId, client, user }` when an OAuth app holds it, else `null`.
  - `lastUsedClient`: the client of its last use, `{ browser, os, device, country, ip, at }`, while [client details](../../guides/client-details.md) keeps it, else `null`. `ip` is truncated or `h:…` hashed, and left out for agents.
- **POST `/v1/projects/:projectId/tokens`**:
  - `role` is `viewer`, `contributor`, `editor`, `developer` or `admin` ([token roles](../permissions.md#api-tokens)).
  - `permissions` is a custom list instead of a role. Send one of the two. With neither, the token is a `viewer`.
  - A list equal to a role's permissions is stored as that role.
  - The permissions must be a subset of yours. Datasets are inherited when omitted and must lie within yours.
  - `types` is the [type scope](../permissions.md#type-scope) `{ read, write }`. The default `{ "read": ["*"], "write": null }` reads every type without private content. Name a private type to read it: `{ "read": ["*", "lead"] }`. It must lie within yours (`403 type_not_allowed`), and names must be document types (`400 bad_request`).
  - `writeScope` is the [write scope](../permissions.md#write-scope) `{ filter, fields, locales }`, or `null` for no limit. It cannot go with `admin`, `schema:write`, `automations:write` or `content:create` (`422 write_scope_not_available`). A filter with `identity()` is `422 invalid_write_filter`, because a token belongs to nobody.
  - Write-only tokens (`["content:create"]`) name the private types they create in `types.write`.
  - A `policy` is an [agent policy](../permissions.md#agent-credentials-and-policies). A token with a policy reads over HTTP but writes only over MCP: its HTTP writes get `403 agent_policy_requires_mcp`.
- **GET `/v1/projects/:projectId/tokens/:tokenId`**: The token (with its `role` and `effectiveRateLimit`), who created it (`origin`: `{ kind: user | token | personal, id, label, client? }`, `null` = unknown), and its agent policy (`{ requireApproval }`, the tools that wait for a person) with a one-line `summary`.
- **PATCH `/v1/projects/:projectId/tokens/:tokenId`**: returns `{ token }`. Everything is checked before anything is written. See [Permissions](../permissions.md#api-tokens).
  - `rateLimit` is requests per minute (1–100000), or `null`.
  - `types` replaces the keys you send (`read`, `write`); a key left out keeps its list. `write` is kept within `read`. Names must be document types. Admin tokens cannot be limited to types.
  - `writeScope` replaces the whole write scope; `null` removes it. The answer has `warnings` for names the project does not have. The token of a connected app takes one too: `identity()` is then the person who connected it, and `admin`, `schema:write` and `automations:write` are left out while the limit is there.
  - `policy` is `{ "requireApproval": [tool or group names, "writes" or "*"] }`. Other policy fields are `400 bad_request` ("Unknown policy fields").
  - A policy set by an agent keeps the agent's own approvals.
  - Not on the calling token itself (`403 self_modification`). Unknown fields: `400 bad_request`.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/tokens" -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "label": "CI read", "role": "viewer", "datasets": ["production"] }'
```

```json
{
  "token": {
    "id": "tok_z7399waxbnenmyz9bvt1", "projectId": "38mtb72w",
    "label": "CI read", "prefix": "tsk_cNuPRO3X",
    "role": "viewer", "permissions": ["content:read"], "datasets": ["production"],
    "createdBy": "usr_…", "createdAt": "…", "lastUsedAt": null,
    "rateLimit": null, "types": { "read": ["*"], "write": null }, "writeScope": null, "agentPolicy": null,
    "origin": { "kind": "user", "id": "usr_…", "label": "Demo Admin" }
  },
  "secret": "tsk_cNuPRO3X5uIFkuRX4HlBieahSE1FHMCLIyLQJcj_RRg",
  "mcp": {
    "url": "http://localhost:4400/mcp",
    "claudeCode": "claude mcp add --transport http separe http://localhost:4400/mcp --header …",
    "json": { "mcpServers": { "separe": {
      "type": "http", "url": "http://localhost:4400/mcp",
      "headers": { "Authorization": "Bearer tsk_…" } } } }
  }
}
```

`400 unknown_role` lists the allowed roles in `details.allowed` when you send an unknown role; `400 bad_request` lists the allowed permissions when you send an unknown permission, or when you send both `role` and `permissions`.

## MCP servers

The [custom MCP servers](../../guides/mcp-servers.md) of a project (module `mcp_servers`): smaller MCP servers with an address of their own, chosen content, chosen tools and their own tokens. The servers themselves answer at [`/mcp/:address`](meta-and-mcp.md#custom-mcp-servers).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/mcp-servers` | `mcp:manage` | `{ servers, global, toolGroups, limits }`. |
| POST | `/v1/projects/:projectId/mcp-servers` | `mcp:manage` | Make a server → `201 { server }`. |
| POST | `/v1/projects/:projectId/mcp-servers/preview` | `mcp:manage` | `{ definition }` → what it would show. Saves nothing. |
| GET | `/v1/projects/:projectId/mcp-servers/:id` | `mcp:manage` | `{ server }`. |
| PATCH | `/v1/projects/:projectId/mcp-servers/:id` | `mcp:manage` | Change a server → `{ server }`. |
| DELETE | `/v1/projects/:projectId/mcp-servers/:id` | `mcp:manage` | Delete it with its tokens and connections. |
| POST | `/v1/projects/:projectId/mcp-servers/:id/tokens` | `mcp:manage`, or `admin` | Make a token → `201 { token, secret, url }`. |
| DELETE | `/v1/projects/:projectId/mcp-servers/:id/tokens/:tokenId` | `mcp:manage` | Delete a token. |
| DELETE | `/v1/projects/:projectId/mcp-servers/:id/connections/:grantId` | `mcp:manage` | Disconnect a person's client. |

What each needs besides the permission: [Permissions: custom MCP servers](../permissions.md#custom-mcp-servers).

- **POST and PATCH** take `{ title, description?, instructions?, enabled?, definition }`.
  - `definition` is described in [The definition](../../guides/mcp-servers.md#the-definition). On `PATCH`, keys you leave out keep their value, in `definition` too. `types` replaces the whole list.
  - `title` has at most 80 characters, `description` 500 and `instructions` 4,000.
  - `dryRun: true` answers `{ dryRun, server, preview }` and saves nothing.
  - `PATCH` also takes `revision`, the one you read: `409 mcp_server_changed` when somebody saved in between.
  - `PATCH` with `takeOver: true` makes the caller the owner. The tokens of the previous owner go with it.
  - An agent's call waits for a person's approval: `202` with the held request. A dry run and `{ "enabled": false }` run at once.
- **A server** in an answer has:
  - `id`, `title`, `description`, `instructions`, `enabled`, `revision`, `createdAt`, `updatedAt`;
  - `url`, its address, and `owner`;
  - `state`: `on`, `off` or `stopped`. A stopped server says why in `stopped`: `owner_gone`, `owner_access` or `no_types`;
  - `definition`, `summary` (the definition in a sentence) and `tools`;
  - `problems`: what no longer fits the schema, such as a type that was deleted (`{ field, message, hint }`);
  - `usage` (`{ days: 7, calls, errors }`) and `lastUsedAt`;
  - `tokens` without their secrets, and `connections` (`{ id, client, user, createdAt, lastUsedAt }`).
- **A preview** is `{ summary, tools, types }`. Each type has `documents` (what the server shows), `of` (what you see of the type) and up to three `samples`.
- **POST `…/tokens`** takes `{ label, access?, expiresInDays?, allowedIps? }`.
  - `access` is `read` (the default) or `server`. `server` also takes the step-up proof: `currentPassword`, `code` or `recoveryCode` (`403 reauth_required` without one).
  - `expiresInDays` is 1 to 365, 90 by default.
  - `allowedIps` is a list of at most 50 addresses or CIDR ranges.
  - `secret` (`tsm_…`) is shown once.
- **Tokens, connections and deleting a server** are Studio only for agents and tokens (`403 studio_only`).

Check a definition against the demo project before you save it:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/mcp-servers/preview" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'content-type: application/json' \
  -d '{ "definition": { "types": { "post": { "filter": "isAccessibleForFree != false" } } } }'
```

```json
{
  "summary": "Reads published post",
  "tools": ["get_project_context", "get_schema", "query", "search_documents", "get_document", "list_assets"],
  "types": [ { "type": "post", "documents": 11, "of": 13, "samples": [ { "id": "connect-an-agent", "title": "Connect an AI agent" }, … ] } ]
}
```

## Instance tokens

Service credentials for the whole instance, without a person ([Access control: instance tokens](../../guides/access-control/tokens.md#instance-tokens)). Only an instance admin manages them, and only a person creates them. An instance-scope agent credential lists them (MCP `list_tokens` with `scope: "instance"`); revoking is Studio only.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/instance/tokens` | S | `{ tokens, scopes, maxDays, defaultDays }`: every token, newest first, with its `status`. |
| POST | `/v1/instance/tokens` | S (a person) | `{ scope, expiresInDays, label?, description?, organizations?, types?, allowedIps?, rateLimit? }` plus the [step-up confirmation](accounts.md#step-up-confirmation) → `201 { token, secret, mcp }`. |
| GET | `/v1/instance/tokens/:id` | S | `{ token }`. |
| DELETE | `/v1/instance/tokens/:id` | S | Revokes the token at once → `{ token }` with `status: "revoked"`. |

- **GET `/v1/instance/tokens`**: metadata only, never a secret. Each token has:
  - `id` (`itk_…`), `label`, `description`, `scope`, `prefix` (the first 12 characters of the secret);
  - `status`: `active`, `expired` or `revoked`;
  - `expiresAt`, `revokedAt`, `revokedByEmail`, `createdAt`, `createdByEmail`;
  - `organizations` (`null` = every organization), `types` (what the `read` scope reads), `allowedIps` (`null` = any address), `rateLimit`;
  - `lastUsedAt` and `lastUsedIp` (updated at most once a minute). `lastUsedIp` is stored as the instance's activity IP setting says: truncated by default (`203.0.113.0`), `h:…` when hashed, the full address, or `null`.
  - Revoked and expired tokens are listed until a daily job deletes them, 90 days after they were revoked or expired (`instance_token.purged` in the activity log).
- **POST `/v1/instance/tokens`**:
  - `scope` is `read` or `ops`. Anything else is `400 unknown_scope`.
  - `expiresInDays` is required: an integer from 1 to 365. Without it: `400 expiry_required`.
  - `organizations` narrows the token to these organization ids. An unknown id is `404 organization_not_found`.
  - `types` (scope `read` only) is `{ read }`: the default `["*"]` reads every type without private content; name a private type to read it (`["*", "lead"]`), list only some types (`["post", "author"]`), or `null` for everything. `write` must be left out or `null`: instance tokens never write.
  - `allowedIps` lists IP addresses and CIDR ranges (`203.0.113.7`, `10.0.0.0/8`, `2001:db8::/32`), at most 50.
  - `rateLimit` is requests per minute (1–100000). Without it, the token is not limited.
  - The secret is in this response only. Other callers, project admins and instance tokens get `401` or `403 forbidden`.
  - Agents get `403 studio_only`: an instance admin's agent credential (personal agent token or OAuth grant) cannot create instance tokens, like organization tokens.
  - the person confirms it is them ([step-up confirmation](accounts.md#step-up-confirmation)): send `currentPassword` (or `code` with two-factor authentication on) with the token's fields, or confirm the session with a link first. Without it: `403 reauth_required`. The fields are checked first.
- **DELETE `/v1/instance/tokens/:id`**: the row stays, with `revokedAt`, for 90 days. Revoking again changes nothing. Unknown ids are `404`.

```bash
curl -X POST "$SEPARE/v1/instance/tokens" \
  -H "Cookie: $SESSION" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{ "scope": "ops", "expiresInDays": 90, "label": "Uptime monitor",
        "allowedIps": ["203.0.113.7"], "currentPassword": "…" }'
```

What each scope reaches:

- **`read`** acts as a read token in every project of its reach: queries, documents, drafts, every dataset, live events and the MCP read tools. Private types only as granted. It holds no role, so a project's AI roles never give it `ai:use`. `GET /v1/projects` lists its projects; `GET /v1/auth/me` returns `{ instanceToken }`.
- **`ops`** reads the routes marked **I** in [Caching and metrics](operations.md#caching-and-metrics), [Instance updates](operations.md#instance-updates), [Database statistics](operations.md#database-statistics), [Server backups](operations.md#server-backups) and the instance [Analytics](activity-and-analytics.md#analytics) summaries. It reaches no project.
- **Neither** writes, changes settings, reads secrets, lists users or members, or manages tokens.

## CORS origins

Browsers on other origins may call the project API only from listed origins. See [Security](../../guides/access-control/tokens.md#cors).

An agent's or a token's change of the origins always waits for a person's approval: over HTTP it answers `202` with the held request, which waits in the project's Inbox.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/cors` | `admin` | `{ origins: [{ id, origin, allowCredentials }] }` |
| POST | `/v1/projects/:projectId/cors` | `admin` | `{ origin, allowCredentials? }` → `201 { origins }`. `origin` is `http(s)://host[:port]` or `*`. Re-adding an origin updates `allowCredentials`. |
| DELETE | `/v1/projects/:projectId/cors/:id` | `admin` | Removes the origin. |

A change applies at once to every route under `/p/:projectId/`, the [live stream](querying.md#live-content) included. Allowed responses carry `Access-Control-Allow-Origin` (and `Access-Control-Allow-Credentials` with **Allow credentials**) and `Vary: Origin`.

## Profiles

User profiles: what a person shares about themselves, and what a website may read of it ([User profiles and author pages](../../guides/profiles.md)). The routes belong to the `profiles` module: while it is off they answer `404 module_disabled`.

**The account part** (the same in every project). `:userId` is a user id or `me`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/profiles/:userId` | S | `{ profile, edit?, projects? }`. |
| PATCH | `/v1/profiles/:userId` | S | Changes basic fields and their visibility. |
| PUT | `/v1/profiles/:userId/avatar` | S | The body is the image → `{ ok, avatar: { url } }`. |
| DELETE | `/v1/profiles/:userId/avatar` | S | Removes the picture → `{ ok, removed }`. |
| GET | `/v1/profiles/avatars/:file` | – | A stored picture (WebP). |

- **GET `/v1/profiles/:userId`**:
  - The person and instance admins get everything, with `edit` (`{ basic, avatar, visibility, can }`) and `projects` (`[{ id, name, public, slug, customFields }]`: the person's projects with the module on).
  - An administrator of the person's only organization gets the same, because they may change the account part (see PATCH).
  - People who share an organization get the public and team fields.
  - Anyone else, and an unknown id: `404 not_found`.
  - API tokens: `403 forbidden`. A profile belongs to a person. A personal agent token or an OAuth connection acts as its person.
- **PATCH `/v1/profiles/:userId`**:
  - Body: any of `displayName`, `title`, `bio`, `pronouns`, `links` (`[{ label, url }]`, up to 12), `phone` (digits, spaces and `+ - ( ) . /`, 3 to 20 digits; `invalid_phone` otherwise), and `visibility` (`{ "<field>": "public" | "members" | "private" }`). The phone's audience is `members` or `private` (default): `public` is `not_in_list`.
  - `null` or `""` clears a field. A visibility of `null` resets it to the default.
  - `dryRun: true` (or `?dryRun=true`) checks without saving.
  - Answers `{ ok, changed, dryRun, profile }`. `changed` names the fields, such as `bio` or `visibility.bio`.
  - Only the person, instance admins, and administrators of the person's only organization: otherwise `403 forbidden`. The organization rule needs a person signed in, and a person who belongs to no other organization and to no project outside it, and is not an instance admin.
  - An agent credential that acts as its person needs `content:write`: otherwise `403 forbidden` with `details.required`. The same holds for the picture routes.
  - Problems: `422 validation_failed` with every issue in `details`.
- **PUT `/v1/profiles/:userId/avatar`**: send the bytes of a PNG, JPEG, WebP, AVIF or GIF, up to 5 MB. The server crops it to a square and stores a 512 px WebP without metadata. `413 payload_too_large`, `415 unsupported_media_type`.
- **GET `/v1/profiles/avatars/:file`**: public and immutable (`Cache-Control: public, max-age=31536000, immutable`). The file name is random and only told to readers who may see the picture. A new picture gets a new name, and so does a picture whose audience gets narrower (`visibility.avatar` from `public` to `members` or `private`): the old address answers 404.

**Profiles in a project** (the Studio and agents). `:user` is a user id, a profile slug or `me`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/profiles` | `content:read` | `{ profiles, definition }`. |
| GET | `/v1/projects/:projectId/profiles/:user` | `content:read` | `{ profile, edit?, definition, content? }`. |
| PATCH | `/v1/projects/:projectId/profiles/:user` | the person or `admin` | Changes the project part, and the account part when allowed. |

- **What the caller sees**:
  - The person and instance admins: every field.
  - A project admin (a member or a token with `admin`): every custom field, and the account part like a member.
  - A member, a personal agent token, an OAuth connection: the public and team fields.
  - Other tokens: the public fields of profiles that are public in the project. A profile that is not public is `404 not_found` for them.
- **GET `/v1/projects/:projectId/profiles`**: the profiles of the project's members, by name.
  - `q` filters by name, title or slug. `public=true` or `public=false` filters by the switch.
  - `page`, `pageSize`, `sort` (`name`, `updated`) and `order` page the list ([MCP tools: paging](../mcp-tools.md#paging) describes the contract).
  - `definition` is `{ type, title, fields: [{ name, title, type, audience, localized, required }] }`, or `null` without a profile type in the schema.
- **`edit`**: for the person, instance admins and an administrator of the person's only organization `{ basic, avatar, visibility, can }` (the form's values); for a project admin `{ can }` alone. `can` is `{ account, project }`: what the caller may change.
- **GET `/v1/projects/:projectId/profiles/:user`**: `?content=true` adds the author archive as `content` (`{ linked, documents, total }`), read as the caller reads the dataset. With it: `dataset`, `type` (comma separated), `limit` (default 50, max 200), `offset`.
- **PATCH `/v1/projects/:projectId/profiles/:user`**:
  - Project part: `public` (boolean), `slug` (`null` clears it), `fields` (values of the custom fields; `null` removes one). The person and project admins.
  - Account part: the keys of `PATCH /v1/profiles/:userId`. The same people as there: the person, instance admins, and administrators of the person's only organization. A project admin who sends one gets `403 forbidden` with `details.fields`, and nothing is saved.
  - An agent credential that acts as a person (a personal agent token, an OAuth connection) needs `content:write` in the project: otherwise `403 forbidden` with `details.required: "content:write"`.
  - `fields` are normalized and validated like a document of the profile type. References and images resolve against the public content of `dataset` (default: the project's default dataset).
  - A profile that becomes public without a slug gets one from the display name.
  - `dryRun: true` checks without saving. Answers `{ ok, changed, dryRun, profile, edit?, definition }`.
  - Errors: `409 profile_slug_taken` (with `details.suggestion`, a free slug; a `dryRun` checks a slug without saving), `422 validation_failed`, `404 not_found` for a person who is not a member.

**The website** (the public view only, for every caller).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/profiles/:dataset` | public dataset, or `content:read` | `{ profiles, page, pageSize, total, pages, sort, order }`. |
| GET | `/p/:projectId/v1/profiles/:dataset/:user` | public dataset, or `content:read` | `{ profile }`. |
| GET | `/p/:projectId/v1/profiles/:dataset/:user/content` | public dataset, or `content:read` | `{ profile, linked, documents, page, pageSize, total, pages, sort, order }`. |

- `:user` is a profile slug or a user id.
- Only profiles that are public in the project, and only their public fields. Not public and unknown are the same `404 not_found`.
- A private dataset needs a token: `401 unauthorized` without one, `403 forbidden` for a token without `content:read` on it.
- Anonymous answers on a public dataset are cached like queries, with an `ETag`.
- **GET `…/profiles/:dataset`**: by name. `page` and `pageSize` (default 100, max 500) page the list ([Paged lists](../http-api.md#paged-lists)).
- **GET `…/profiles/:dataset/:user/content`**: the author archive, from the published content the caller may read.
  - `linked`: documents whose top-level `user` fields name the person and that other documents reference (an author document).
  - `documents`: documents that name the person or reference a linked document, newest first. Each is `{ _id, _type, _createdAt, _updatedAt, title, slug? }`.
  - `type` (comma separated) filters `documents`. `page` and `pageSize` (default 50, max 200) page them. `total` counts before paging.

A profile:

```json
{
  "_type": "separe.profile",
  "_id": "usr_7z21w028qhj2f14yhcqj",
  "name": "Mira Novak",
  "avatar": { "url": "https://cms.example.com/v1/profiles/avatars/usjh7aXeymnPbg_p59FnA43s.webp" },
  "title": "Managing editor",
  "bio": "Plans the Journal and edits every post before it goes out.",
  "links": [{ "label": "Website", "url": "https://example.com/mira" }],
  "slug": "mira-novak",
  "public": true,
  "fields": { "expertise": ["Editorial workflow", "Content strategy"] },
  "updatedAt": "2026-11-17T16:07:14.461Z"
}
```

Fields the caller may not see are absent. `public` is absent in the website's view. An email address is never part of a profile.
