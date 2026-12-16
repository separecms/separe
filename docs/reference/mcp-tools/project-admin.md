---
updated: 2026-12-16
---

# MCP: schema and project administration

This page lists the MCP tools of the `schema`, `structure`, `settings`, `admin.*` and `ops.backups` groups, the tools for members and roles, the notification tools and the digest tools. For how tools are grouped, toolsets, results, errors and paging, read the [MCP tools reference](../mcp-tools.md).

**On this page**

- [schema](#schema)
- [structure](#structure)
- [settings](#settings)
- [admin.datasets and ops.copy](#admindatasets-and-opscopy)
- [admin.schema](#adminschema)
- [admin.tokens](#admintokens)
- [Members and roles](#members-and-roles)
- [Notifications to channels](#notifications-to-channels)
- [Digests](#digests)
- [ops.backups](#opsbackups)

## schema

| Tool | Permission | Purpose |
|---|---|---|
| `delete_type` (confirm) | `schema:write` | Delete a type (live edit). |
| `rename_field` (confirm) | `admin` | Rename a field in the schema and in every document. |
| `add_field_member` | `schema:write` | Add a block or section type (a plugin's, or the project's own) to an array field. |
| `create_form`, `update_form` | `schema:write` | Website forms ([forms](collaboration.md#forms)). |

- **`delete_type`** `{ name, force?, dryRun? }`: a live edit, like `upsert_type`. Returns the change list and impact. Documents of the type are kept. `force` is needed only when such documents exist.
- **`add_field_member`** `{ type, field, member, dryRun?, ifVersion? }`: lets the array field `field` of `type` accept the object type `member`, such as a plugin's block or section ([Custom blocks and sections](../../extending/custom-blocks-and-sections.md#4-add-them-to-a-field)).
  - It appends `{ "type": member }` to the field's `of`. A rich-text field then offers the type under Insert, and a page builder in Add section, with the type's thumbnail, variants and presets.
  - Adding a type the field already lists changes nothing (`already: true`).
  - The answer has the change list, not the type definition. `get_schema { type }` shows it.
  - Run it with `dryRun: true` first. While the code owns the schema, the dry run answers with `code`, the line to add in `separe.config.ts`, and the write answers `409 schema_managed_in_code`.
  - It is a live schema change like `upsert_type` (`destructiveHint`), so the autonomy floor holds it for a person at every level.
  - `ifVersion` refuses the write with `409 schema_type_changed` when the type changed since.
  - Errors: `404 not_found`, `400 field_not_array`, `409 plugin_type`, `409 member_name_conflict` (an inline member of the field has that name). Each has a hint that lists the fields that fit.
- **`rename_field`** `{ type, source, target, datasets?, schema?, dryRun? }`: a snapshot is taken first. `dryRun` reports how many documents change. `schema` defaults to `true`. A new name that is already in use is refused (`409 conflict`); a rename never merges two fields.
  - `from` is a field name or a path into groups and lists:

    ```text
    subtitle                 a top-level field
    seo.title                a field of a group (an object field)
    steps[].title            a field of each item of a list
    sections[hero].title     a list with several item types: the item type is named
    ```

  - `to` is the new name. The field stays where it is.
  - `type` may be a reusable group (an object type). The values move in every document type that uses or includes the group; `sites` in the result lists the places (`{ type, path }`).
  - What points at the field by name follows it: `preview.select`, `orderings`, a sibling slug's `options.source`, the `hidden`, `readOnly` and `required` conditions of siblings, `featuredImage`, `options.dates` and the `editor` option.
  - A path that goes through a reusable group is refused with a hint that names the group to rename on. With the schema in code: rename the field in code, deploy, then call it with `schema: false` to move the values.

Not tools (they only forwarded to one route), reached with `call_api`:

- **The whole schema at once**: `PUT /v1/projects/<project>/schema { schema: { types }, force?, dryRun? }` with `confirm: true` (dry run first). For one type, use `upsert_type`.
- **The saved versions**: `get_schema { format: "versions" }`; one version: `get_schema { version }`.
- **A preview of a rollup or formula** before `upsert_type`: `POST /v1/projects/<project>/schema/types/<type>/computed-preview { field, definition?, dataset?, id? }` answers `{ issues, groq, returns, sample, value }` ([Rollups and formulas](../../guides/notion-style-pages/connected-pages.md#rollups-and-formulas)). Nothing is written.
- **An AI proposal for a type** (AI module): `POST /v1/projects/<project>/schema/propose { prompt, type? }` answers `{ definition, mode, added, skipped, notes, problems, dryRun, owner, code }` and saves nothing. An agent that models content itself does not need it.

## structure

| Tool | Permission | Purpose |
|---|---|---|
| `get_structure` | `content:read` | The Structure, with coverage and problems. |
| `update_structure` (confirm to reset) | `admin` | Replace the Structure, or go back to the default (live edit). |

- **`get_structure`** `{ path?, dataset? }`: the Structure (`source: "default"` when generated from the schema), with:
  - `coverage`: the types it reaches and the ones it does not;
  - who last wrote it: `updatedAt`, `updatedBy`, `updatedVia`;
  - `problems`: stored items that name a missing document type (`code: "unknown_type"`, `path`, `hint`).

  With `path`, that pane resolved with its items, each with its JSON `source` path.
- **`update_structure`** `{ structure?, reset?, repair?, ifVersion?, dryRun? }`: a live edit (schema owner `live`). With the schema in code, `structure` in `separe.config.ts` deploys with `separe schema deploy`. Annotated destructive.
  - `structure` replaces the Structure. `structure_conflict` when `ifVersion` is stale.
  - `reset: true` goes back to the default generated from the schema. Run it with `dryRun: true` first, then with `confirm: true`. Earlier versions stay in the history.
  - `repair: true` with `reset` also resets a code-owned Structure that has problems (see `get_structure`). The next `separe schema deploy` sets it from code again.

## settings

| Tool | Permission | Purpose |
|---|---|---|
| `set_project_archived` (confirm to archive) | `admin` | Retire a project without deleting it, or bring it back. |

**`set_project_archived`** `{ archived, dryRun? }`:

- `archived: true` makes the project read-only (`project_archived` on writes) and hides it from lists. Reads and delivery keep working. Run it with `dryRun: true` first: it lists the effects. Then pass `confirm: true`.
- `archived: false` makes it writable again and shows it in lists. It needs no `confirm`.

See [Archiving a project](../../guides/access-control.md#archiving-a-project).

`get_settings` and `update_settings` are core tools ([Settings](settings.md#settings)). Recomputing URLs (`POST …/routes/rebuild`) goes through `call_api`.

## admin.datasets and ops.copy

The operations `get_dataset` lists in `operations`, each with its MCP tool. Load them with the `admin` toolset. `ops.copy` also covers Copy to another server (`POST /copy-to-server` through `call_api`).

| Tool | Group | Permission | Purpose |
|---|---|---|---|
| `copy_dataset` | `admin.datasets` | `admin` | Copy every document into a new dataset. Not destructive. |
| `refresh_search_index` | `admin` | `admin` | Start rebuilding the search index of a dataset, or of every dataset. Not destructive, idempotent. |
| `delete_dataset` (confirm) | `admin.datasets` | `admin` | Delete a dataset and everything in it. Destructive. |
| `update_dataset` | `admin.datasets` | `admin` | Create a dataset, or change its visibility, default flag or freeze. Not destructive, idempotent. |
| `promote_dataset` (confirm) | `ops.copy` | `admin` | Copy content into another dataset after a diff. Destructive, idempotent. |

- **`copy_dataset`** `{ target, visibility?, dryRun?, dataset? }`: `dataset` is the source. Drafts are included, and asset files are shared.
  - `dryRun: true` returns `{ dryRun, from, dataset, wouldCopy: { documents, assets, revisions, restricted } }` without creating it. Restricted documents keep their people in the copy.
  - A name that exists is `409 conflict`, and the hint names `promote_dataset`. An invalid name is `400 invalid_dataset`.
- **`promote_dataset`** `{ target, dataset?, mode?, deleteMissing?, ids?, redirects?, createTarget?, dryRun?, confirm? }`: the source is `dataset`. It carries the managed redirects unless `ids` is given or `redirects: false`, and reports `draftsLeft`, `redirects` (created, updated, conflicts) and `restricted` (documents that keep their people) as the [HTTP route](../http-api/datasets.md#backups-and-data-ops) does.
- **`refresh_search_index`** `{ dataset? }`: starts rebuilding the [search index](../../guides/search.md#the-index) from the documents, in place (searches keep finding every document), and answers at once: `{ ok, started: [names], datasets: [{ dataset, state, progress? }] }`. `call_api` `GET /v1/projects/<project>/search` reads the state again. Rarely needed: every write updates the index, and a schema change that affects search rebuilds it.
- **`delete_dataset`** `{ dataset, dryRun? }`: `dataset` is required.
  - `dryRun: true` reports `wouldDelete`: the documents, assets and revisions that would go.
  - Without `dryRun` the call needs `confirm: true`. It deletes the documents (drafts included), asset documents, revisions, releases and webhooks of the dataset.
  - The default dataset cannot be deleted (`400`). The hint says how to change the default.
- **`update_dataset`** `{ dataset?, create?, visibility?, default?, frozen?, note?, dryRun? }`: creates a dataset or changes one.
  - `create: "<name>"` makes a dataset, public unless `visibility: "private"` (`409 dataset_exists` when it exists). The other arguments then apply to it. Without `create` they change `dataset`.
  - `visibility` is `public` or `private`. `default: true` makes it the project default.
  - `frozen: true` refuses every write to the dataset with `409 dataset_frozen` until `frozen: false`. `note` says why. `frozen: false` also clears the freeze of an operation that stopped. `get_dataset` shows `dataset.frozen`. See [Datasets: Freeze a dataset](../../guides/datasets.md#freeze-a-dataset).
- **`promote_dataset`** `{ target, mode?, deleteMissing?, ids?, createTarget?, dryRun?, dataset? }`: `dataset` is the source.
  - `mode`: `published` (the default) copies the published documents and keeps the target's drafts. `all` makes the target an exact copy, drafts included.
  - `deleteMissing` removes published documents the source does not have. `ids` promotes only those documents. `createTarget: true` creates a missing target dataset.
  - `dryRun: true` returns the diff: `added`, `changed`, `removed` and a `sample` of 30 changes. Without `dryRun` the call needs `confirm: true`.
  - A safety snapshot of the target is taken first (`safetySnapshot`). Undo with `restore_snapshot`.

The same changes over HTTP, through `call_api`: `PATCH …/datasets/<name>` for visibility and the default dataset (`dryRun` supported), `POST …/datasets { name, visibility? }` for an empty dataset.

## admin.schema

| Tool | Permission | Purpose |
|---|---|---|
| `set_schema_owner` (confirm) | `admin` | Who owns the schema and the Structure. |
| `set_type_locked` (confirm to unlock) | `admin` | Lock or unlock a document type, also for a while. Destructive (unlocking makes content writable). Module `type_locks`. |

**`set_schema_owner`** `{ owner, dryRun? }`: `owner` is `code` or `live`. Same as `PUT /v1/projects/:projectId/schema/owner` (`separe api PUT schema/owner`).

- `live` takes a project without a repository over for editing in the Studio and with `upsert_type`. A later deploy from code then needs `--takeover`.
- Use it only on the user's explicit request, with a dry run first.

**`set_type_locked`** `{ type, locked?, until?, note?, reset?, dryRun? }`: the Studio's lock of a document type. Same as `PUT` and `DELETE /v1/projects/:projectId/type-locks/:type`.

- `locked: true` refuses every write to the type's documents with `409 document_type_locked`, for everyone; `note` says why.
- `locked: false` unlocks it. With `until` (an ISO time, at most 30 days ahead) it is locked again at that time by itself.
- `reset: true` removes the override: the schema's `options.locked` decides again.
- Unlocking (`locked: false` or `reset`) needs `confirm: true`; tell the user which type becomes writable and until when, with a dry run first.
- Reading the state needs no tool: `get_schema` marks locked types, and `call_api` `GET /v1/projects/:projectId/type-locks` says who and until when.

Load them with the `schema` toolset. See [Content modeling](../../guides/content-modeling/deploying.md#deploying-the-schema) and [Locked types](../../guides/content-modeling/deploying.md#locked-types).

## admin.tokens

| Tool | Permission | Purpose |
|---|---|---|
| `list_tokens` | `admin` | Tokens with their roles, scopes and policies, or one token. |
| `create_token` | `admin` | Create a token. The secret is returned once. |
| `update_token` | `admin` | Change limits, type scopes, the agent policy and the custom agent it acts as. |
| `revoke_token` (confirm) | `admin` | Delete a token. |

`list_tokens` and `revoke_token` take `scope`:

- `project` (the default): the project's API tokens (`tok_…`). Policy group `admin.tokens`.
- `instance`: [instance tokens](policies.md#instance-tokens) (`itk_…`, secret `tsi_…`), same as [`/v1/instance/tokens`](../http-api/projects.md#instance-tokens). Only an instance admin's personal agent token. Policy group `instance`. Agents list and revoke instance tokens but never create one.

The tools:

- **`list_tokens`** `{ scope?, id? }` and [paging](../mcp-tools.md#paging): each token with `role`, permissions, dataset scope, type scope (`types`), rate limit, agent policy, OAuth origin and `origin` (who created it). Secrets are never shown again after creation.
  - With `id`: that one token, same as `GET …/tokens/:id`. It adds who created it (`origin`, `originSummary`), its agent policy (`{ requireApproval }`) and a one-line `summary`.
  - `scope: "instance"`: every instance token, newest first, with its access (`read` or `ops`), `status` (`active`, `expired`, `revoked`), `expiresAt`, `organizations`, `types`, `allowedIps`, `rateLimit`, who created it, `lastUsedAt` and `lastUsedIp`.
- **`create_token`** `{ scope?, label?, role?, permissions?, datasets?, types?, rateLimit?, policy?, agentId? }`: returns the token and its secret, once.
  - `role`: `viewer` (the default), `contributor`, `editor`, `developer` or `admin`. `permissions` (advanced) is a custom list instead of a role.
  - `types` is the [type scope](../permissions.md#type-scope) `{ read, write }`. The default is `{ read: ["*"] }`: no private content.
  - `agentId`: the token acts as that custom agent ([Tokens that act as an agent](../../guides/custom-agents.md#tokens-that-act-as-an-agent)).
  - A token with admin (role `admin`, or `admin` in `permissions`) is for people (`403 human_required`): it would outlive the agent's session ([Credentials that can administer](../http-api/ai.md#credentials-that-can-administer)).
  - Never wider than the caller ([No escalation](policies.md#no-escalation)).
  - The usual agent token is a `contributor`: drafts and assets, no publishing.
  - `scope: "instance"` answers `403 human_required`: only people create instance tokens, in **Server admin › Security › Tokens** or with `separe-server tokens create --instance`.
- **`update_token`** `{ id, rateLimit?, types?, policy?, agentId? }`: same as `PATCH …/tokens/:id`. A key of `types` left out keeps its list.
  - Project tokens only, and not the token you are using.
  - `agentId` links the token to a custom agent. `null` removes the link. A credential that acts as an agent cannot link (`403 self_modification`).
  - A linked token lists and calls only the agent's tools. Another tool answers `tool_not_allowed`.
- **`revoke_token`** `{ scope?, id }`: clients using the token get `401` at once. A revoked instance token stays in the list as revoked for 90 days.

## Members and roles

Policy group `admin.members` (`organizations` with `scope: "organization"`). One set of tools for the project (the default) and, with `scope: "organization"` and `organizationId?`, its organization ([Organizations](instance.md#organizations)). They call the [member routes](../http-api/projects.md#members), so the same rules apply as over HTTP and in the Studio:

- They need `admin` in the project, except `list_roles` (`content:read`). A credential limited to datasets or document types never holds `admin`: it cannot invite or change roles.
- Only an owner gives or takes the owner role. A project always keeps at least one owner.
- Organization roles apply only in projects of their organization.
- Every change is in the activity log. Invite links are never returned to agents.

| Tool | Permission | Purpose |
|---|---|---|
| `list_members` | `admin` | The project's members, paged. |
| `list_roles` | `content:read` | Built-in, project and organization roles. |
| `update_members` (confirm to remove) | `admin` | One role for several people, or removal. |
| `invite_members` | `admin` | Invite up to 100 addresses with one role. |
| `upsert_role` | `admin` | Create or change a custom role. |
| `delete_role` (confirm) | `admin` | Delete a custom role, optionally moving its members. |

- **`list_members`** `{ scope?, organizationId?, page?, pageSize?, sort?, order?, role?, q? }`: same as `GET /v1/projects/:pid/members`.
  - `role` lists only the members with that role, by the same rules as [`GET …/members?role=`](../http-api/projects.md#filter-members-by-role): a built-in role, or a project or organization role by id or name. Another value is `unknown_role`.
  - Each member has `id`, `email`, `name`, `role` (the built-in role; `viewer` is the fallback of a custom role), `roleId` and `roleName` (a custom role), `roleSource` (`project` or `organization`), `twoFactor` and `joinedAt`.
- **`list_roles`**: `{ builtin, roles, organizationRoles }`. `roles` are the project's own custom roles, `organizationRoles` those of its organization, each with `source` and its members in this project.
- **`update_members`** `{ scope?, organizationId?, userIds, role?, remove?, projectIds?, dryRun? }`: same as [`PATCH /v1/projects/:pid/members`](../http-api/projects.md#bulk-member-changes).
  - `role` is a built-in role, a project role (`rol_…` or its name) or an organization role (`orl_…` or its name).
  - Call with `dryRun: true` first and show the preview: each person's `action` (`change`, `add`, `remove`, `unchanged`, `skip`), `from` and `to`, and the `problems`.
  - All or nothing: with a problem nothing changes (`403 forbidden`, `409 last_owner`, `404 not_member`).
  - `remove: true` needs `confirm: true`. A dry run is read-only for the agent policy.
  - With `scope: "organization"`, `projectIds` (a list or `"all"`) is required: the role applies in those projects of the organization, all or nothing per project.
- **`invite_members`** `{ scope?, organizationId?, emails, role?, projectIds?, projectRole?, dryRun? }`: same as [`POST /v1/projects/:pid/invitations`](../http-api/projects.md#bulk-invitations) with `emails`. `role` defaults to `editor`.
  - With `scope: "organization"`, `role` is the organization role (default `member`). `projectIds` (a list or `"all"`) with `projectRole` (default `editor`) also gives a role in those projects.
  - Each address gets a `status`: `invite`, `member`, `invited`, `invalid` or `rate_limited` (with `retryAfter`).
  - Without `dryRun`, one invitation email and one `invite.created` event per new address. More than 100 addresses: `400 too_many_addresses`.
- **`upsert_role`** `{ scope?, organizationId?, id?, name?, description?, permissions?, datasets?, types? }`: same as `POST` and `PATCH …/roles`.
  - Without `id` it creates a custom role. With `id` it changes one, and a field left out keeps its value.
  - `permissions` never include `admin`. `types` is a [type scope](../permissions.md#type-scope). Project roles (`rol_…`) may also limit `datasets`.
- **`delete_role`** `{ scope?, organizationId?, id, reassign? }` (`confirm: true`): `409 role_in_use` while it is assigned, with the people in `details`; `reassign` (a built-in role except owner, or another custom role) moves them first. Same as `DELETE …/roles/:id`.

Single changes (add one member, change one role, resend or revoke an invitation) go through `call_api` on `…/members` and `…/invitations`.

## Notifications to channels

The tools of the [notifications module](../../guides/notification-channels.md) (`notifications`), in the toolset `automations` and the policy group `admin.integrations` (`instance` and `organizations` for those scopes). Each takes `scope` (`project`, `organization` or `instance`) and `organizationId`, and runs the [HTTP routes](../http-api/automations-and-webhooks.md#notifications-to-channels) of that level, so the level's administrators may use them.

| Tool | Permission | Purpose |
|---|---|---|
| `list_notification_channels` | `admin` | The channels of a level, never their secrets. |
| `upsert_notification_channel` | `admin` | Create or change a channel (`dryRun` checks only). |
| `delete_notification_channel` (confirm) | `admin` | Delete a channel and its delivery log. |
| `test_notification_channel` | `admin` | Send a `Separe test: …` message now. |
| `list_notification_rules` | `admin` | The rules of a level, or (`actions: true`) the actions a rule can name. |
| `upsert_notification_rule` | `admin` | Create or change a rule; `dryRun: true` answers the preview. |
| `delete_notification_rule` (confirm) | `admin` | Delete a rule. |
| `list_notification_deliveries` | `admin` | The delivery log. |

- **`upsert_notification_channel`** `{ scope?, id?, name, kind, format?, url?, addresses?, provider?, numbers?, sender?, dailyCap?, accountSid?, authToken?, apiKey?, apiSecret?, token?, threads?, connectionId?, space?, rotateSecret?, enabled?, paused?, dryRun? }`: without `id` it creates a channel. Kind `chat` (a project's, with the [chat module](../../guides/chat-channels.md#post-activity-to-a-space)) takes `connectionId` and `space`. `url`, `authToken`, `apiSecret` and `token` are secrets: kept out of the audit log, never returned. A signed JSON channel answers its `signingSecret` once. `paused: false` resumes a channel that paused itself.
- **`test_notification_channel`** `{ scope?, id }`: answers `{ ok, status, response, error }`. It sends outside Separe (`openWorldHint`).
- **`upsert_notification_rule`** `{ scope?, id?, name, enabled?, filters, channels, template?, batchSeconds?, maxPerHour?, quietHours?, includePrivate?, dryRun? }`: `filters.action` is required (`document.published`, `forms.*`, `*`). Run it with `dryRun: true` first: `preview` lists which of the latest 50 entries match and the message each channel gets.
- **`list_notification_deliveries`** `{ scope?, channel?, rule?, status?, page?, pageSize? }`: newest first, 20 a page. Retry one with `call_api` (`POST …/notification-deliveries/<id>/retry`).

## Digests

The tools of the [digests module](../../guides/digests.md) (`digests`), in the toolset `email` and the policy group `admin.integrations` (`organizations` for that scope). Each takes `scope` (`project` or `organization`) and `organizationId`, and runs the [HTTP routes](../http-api/email.md#digests) of that level: project admins and organization administrators may use them.

| Tool | Permission | Purpose |
|---|---|---|
| `list_digest_sources` | `admin` | The sections a digest can have, with their settings schema. |
| `list_digests` | `admin` | The digests; with `id` one, with `runs: true` its history. |
| `upsert_digest` | `admin` | Create or change a digest; `dryRun: true` answers the preview and the next runs. |
| `delete_digest` (confirm) | `admin` | Delete a digest with its history. |
| `preview_digest` | `admin` | The email as you get it, or `as` one recipient. Sends nothing. |
| `send_digest` (confirm for a real send) | `admin` | `test: true` to you only; `dryRun: true` who would get it; otherwise send it now. |

- **`upsert_digest`** `{ scope?, id?, name, description?, dataset?, sections, recipients, schedule, skipWhenEmpty?, enabled?, dryRun? }`: the body of [a digest](../http-api/email.md#digests). Run it with `dryRun: true` first and read `preview.sections` (each section's outcome) and `nextRuns`.
- **`preview_digest`** `{ scope?, id, as? }`: a preview `as` a recipient is recorded in the activity log (`digest.previewed`).
- **`send_digest`** `{ scope?, id, test?, dryRun?, confirm? }`: a real send mails every recipient now (`openWorldHint`) and needs `confirm: true`; a test or a dry run does not.

## ops.backups

| Tool | Permission | Purpose |
|---|---|---|
| `create_snapshot` | `admin` | A point-in-time backup. |
| `list_snapshots` | `admin` | Snapshots, newest first. |
| `get_snapshot` | `admin` | One snapshot: what it holds, its sizes, who made it and its activity. |
| `restore_snapshot` (confirm) | `admin` | Restore the project, some datasets or some documents. |
| `prune_revisions` (confirm) | `admin` | Delete old revisions of one dataset. |

- **`create_snapshot`** `{ label?, datasets?, target? }`: every document including drafts, the schema, settings and asset files. The answer has `size { total, added }`.
- **`list_snapshots`** `{ target?, kind? }` and [paging](../mcp-tools.md#paging) (`pageSize` defaults to 30): each with its kind (`manual`, `scheduled`, `safety`, `deploy`, `migration`), label, `createdBy` (`{ kind: user | token | schedule | system, id, name }` or `null`), document counts, `assets` and `size { total, added }`.
  - `kind` filters: one kind or several, comma-separated, such as `"manual,scheduled"` without the server's own snapshots. An unknown kind is an error with a hint.
  - `size.total` is what a restore brings back; `size.added` is what the snapshot stored on its target (files are shared by the target's snapshots). Either is `null` when the index does not know it; `get_snapshot` fills it in.
  - A safety snapshot taken before a restore has `restoreOf { id, createdAt, label, exists }`.
- **`get_snapshot`** `{ id, target? }`: one snapshot, from the target that holds it when `target` is left out.
  - Its `datasets` (documents, drafts, files, comments), `discussions`, `schema { version, types }`, `compression`, `encrypted`, `missingAssets` (up to 50, with `missingAssetsTotal`), `assets` (a count), `schedule`, `restoreOf` and `sizes { added, total, data, files, documents }`.
  - `activity`: its events (created, copied, downloaded, restored, deleted, on any target), newest first, each with `action`, `summary`, `actor`, `via`, `outcome` and `ts`. A caller without `activity:read` gets `activity: null` and a hint.
- **`restore_snapshot`** `{ id, target?, datasets?, ids?, schema?, discussions?, redirects?, dryRun? }`: takes a safety snapshot first. Call with `dryRun: true`, show the diff, then call with `confirm: true`.
  - The restored documents' comments are replaced by the snapshot's. `datasets[].comments` counts them (`restored`, `skipped`, `removed`). See [Comments in a restore](../../self-hosting/backups-and-migration.md#comments-in-a-restore).
  - A restore of whole datasets (no `ids`) also brings back the project's [discussions](../../guides/discussions.md#backups-restores-and-exports) the snapshot holds that are gone, merged: nothing newer is removed. The answer counts them in `discussions { categories, discussions, posts, skipped, attachments }`. `discussions: false` leaves them alone ([Discussions in a restore](../../self-hosting/backups-and-migration.md#discussions-in-a-restore)).
  - It also puts back each restored dataset's redirects as the snapshot holds them (`datasets[].redirects { restored, removed, unchanged }`), so a promotion's safety snapshot undoes its redirect merge. `redirects: false` leaves them alone ([Redirects in a restore](../../self-hosting/backups-and-migration.md#redirects-in-a-restore)).
- **`prune_revisions`** `{ dataset?, days?, keepLast?, dryRun? }`: deletes old revisions by the project's retention settings (`settings.history`), or a stricter one-off `days` or `keepLast`. Documents never change. Same as `POST …/history/prune`. Destructive, idempotent.
  - `dryRun: true` reports what would go (`deleted`, per dataset, `protected`); the real call needs `confirm: true`.

Diffing, copying and deleting snapshots, backup targets and schedules, and NDJSON imports go through `call_api` ([HTTP API: backups and data ops](../http-api/datasets.md#backups-and-data-ops)). Archives are imported with `import_archive` ([content.write](content.md#contentwrite)).
