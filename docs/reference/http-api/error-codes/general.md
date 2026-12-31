---
updated: 2026-12-31
---

# Error codes: general, content and delivery

The error codes of settings, datasets, tokens, documents and publishing, validation, queries, the schema and delivery.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

## General, content and delivery

| Status | Code | Raised by |
|---|---|---|
| 400, 422 | `invalid_settings_file` | `PUT /v1/projects/:projectId/settings-file` with a file that is not a JSON object (`400`) or that has problems (`422`). |
| 403 | `env_reference_forbidden` | A settings change that adds or changes an `env:NAME` reference (CDN purge tokens and headers, a notification channel's secret), by someone who is not an instance admin, also in a settings-file push. |
| 409 | `dataset_frozen` | A write to a frozen dataset. |
| 409 | `dataset_exists` | `POST /v1/projects/:id/datasets` or MCP `update_dataset { create }` with the name of a dataset that exists. The hint says to change it with `PATCH …/datasets/<name>` or `update_dataset { dataset }`. |
| 403, 200 (MCP error) | `write_only_token` | A write-only token (`content:create` only, a website's form intake) that reads content, changes a document or opens the live stream (`403`), or calls a tool over MCP. |
| 409 | `document_type_locked` | A write to a document of a locked type. |
| 409 | `embargoed` | A publish of a document whose embargo time is still ahead, or a schedule or a release set before it. |
| 422 | `type_not_lockable` | Locking a form type. |
| 409 | `type_not_locked` | A temporary unlock (`until`) of a type that nothing locks. |
| 422 | `until_in_past` | A temporary unlock whose `until` has passed. |
| 422 | `until_too_far` | A temporary unlock more than 30 days ahead. |
| 409 | `freeze_lost` | An operation (promote, restore, a migration) lost its freeze while it ran: an admin changed or lifted it, or its renewal failed. It stops writing. Check the dataset, then run the operation again. |
| 400 | `bad_request` | Invalid JSON, missing required fields, unknown permission, bad dataset name, `?confirm` missing. |
| 400 | `invalid_text` | A request body with the character U+0000 (a NUL, `%00`). |
| 400 | `query_parse_error` | GROQ-lite syntax error, a missing parameter or an unknown function. The last two name the case in `details.reason` (`missing_param`, `unknown_function`) and `details.name`, with a hint for it. |
| 400 | `param_too_large` | A query parameter over 64 KB of JSON. |
| 400 | `param_reserved` | A query parameter named `identity`: `$identity` is set by the server ([GROQ-lite: identity](../../groq-lite.md#identity)). |
| 400 | `invalid_cache_settings` | Invalid `settings.cache` (with a hint). |
| 400 | `invalid_media_settings` | Invalid `settings.media`; `details.setting` names the key, the hint lists every media setting and its range. |
| 400 | `invalid_analytics_settings` | Invalid `settings.analytics`, including alert rules and unknown webhook ids, and `ip`, which the client details settings decide (with a hint). |
| 400 | `invalid_dashboard` | A project dashboard's definition of the wrong shape (`PUT /v1/dashboards/project/<project>/definition`, or `settings.dashboard` in a settings file, an archive or a snapshot): an unknown key, no sections or more than 12, more than 24 widgets in a section or 48 in all, a width outside 3–12, a title longer than 80 characters, a key used twice, or a widget that cannot repeat placed twice (`details.path`; with a hint). |
| 400 | `invalid_map_settings` | Invalid `settings.map`: an unknown key, a style that is not an https URL (http only for localhost), an origin that is not https, or an API key with spaces (with a hint). |
| 400 | `invalid_content_settings` | Invalid `settings.content`: not an object, an unknown key, or `pinned` that is not a list of at most 10 document type names (with a hint). |
| 400 | `invalid_member_settings` | Invalid `settings.members`: not an object, an unknown key, or `showEmails` that is not `true` or `false` (with a hint). |
| 400 | `invalid_history_settings` | Invalid `settings.history`, or bad `days` / `keepLast` for a retention run (with a hint). |
| 400 | `confirmation_required` | Destructive calls: one sent without its confirmation (`?confirm=<projectId>` on `DELETE …/analytics`; `confirm: true` on MCP tools and on destructive `call_api` calls). For a restore, see [Server backups](operations.md#server-backup-error-codes). |
| 400 | `no_alert_channels` | `POST …/analytics/alerts/test` without alert emails or webhooks. |
| 500 | `pg_driver_missing`, `database_unavailable`, `database_url_invalid`, `database_ca_invalid`, `s3_url_invalid`, `s3_misconfigured`, `s3_unavailable` | Server start. `s3_misconfigured` is also `400` when a server backup that holds S3 media is restored without `SEPARE_S3_URL`. |
| 409 | `target_not_empty` | `separe instance move`: the Postgres database or schema already has data. |
| 500 | `setup_token_weak` | Server start: a weak `SEPARE_SETUP_TOKEN` while the public URL is not local ([The setup token](../../../self-hosting/install-and-configure.md#the-setup-token)). |
| 400 | `invalid_dataset`, `invalid_time_zone` | `POST /v1/projects`, `POST /v1/projects/:id/datasets`, `POST /v1/auth/setup`: a dataset name that is not lowercase letters, digits, `-` and `_`. |
| 404 | `module_disabled` | A route of a module that is off for the instance, the organization or the project (`details.module`), such as the AI or form routes. |
| 400 | `not_a_module` | A module switch (`PATCH …/modules`, `update_settings` section `modules`, `separe-server instance on`/`off`) that names `calendar`, `type_locks`, `preview_links`, `magic_link`, `reach_probe`, `client_details` or `knowledge`. They are core, set on their own page or removed: `details.names` lists them, `details.modules` the modules, and `hint` says where each one is set. Nothing is changed. See [Not modules](../../../self-hosting/modules.md#not-modules). |
| 403, 413, 502, 504 | `plugin_host_not_allowed`, `plugin_private_asset`, `plugin_no_principal`, `plugin_fetch_failed`, `plugin_fetch_timeout` | Plugin API 2 context services, raised inside plugin routes and tools; see [Plugin API: error codes](../../plugin-api/packaging.md#error-codes). |
| 400 | `unknown_check` | `GET /v1/instance/doctor?only=` with a check id that does not exist (`details.checks` lists them). |
| 404 | `file_move_not_found` | `POST /v1/instance/file-moves/retry` with an id that is not waiting (a finished move is no longer listed; `details.ids`). |
| 400 | `onboarding_needs_user` | `PUT /v1/projects/:id/onboarding` with a credential that acts for no user. |
| 400, 409, 500 | `init_invalid_config`, `init_env_exists`, `init_file_exists`, `init_check_failed`, `init_failed` | `separe init` (printed as JSON with `--json`). |
| 400 | `invalid_firewall_settings` | Invalid firewall mode, preset, rule or auto-ban setting; `details.errors[]` lists `{ path, message }`. |
| 400 | `firewall_geoip_unavailable` | A `country` condition on the CMS layer without `SEPARE_GEOIP_DB`. |
| 400 | `firewall_self_lockout` | The firewall change would block the caller or an owner/admin session (`details.problems[]`). |
| 400 | `invalid_firewall_test`, `invalid_firewall_ban`, `invalid_firewall_report` | Bad input to the firewall test console, bans or website report. |
| 400 | `invalid_firewall_lists` | A curated lists document failed validation (unknown list, unsafe pattern, a pattern that matches ordinary browsers or search engines, bad version). |
| 400 | `unsupported` | The operation is not available here. |
| 400 | `firewall_lists_url_missing` | A lists update without a document while `SEPARE_FIREWALL_LISTS_URL` is not set, or a check while no public source is selected and no URL is set. |
| 409 | `firewall_lists_outdated` | The lists document is not newer than the active lists (pass `force: true`) or older than the lists built into the release. |
| 400, 502 | `firewall_lists_fetch_failed` | `SEPARE_FIREWALL_LISTS_URL` or a public list source is not an HTTPS URL (`400`), or its download failed (`502`: private address, timeout, too large, non-200, not JSON). The active lists stay. |
| 400 | `invalid_firewall_list_sources` | Unknown public list source, a malformed `checkId`, or an unknown field on the list-source routes. |
| 409 | `firewall_lists_check_expired` | The list check to apply is older than an hour, not the latest one, already applied, or the lists changed since; check again. |
| 400 | `invalid_id` | Malformed document id. |
| 400 | `invalid_patch`, `invalid_path` | Bad patch operations or paths, also an `insert` anchored on a `_key` the array does not have. |
| 400 | `document_too_deep` | A document, patch or mutation nested more than 64 levels deep. |
| 400 | `invalid_url` | Bad, non-http(s) or unresolvable URL on import, webhook or backup target. |
| 400 | `private_address` | Import, webhook or backup-target URL that resolves to a private, loopback or link-local address (see [Security: outbound requests](../../../self-hosting/security.md#outbound-requests-ssrf)). |
| 400 | `path_not_allowed` | Backup targets: a local target inside the data directory (`403` outside `SEPARE_BACKUP_ROOTS/<projectId>`). For `call_api`, see [Agents](ai-and-mcp.md#agents-ai-actions-and-mcp). |
| 400 | `empty_upload` | Upload without bytes. |
| 400 | `invalid_asset_field` | Asset metadata of the wrong type or too long, or a field that cannot be edited. |
| 400, 404 | `invalid_ticket` | Invite or reset ticket expired or used (`404` from `POST /v1/auth/accept-invite/check`). |
| 404 | `invalid_unsubscribe_link` | A one-click unsubscribe link that is incomplete, changed or names an unknown kind ([Emails reference](../../emails.md#one-click-unsubscribe)). |
| 400 | `mt_not_configured` | Translation job with the AI provider (`llm`) while it is not ready: no LLM in Server admin › AI, the project not allowed to use the server's models, or the caller may not use AI. |
| 401 | `unauthorized` | No credentials where they are needed. A valid credential that is not enough (a project token on an instance route) gets `403 forbidden`. |
| 401 | `invalid_token` | Unknown or expired bearer token (also expired or revoked instance tokens). |
| 401 | `token_requires_mcp` | A valid personal agent token (`tsu_…`) or an OAuth token issued for the MCP server, sent to the HTTP API. Use it on `/mcp` (`details.mcpUrl`; `call_api` there reaches the HTTP routes), sign in with `npx separe login --url <server>` for the HTTP API, or send a project token. |
| 400 | `expiry_required` | Creating an instance token without `expiresInDays` (1 to 365). |
| 400 | `unknown_scope` | Creating an instance token with a scope that is not `read` or `ops` (`details.allowed`). |
| 403 | `ip_not_allowed` | An instance token, or a token of a custom MCP server, used from an address outside its IP allowlist. Add the address (a new token), or call from an allowed address. |
| 403 | `human_required` | Any route: an agent or token tries an action reserved for people. For `decide_task`, see [Agents](ai-and-mcp.md#agents-ai-actions-and-mcp). |
| 403 | `self_modification` | A credential changing its own policy or limits. |
| 400 | `unknown_role` | Creating a token with a role that is not `viewer`, `contributor`, `editor`, `developer` or `admin`. |
| 401 | `invalid_credentials` | Wrong email or password (also `403` when the current password is wrong on `PATCH /v1/auth/me`). |
| 403 | `private_field_forbidden` | A write without `content:private-fields` that changes or removes the value of a [private field](../../schema/fields.md#private-fields). `details.fields` names the fields, `details.type` the type, `details.required` the permission. Leave the fields out (their stored values are kept), or write with a role or token that has the permission. |
| 403 | `forbidden` | Missing permission; `details.required` names it (`content:publish`, `admin`, `owner`, `instance:admin`, `dataset:<name>`). Also a create with the id of a document the credential cannot read ("This credential may not write document <id>"). Only callers in the project get it: anyone outside gets `404 not_found` ([Projects a caller cannot see](../../../self-hosting/security.md#projects-a-caller-cannot-see)). |
| 403 | `csrf` | Cookie-authenticated write without a valid `X-CSRF-Token`. |
| 403 | `cors` | Browser origin not in the project's CORS list, or a wildcard origin used with a token. |
| 403 | `invalid_setup_token` | Wrong setup token. The hint says where this server's token is. |
| 403 | `cross_origin` | Sign-in, setup, invitation, reset or email-confirmation `POST` from another origin. |
| 403 | `host_not_allowed` | `Host` header not allowed by `SEPARE_ALLOWED_HOSTS`. |
| 403 | `instance_admin_required` | Backup targets that reach the server (`local`, `rclone`, `env:` references) set by a project admin; changing your own email address (`POST /v1/auth/email`) without being an instance admin. |
| 403 | `secret_env_forbidden` | An `env:` reference to one of Separe's own secrets, or outside `SEPARE_TARGET_ENV_ALLOW`. |
| 404 | `not_found` | Unknown route, project, dataset, document, type, revision, webhook or asset; bad API version. Also every refusal or malformed request of a caller outside the project (not a member, a token of another project, an organization token of another organization), on the management and the delivery API: "Project <id> not found", the answer for an unknown id ([Projects a caller cannot see](../../../self-hosting/security.md#projects-a-caller-cannot-see)). |
| 404 | `skill_not_found`, `skill_file_not_found` | `/v1/skills/:name` with an unknown skill or file. |
| 409 | `already_setup` | Setup after the first user exists. |
| 409 | `user_exists` | Creating a user with an existing email. |
| 409 | `document_exists` | Creating an existing document; restoring a Trash item whose id exists again (the item is removed). |
| 409 | `restore_conflict` | A Trash restore that would publish a document another document's slug or URL now clashes with (`details.errors`, `details.cause`). A restore of fields or a block from a revision of another type. |
| 404 | `block_missing` | A restore of one block (`block: { field, key }`) from a revision that has no such block. |
| 409 | `asset_file_missing` | Restoring a media file from the Trash whose stored file is gone. Upload it again. |
| 409 | `revision_mismatch` | `ifRevisionID` / `ifDraftRevisionId` mismatch (also a release version's `ifRevisionID`). |
| 404 | `release_not_found`, `version_not_found`, `schedule_not_found` | Unknown release (also in a `release:` perspective), document not in the release, unknown document schedule. |
| 409 | `release_exists` | Creating a release with an id that exists. |
| 409 | `release_state` | The release's state does not allow it (`details.state`): editing a published release, publishing an archived one, deleting a release that is not archived. |
| 409 | `release_locked` | Changing the documents or schedule of a scheduled release (unschedule first). |
| 400 | `duplicate_document` | One release write lists the same document twice (MCP `add_to_release` with `documents`). |
| 409 | `revision_missing` | Revert needs a revision that no longer exists. |
| 400–504 | automation codes | See [Automation errors](../automations-and-webhooks.md#automation-errors): every code the automation routes and runs return. |
| 409 | `nothing_to_revert`, `schedule_state` | Revert with nothing to restore; cancelling a schedule that already ran. |
| 422 | `release_empty` | Publishing a release without documents, or drafting the summary of one. |
| 422 | `summary_too_long` | A release summary over 8,000 characters (`sanity.action.release.edit`, `metadata.summary`). |
| 422 | `release_invalid` | Scheduling a release that would not publish (`details` lists the documents and errors). |
| 422 | `publish_at_required`, `publish_at_in_past`, `invalid_date`, `invalid_timezone` | Scheduling without a time, with a past time, a malformed date or an unknown IANA zone. |
| 422 | `invalid_release_type`, `title_required`, `not_published`, `nothing_to_publish`, `invalid_version` | Bad release input; unpublishing an unpublished document, or starting a version from its published content; scheduling a publish without a draft. |
| 422 | `scheduling_disabled` | Scheduling a document whose type sets `options.schedule: false` ([Type options](../../schema/types.md#type-options)); publish it now or use a release. |
| 409 | `reference_integrity` | Unpublishing or deleting a referenced document or asset. |
| 409 | `replace_same_file` | Replacing an asset with identical bytes. |
| 409 | `not_current_version`, `already_current`, `version_deleted`, `version_conflict` | Restoring or replacing a [version](../../../guides/images-and-media/library.md#versions) that does not fit (below). |
| 409 | `optimization_disabled` | Optimize while `settings.media.upload.resize` is off, or the delivered rendition while `settings.media.delivery.optimize` is off (the hint names the setting). |
| 400 | `invalid_warm_request` | Warming image sizes (`POST …/assets/:dataset/warm`) without exactly one of `documentId`, `assetIds` and `all`, or with more than 1000 asset ids. |
| 409 | `nothing_to_optimize` | Optimize on an image that is within the limit, already optimized, animated, a GIF or an SVG. |
| 400 | `invalid_edit` | An [image edit](../../../guides/images-and-media/library.md#editing-an-image) with a bad operation: a rotation that is not a multiple of 90, a crop outside the image, an unknown operation (`details.field`). |
| 400 | `nothing_to_edit` | An image edit that would not change the image: no operation, a crop of the whole image, a scale that would enlarge it, or a flip of a symmetric image. |
| 422 | `image_not_editable` | An image edit of an SVG, an animated image or an unreadable file (`details.reason`: `svg`, `animated`, `format` or `unreadable`). |
| 409 | `schema_managed_in_code` | A live schema or Structure write while the code owns the schema. |
| 409 | `schema_managed_live` | `POST …/schema/deploy` while an admin edits the schema live. |
| 409 | `dashboard_managed_in_code` | A live write to the project dashboard while code owns it. |
| — | `dashboard_managed_live` | The `dashboard` part of `POST …/schema/deploy` while an admin arranges the dashboard in the Studio. |
| 409 | `schema_breaking_change` | Breaking schema change that would make existing documents fail validation, sent without `force` (`details.forceRequired`, `details.impact`). |
| 409 | `schema_type_changed` | `PUT …/schema/types/:name?ifVersion=` or `upsert_type { ifVersion }`: the type was changed after that schema version (`details.version`, `details.changedBy`). Read it again and reapply the change. |
| 409 | `transaction_exists` | Reused `transactionId`. |
| 400 | `invalid_transaction_id` | A `transactionId` that is not a string of 1 to 128 letters, digits, `.`, `_`, `:` or `-`. |
| 409 | `type_change` | Changing a document's `_type`. |
| 409 | `site_in_use`, `locale_in_use` | Removing a site or locale that content still uses. |
| 400 | `invalid_sitemap_base` | `?base=` of a sitemap is not a plain path or a URL on the site. |
| 409 | `translation_integrity` | Deleting a source document that still has translations. |
| 422 | `view_invalid` | A [saved view](../datasets.md#saved-views) that does not fit the schema (`details.path`, such as `groupBy`; the hint lists what fits). |
| 422 | `upsert_field_not_unique` | [Upsert](../documents.md#upsert-and-csv-import) `matchBy` names a field without `"validation": { "unique": true }` (slugs are unique by default). |
| 422 | `upsert_failed` | Some documents of an upsert have errors, so nothing was written (`details`: `{ index, code, message, path? }` per error). Fix them, or send `skipErrors: true`. |
| 422 | `upsert_not_supported` | An upsert or CSV import into a form type (submissions arrive through the form) or a singleton. |
| 400 | `csv_invalid` | A [CSV import](../documents.md#upsert-and-csv-import) the server cannot map. |
| 422 | `terms_import_failed` | A term import (`POST …/taxonomies/:dataset/:taxonomy/import`, MCP `upsert_terms`) has errors, so nothing was imported. `details` is the import report (`rows`, `errors[]` with `row` and `column`, `dryRun: false`, `written: 0`). Fix the rows, or send `skipErrors: true`. A dry run answers 200 with the same `errors[]`. |
| 422 | `csv_import_failed` | Some CSV rows have errors, so nothing was imported (`details`: `{ row, errors }` per row; `row` is the line number). Fix them, or send `skipErrors: true`. |
| 404 | `view_not_found` | No such saved view, or a view of a type outside your read scope. |
| 409 | `pin_limit` | An 8th [pin](../datasets.md#pins): at most 7 per person and project. Unpin one first (`DELETE /v1/views/pin/:id`, MCP `delete_view` with `kind: "pin"`). |
| 422 | `pin_target_invalid` | A [pin](../datasets.md#pins) target that is not `doc:<type>/<id>`, `view:<type>/<view id>`, `place:<path>` or `tool:<id>`, or a document or type you cannot read (`details.target`). |
| 400 | `view_needs_page` | The view (or a linked view's own filters) uses `"@page"`, and the rows were read without `page` (`details.field`). |
| 404 | `page_not_found` | The rows' `page` is not a document you can read (or not saved yet). |
| 409 | `page_has_children` | Deleting a page of a [tree type](../../../guides/knowledge-base.md) that still has child pages (`details.children`). |
| 409 | `translation_exists` | Creating a second translation in the same language. |
| 400 | `preview_unavailable` | Preview of a private type or a [private document](../../../guides/access-control/private-content.md#private-documents) (they never reach the website). |
| 403 | `preview_not_allowed` | A draft-mode token for a role or token limited to some document types (draft mode on the website shows every draft it renders). |
| 409 | `preview_secret_missing` | A draft-mode token without a preview secret in the project (set `settings.preview.secret`). |
| 409 | `redirect_exists` | A managed redirect from the same source, match and scope already exists (`details.id`). |
| 409 | `redirect_loop` | The redirect would create a loop (`details.loops[]: { ids, paths }`). |
| 413 | `too_large` | Upload over the size limit, remote file too large, more than 1000 mutations, more than 1000 documents and assets in one document import. |
| 413 | `asset_too_large` | Upload over the `maxSize` a field allows (query `maxSize`). |
| 415 | `unsupported_media_type` | Image upload that is not an image, or unreadable dimensions; thumbnail that is not PNG, JPEG or WebP. |
| 415 | `invalid_svg` | Malformed SVG, no `<svg>` root, or too complex. |
| 400 | `invalid_brand_image` | A [brand image](../projects.md#brand) breaks a rule: `details.rule` is `square`, `min_size`, `min_height`, `max_size`, `dimensions` or `unreadable`, with `details.slot`; the hint gives the slot's rules. |
| 422 | `invalid_image` | An image upload (or a file's thumbnail) whose bytes do not decode: the file is damaged or cut short. `details.reason` has the decoder's message. Export the image again, or upload another file. |
| 415 | `asset_type_not_accepted` | Upload whose detected type is not in the `accept` list. |
| 422 | `validation_failed` | Document or form submission validation; `details[]` has one issue per error ([envelope and codes](../../validation-codes.md#when-issues-block-a-write)). |
| 422 | `field_not_in_schema` | A strict write by an agent (an MCP tool call or an AI run) sets a field the schema of the type does not have. |
| 422 | `invalid_schema` | Schema meta-validation. |
| 422 | `unknown_type` | Type not in the schema. |
| 422 | `invalid_type` | Import and restore: a document with a `_type` that is not a valid type name. For a Notion import, see [Backups](operations.md#backups-snapshots-and-data-ops). |
| 422 | `query_too_expensive` | Query over its evaluation budget (`SEPARE_QUERY_BUDGET`) or result size (`SEPARE_QUERY_MAX_RESULT_MB`). |
| 422 | `query_too_deep` | Query nested more than 64 levels, or a chain of more than 1,024 operators (`a.b.c…`, `a \|\| b \|\| c…`). |
| 422 | `singleton_id` | Singleton id is not the type name. |
| 422 | `cannot_duplicate_singleton` | `separe.action.document.duplicate` on a singleton. |
| 400 | `invalid_visibility` | A `_visibility` or visibility action value other than `"public"`, `"private"` or `null`. |
| 403 | `visibility_hides_document` | `separe.action.document.visibility` would make a document private for a token or role that does not read the private documents of its type. |
| 422 | `visibility_not_per_document` | `separe.action.document.visibility` on a type without `perDocumentVisibility` ([Private documents](../../../guides/access-control/private-content.md#private-documents)). |
| 422 | `asset_readonly` | Creating asset documents through mutations. |
| 422, 400 | `invalid_settings` | Invalid sites or languages (`i18n`) in settings, or a key that is not a setting (`locales`, `defaultLocale`, `fallbacks`: languages are `settings.i18n`). |
| 422 | `not_translatable` | `translate` on a type without document-level i18n. |
| 422 | `invalid_redirect` | Bad redirect (`details[]: { field, message, line? }`); CSV imports list every invalid line. |
| 422 | `invalid_csv` | Redirect CSV without a header row naming `from` and `to`. |
| 422 | `invalid_dictionary` | Bad dictionary key, language or message (`details[]: { path, message }`). |
| 409 | `dictionary_new_limit` | Registering more keys would leave over 1000 auto-registered keys waiting for review. |
| 422 | `not_localized`, `not_synced`, `not_a_translation` | `copy_locale_values` on a type without localized fields; `set_translation_sync` on a type without `translationSync` or on a source document. |
| 409 | `project_trash_busy` | Somebody restores or deletes this [deleted project](../projects.md#deleted-projects) right now. Look at the list again in a moment. |
| 409 | `project_deleting` | Restoring a project whose final deletion has begun. A snapshot or a server backup may still hold it. |
| 502 | `snapshots_not_deleted` | Deleting a project for good with its snapshots: a target did not answer (`details.targets`). Nothing of the project was deleted. Try again, or leave the snapshots. |
| 502 | `project_delete_unfinished` | The final deletion began and could not finish. The server tries again every hour; nothing else to do. |
| 409 | `project_archived` | Write to an archived project (`details.projectId`); the hint says how to unarchive. Reads and delivery are not affected. |
| 409 | `job_finished`, `job_running`, `item_not_waiting`, `item_not_in_review` | Translation job or item in the wrong state for cancel, resume, submit or review. |
| 409 | `glossary_term_exists` | Glossary term already exists for the source locale. |
| 413 | `payload_too_large` | A request body over `SEPARE_MAX_BODY_MB` (default 32 MB; uploads and archive imports have their own limits). |
| 422 | `unknown_locale` | A locale that is not a project locale (jobs, glossary). |
| 422 | `no_target_locales`, `nothing_to_translate`, `too_many_items` | A translation job with nothing to do or more than 5000 document translations. |
| 422 | `translation_incomplete`, `glossary_empty` | Submitted translations miss segments; a glossary term without translations. |
| 404 | `unknown_provider` | Unknown translation provider. |
| 502 | `mt_provider_error` | The translation model answered with the wrong number of translations. |
| 422 | `embed_provider_not_allowed` | Embed URL from a provider outside `providers`. |
| 422 | `embed_not_embeddable` | The provider says the post does not exist, is private or may not be embedded; use another link or save `{ url }` only. |
| 422 | `embed_token_required` | Instagram or Facebook refused a request without a Meta app token; set one in Settings › Media › Embeds and maps. |
| 422 | `invalid_embed_settings` | A Meta app token that is not 10–512 characters without spaces, or an unknown embed setting. |
| 502 | `embed_failed`, `geocode_failed` | oEmbed / geocoding upstream failure (timeout, bad response). |
| 503 | `geocode_disabled` | Address search is off on this server (Server admin › Site address › Address search). |
| 422 | `invalid_geocode_settings` | `PATCH /v1/instance/geocode` with a value that is not a setting: an unknown key, `enabled` that is not true or false, a `url` that is not a plain http(s) URL. `details.field` names it. |
| 422 | `invalid_search_engine_settings` | `PATCH /v1/instance/search-engines` with an unknown key, or `hideMedia` that is not true or false. `details.field` names it. |
| 403 | `type_not_allowed` | A write to a type outside `types.write`, or a token or role granting types beyond your own scope. |
| 403 | `document_out_of_scope` | The document does not match the caller's [write scope](../../permissions.md#write-scope), or would stop matching it (`details.when`: `before` or `after`). |
| 403 | `field_not_writable` | The change touches fields or languages outside the write scope. `details.fields` names the fields. |
| 403 | `publish_out_of_scope` | The draft holds changes to fields or languages the caller may not change, so publishing would publish them too. `details.fields` names the fields. |
| 422 | `invalid_write_filter` | The `filter` of a write scope cannot be read, is too long, uses something a write filter cannot, or asks for `identity()` where nobody is behind the limit (a project token, an AI agent). `details.position` and `details.allowed` help to fix it. |
| 422 | `write_scope_not_available` | A write scope together with a permission that could change or avoid it. `details.permissions` names them. |
| 422, 502, 503 | `agent_*` | AI action failures: see [Agents, AI actions and MCP](ai-and-mcp.md#agents-ai-actions-and-mcp). |
| 429 | `rate_limited` | Too many failed logins (per client and email, per email, or per network across accounts: `details.scope: "network"`), a token over its rate limit, or too many embed / geocode requests (with `Retry-After`). |
| 403 | `firewall_blocked` | A firewall rule blocked the request (`details.ruleId`). |
| 403 | `firewall_banned` | The client address is banned (auto-ban or manual), with `Retry-After`. |
| 429 | `too_many_connections` | Too many open [live content](../querying.md#live-content) streams and waiting `wait_for_changes` calls for one token, user or client IP, or for the instance (`Retry-After: 10` on the stream). |
| 429 | `query_rate_limited` | An anonymous network (IPv4 address or IPv6 /64) used its evaluation time for uncached queries (`Retry-After`). Use a read token, or wait ([Anonymous query budget](../querying.md#querying)). |
| 429 | `firewall_rate_limited` | A firewall rate limit is used up (`Retry-After`, `X-RateLimit-*`). |
| 500 | `internal_error` | Unexpected server error (logged). |
| 500 | `recovery_incomplete` | An account recovery could not revoke the agent credentials (a database error). Nothing of them changed: retry with **Sign out everywhere** ([Account recovery](../ai.md#account-recovery)). |
| 503 | `database_connection_lost` | Postgres: the connection dropped inside a transaction. Nothing of it was written; retry. |
| 502 | `fetch_failed` | URL import got a non-2xx response. |

- **`env_reference_forbidden`**: `details.paths` lists them. Ask an instance admin, or leave them out of the change.
- **`write_only_token`**: It has no MCP tools; the hint names the route it uses.
- **`module_disabled`**: A module whose required module is off is off too: `details.requires` names it (`agents` needs `ai`) and the hint says how to turn it on. See [Modules](../../../self-hosting/modules.md).
- **`unknown_role`**: Or giving a member, an invitation or a bulk change a role the project does not know: an organization role of another organization included (`details.allowed`).
- **`revision_mismatch`**: Also a write that started from a version another process (the CLI, a second server) replaced meanwhile: `details.reason` is `changed_elsewhere`, `details.documents` lists the ids, nothing was written; read again and retry.
- **`upsert_field_not_unique`**: The hint lists the unique fields. Add the rule to the schema, or match by another field.
- **`csv_invalid`**: An empty file, no column mapped to a field, a mapping to an unknown field, read-only field or locale, two columns for one field, or `matchBy` without its column. The hint says what to change.
- **`field_not_in_schema`**: `details[]`: `documentId`, `type`, `path`, `keyedPath`, `didYouMean` (the nearest field name), `fields` (the field names at that level). Nothing is written. Fix the name, or `unset` a stored value ([Fields the schema does not have](../../validation-codes.md#fields-the-schema-does-not-have)).
- **`visibility_hides_document`**: `details`: `id`, `type` ([Tokens and private data](../../../guides/access-control/private-content.md#tokens-and-private-data)).
- **`invalid_settings`**: `400` from the MCP tool `update_settings` for a bad `cors` section.
- **Versions** ([versions](../../../guides/images-and-media/library.md#versions)):
  - `not_current_version`: restoring or replacing a version other than the file in use (`details.current` names it);
  - `already_current`: restoring the file in use;
  - `version_deleted`: restoring a version that was deleted;
  - `version_conflict`: replacing with a file that belongs to another file's versions.

- **`invalid_settings_file`**: `details.problems` lists each one with its path, code and hint (unknown keys, secrets, unknown plugins or datasets, invalid values). Nothing was written. Fix the file and run the dry run again.
- **`dataset_frozen`**: every write to a [frozen dataset](../../../guides/datasets.md#freeze-a-dataset), dry runs, deleting it and operations into it included.
  - `details.frozen` is `{ at, reason, until? }`. `GET …/datasets/:name` says who froze it and why.
  - Fix: an admin unfreezes it (`PATCH …/datasets/:name { "frozen": false }`, MCP `update_dataset`). An operation's freeze ends with the operation.
- **`document_type_locked`**: every write to a document of a [locked type](../../../guides/content-modeling/deploying.md#locked-types), for everyone, dry runs, imports and promotions included. Scheduled publishes and releases that reach it fail with this code in their status.
  - `details` is `{ type, source }`: `source` is `"schema"` (`options.locked`) or `"studio"` (an admin's lock).
  - `GET /v1/projects/:projectId/type-locks` says who locked it and why.
  - Fix: a project admin unlocks the type (`PUT …/type-locks/:type { "locked": false }`, with `until` for a while), MCP `set_type_locked`, or **Unlock…** in the Studio.
- **`embargoed`**: a document whose [embargo](../../../guides/drafts-and-publishing.md#embargoes) time (`options.embargo`) is still ahead cannot become published, by any route. A schedule or a release set before the embargo is refused too, and a scheduled run that meets a later embargo fails with this code in its status.
  - `details` is `{ type, id, field, until }`; a schedule or a release adds `at` (its time); a release with several embargoed documents adds `documents` (each `{ type, id, field, until }`).
  - Fix: schedule the publish at or after `until` (`POST /p/:projectId/v1/schedules/:dataset`, MCP `schedule_document`, or a release scheduled then), or change the embargo field. There is no override.
- **`type_not_lockable`**, **`type_not_locked`**, **`until_in_past`**, **`until_too_far`**: a refused change of a type lock (`PUT /v1/projects/:projectId/type-locks/:type`). Form types cannot be locked; a temporary unlock needs a locked type and an `until` in the next 30 days.
- **`invalid_text`**: the character is refused in any value of a request to the management API (`/v1/…`), and in a key of any request. Documents on the content API (`/p/:projectId/…`) may hold it in their text. Remove it and retry.

- **`human_required`**: the actions for people only:
  - approving or rejecting an agent's tool call ([Tasks](../automations-and-webhooks.md#tasks));
  - suspending organizations;
  - marking a document's AI content as reviewed;
  - making a token of a [custom MCP server](../../../guides/mcp-servers.md#tokens).
  - Tokens, members, users, deleting organizations and the other [Studio-only areas](../../permissions.md#agent-boundaries) answer `403 studio_only` to agents first.
- **`schema_managed_in_code`**: a live schema or Structure write while the schema is managed in code.
  - The writes: `PUT` and `PATCH …/schema`, `PUT`/`DELETE …/schema/types/:name`, `POST …/forms`, field changes with `PATCH …/forms/:type`, `PUT`/`DELETE …/structure`, a rename with `schema`, and the MCP tools `upsert_type`, `delete_type`, `add_field_member`, `create_form` and `update_structure`.
  - Fix: change `separe.config.ts` and run `separe schema deploy`. Without a local config, `separe schema pull --out schema.ts` writes the deployed types as code first.
  - A dry run of `PUT` and `PATCH …/schema`, `PUT …/schema/types/:name` and `upsert_type` is not refused: it answers the change with this code as its first warning.
  - For a project without a repository, take the schema over: `PUT …/schema/owner { "owner": "live" }` (admin).
- **`bad_request`**: an MCP tool call without a required argument, or with one of the wrong basic type, is refused before the tool runs. `details` is `{ tool, missing?, invalid? }`.
- **`pg_driver_missing`, `database_unavailable`, `database_url_invalid`, `database_ca_invalid`, `s3_url_invalid`, `s3_misconfigured`, `s3_unavailable`**: in order, these mean ([Storage](../../../self-hosting/storage.md)):
  - `SEPARE_DATABASE_URL` is set without the `pg` driver (`npm i pg`);
  - Postgres is unreachable;
  - the URL is not `postgres://`;
  - `SEPARE_DATABASE_CA` holds no PEM certificate ([Storage: TLS](../../../self-hosting/storage.md#tls));
  - `SEPARE_S3_URL` cannot be parsed. The message names the part;
  - the S3 client refuses the settings;
  - the bucket cannot be reached with `?createBucket=1`.
- **`invalid_dataset`, `invalid_time_zone`**: `PATCH /v1/projects/:id` (`settings.timeZone`): a name that is not an IANA time zone.
- **`init_invalid_config`, `init_env_exists`, `init_file_exists`, `init_check_failed`, `init_failed`**: in order: invalid flags or config file (`details.errors[]`), an existing `.env`, an existing deployment file without `--force`, a failed live test (`details.tests[]`), an unexpected error ([Install and configure: errors](../../../self-hosting/install-and-configure.md#errors)).
- **`invalid_firewall_lists`**: `details.errors[]` lists `{ path, message }`.
- **`firewall_lists_fetch_failed`**: In a check, a failed source is reported in `sources[].error` and keeps its entries.
- **`restore_conflict`**: restore with `as: "draft"`, change the slug, then publish.
- **`schema_managed_live`**: Pull the live schema into code (`separe schema pull`), check `separe schema diff`, then deploy with `takeover: true` (`--takeover`).
- **`dashboard_managed_in_code`** (409): the project dashboard is deployed from `separe.config.ts`, and the definition routes and `update_settings` do not change it. Change it in code and run `separe schema deploy`, or hand it to live editing: `PUT /v1/dashboards/project/:projectId/owner` with `{ "owner": "live" }`, `separe api PUT '/v1/dashboards/project/{project}/owner' --data '{"owner": "live"}'`, **Edit in the Studio** on the dashboard, or MCP `update_settings { section: "dashboard", value: { owner: "live" } }` ([Dashboards › Managed in code](../../../guides/dashboards.md#managed-in-code)).
- **`dashboard_managed_live`** (in the `dashboard` part of a schema deploy): an admin arranges the dashboard in the Studio. Pull it into code (`separe schema pull --format dashboard --out separe.dashboard.ts`), then deploy with `takeover: true` (`--takeover`).
- **`view_invalid`**: Fix the part `details.path` names. The hint lists the fields, operators or groupable fields. Check with `dryRun` first.
- **`view_not_found`**: List the views with `GET /v1/views/:kind?scope=project:<id>` (documents: add `&type=<type>`; MCP `list_views`). Default views are `default.<type>.table` and `default.<type>.board`.
- **`page_has_children`**: Move them first, delete them in the same request, or `POST …/tree/:dataset/:type/delete` with `"children": "reparent"`.
- **`query_too_expensive`**: `match`, `score()` and `geo::contains` / `geo::intersects` are charged for the words and vertex pairs they compare. Building an index is not charged to the query. When a word index for `match` was too large to build, the message names it and the query was charged for the scan ([Index builds](../../../self-hosting/performance-and-caching.md#index-builds)).
- **`dictionary_new_limit`**: Review them in **Translations → Dictionary → New** (`details: { pending, limit, requested }`).
- **`type_not_allowed`**: raised by a release action (schedule, unschedule, archive, unarchive, delete, revert) on a release that holds documents outside the caller's type scope. Also by cancelling the schedule of a document type the caller may not publish.
- **`document_out_of_scope`**: `details.writeScope` is the limit that refused. When a new document only lacks the start values, `details.initial` has them: create it with those.
- **`field_not_writable`**: leave the fields as they are; a replace must send them unchanged. For a limit on languages, `details.paths` names the places, such as `title.en`. `details.frozen: true` means the limit itself reads the field. `details.action` names an action on the whole document (create, unpublish, delete). `details.hiddenFields` counts private fields you cannot read.
- **`publish_out_of_scope`**: ask somebody who may publish these fields to publish the document, or to discard those changes.
- **`internal_error`**: the message is generic everywhere, also in MCP tool results, release errors and webhooks. `details.errorId` finds the entry in the server log.
