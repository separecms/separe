---
updated: 2026-12-31
---

# MCP tools reference

How the tools of the Separe MCP server are named and grouped: toolsets, annotations, results, errors and paging. Each tool, with its arguments, permission and policy group, is on the page of its group ([Pages](#pages)). To connect an agent step by step, read [Connect an agent](../getting-started/connect-an-agent.md) and [AI agents](../guides/ai-agents.md).

Separe includes a [Model Context Protocol](https://modelcontextprotocol.io) server at `/mcp`, so agents such as Claude Code can read and edit content directly.

- By default, an agent gets a small **core** set of tools.
- The other tools sit in **toolsets** it can load, or it calls them by name.
- `call_api` reaches every HTTP route of the project.
- The server instructions carry the live content model, so an agent always sees the current schema.

**On this page**

- [Pages](#pages)
- [Tool names](#tool-names)
- [Toolsets](#toolsets)
- [Tools by toolset](#tools-by-toolset)
- [Annotations](#annotations)
- [Results and errors](#results-and-errors)
- [Paging](#paging)

## Pages

- [Connecting and protocol](mcp-tools/connecting.md): connecting a client, which credential to use, the JSON-RPC protocol and its tasks, resources and prompts, and the schema digest.
- [Core tools](mcp-tools/core-tools.md): the core set every agent gets, `run_document_actions`, and working with live content, visual editing and agent-friendly input.
- [call_api and describe_api](mcp-tools/call-api.md): every HTTP route from an agent, with limits, instance, organization and account routes, redaction and policy groups.
- [Settings](mcp-tools/settings.md): `get_settings` and `update_settings`, their scopes and every section.
- [Content tools](mcp-tools/content.md): the `content.read`, `content.write`, `content.publish` and `reviews` groups, templates and mentions of people.
- [Media tools](mcp-tools/media.md): the `media` and `media.files` groups.
- [Schema and project administration](mcp-tools/project-admin.md): the `schema`, `structure`, `settings`, `admin.*` and `ops.backups` groups, and members and roles.
- [Forms and collaboration](mcp-tools/collaboration.md): forms, the publishing calendar, comments, discussions, notes, the Inbox and the translation workflow.
- [AI tools](mcp-tools/ai.md): AI settings and usage, instructions, agents and runs, memory, feedback and evals, saved AI actions and the assistant's tools.
- [Automations, analytics and email](mcp-tools/automations-and-analytics.md): automations, request analytics, the activity log and email.
- [Organizations and the instance](mcp-tools/instance.md): organizations, dashboards, server backups and the instance tools.
- [Custom MCP servers](mcp-tools/mcp-servers.md): `list_mcp_servers`, `upsert_mcp_server`, and the tools a custom MCP server offers.
- [Plugin tools](mcp-tools/plugins.md): the tools that plugins add, transcripts, and adding a tool to the server.
- [Credentials, projects and policies](mcp-tools/policies.md): which credential reaches which projects, agent policies, approvals, dry runs, audit, and the coverage matrix.

## Tool names

A tool is named `<verb>_<noun>`, and the first seven verbs mean the same everywhere:

- **`get_`** reads one thing, **`list_`** many (paged).
- **`create_`** adds a new thing, **`update_`** merges fields into an existing one.
- **`set_`** replaces one value or switch.
- **`upsert_`** creates or updates, matched by an id or a key.
- **`delete_`** removes.

The other verbs are actions (`publish`, `run_`, `test_`, `export_`, `import_`, `validate_`, …). The noun is plural only when the tool takes many. Five tools have no noun: `query`, `mutate`, `publish`, `unpublish` and `whoami`. Plugin tools start with their plugin's name instead (`seo_…`).

## Toolsets

`tools/list` returns the **core** toolset unless the client asks for more. Load toolsets in the MCP URL, or with the `X-MCP-Toolsets` header:

```text
https://cms.example.com/mcp?toolsets=core,forms,releases
X-MCP-Toolsets: core,email
```

Always include `core` when you add a toolset. A list without it loads only the toolsets you name.

Every tool is in exactly one toolset. A core tool is listed with `core` and with its own toolset. The names:

- **`core`**: the [core tools](mcp-tools/core-tools.md#core-tools). The default.
- **`content`** (Content): documents beyond the core tools. Raw mutations, revisions and their diffs, corrections, redirects and routes, embeds and addresses, previews and visual editing, search everywhere, live changes, profiles and the publishing calendar.
- **`pages`** (Pages and views): [Notion-style pages](../guides/notion-style-pages.md) and the [knowledge base](../guides/knowledge-base.md#agents-mcp). The page tree, backlinks, moving pages and page structure sync, [saved views](../guides/notion-style-pages/database-views.md#views-for-agents-mcp) and CSV export, templates, synced blocks and taxonomy terms.
- **`data`** (Data and imports): importing, exporting and maintaining documents. Notion and archive imports, the dataset export, upserts by a unique field, bulk actions, the trash, data integrity checks and clean-up.
- **`releases`** (Releases and schedules): content releases and scheduled publishing.
- **`media`** (Media): the media library and the other files outside it.
- **`schema`** (Schema and structure): content types and fields, the desk structure, the schema owner and type locks.
- **`i18n`** (Translation and localization): translation jobs, work and reviews, the dictionary, locale copies, translation sync and status.
- **`collaboration`** (Collaboration): comments and their notifications, discussions, notes, mentionable people, the task queue with reviews and approvals, and the person's Inbox.
- **`forms`** (Forms): forms and their submissions.
- **`automations`** (Automations): automations, their runs and hook keys, and notifications to channels (chats, email addresses, SMS).
- **`email`** (Email): the email log, suppressions, the domain check, test emails and resending, and the digests administrators define.
- **`analytics`** (Analytics and dashboards): request analytics, usage and alerts, and the dashboards.
- **`ai`** (AI): the AI configuration to read (agents, instructions, goals, eval cases), proposed instructions, AI actions, runs, goal checks and evals, feedback, preferences and the AI log.
- **`admin`** (Project administration): the lists of members, roles and tokens, datasets, project settings and archiving, the activity log, snapshots and promotion, the search index, plugin settings and jobs, custom MCP servers.
- **`instance`** (Server administration): server backups, the server status, the plugin catalog and AI models. Instance admins only.
- **`organizations`** (Organizations): organizations, creating and transferring projects, agent connections.
- **A plugin name**, such as `seo` or `ai-assets` (Plugin seo, …): the MCP tools of that plugin, while it is enabled in the project.
- **`all`**: every tool the credential may call.

Name the toolsets a task needs instead of `all`. The model reads the whole list with every request, and picks worse from a long one:

<!-- toolsets-all:start -->
`toolsets=all` on a server with every module and bundled plugin on is about **270 tools** and **107,000 tokens** (at four characters a token) for an instance admin.
<!-- toolsets-all:end -->

A tool outside the list is still one call away, through `call_tool`.

[Tools by toolset](#tools-by-toolset) names the tools of each one. A toolset is only a list: [modules](../self-hosting/modules.md) still switch tools on and off, and [policy groups](mcp-tools/policies.md#agent-policies) decide approvals and what the limited `call_api` of the assistant and custom agents may write. A policy group or module name is not a toolset.

A name that is not a toolset is refused:

- On the MCP URL (`/mcp?toolsets=…` or `X-MCP-Toolsets`), every request answers HTTP `400` with the JSON-RPC error `-32602` and `data.code: "unknown_toolset"`: `data.unknown`, `data.valid`, and the closest toolset in `data.hint`. A default project the credential cannot reach (`?project=`) is refused the same way.
- A [custom agent](../guides/custom-agents.md) with a name that is not a toolset is refused: `422 unknown_toolset`, with the valid names and the closest one in the hint.

The toolset only changes the list. `tools/call` runs any tool that the credential's permissions and policy allow. So a client that lets the model call a tool by name can use it without reloading.

Most clients (Claude Code, claude.ai, Cursor) only offer the model the listed tools. Two ways reach the rest:

- Load the toolsets an agent's task needs in the MCP URL.
- Run the tool through the core tool `call_tool`, without reconnecting ([call_tool](mcp-tools/core-tools.md#call_tool)):

```json
{ "name": "call_tool", "arguments": {
  "name": "restore_revision",
  "arguments": { "id": "pricing-page", "revision": "<rev>", "dryRun": true }
} }
```

`get_project_context` returns `toolsets.loaded` and `toolsets.available`: each toolset you can add, with its name, its title and its tool count (`tools: true` names the tools). `call_tool { name, describe: true }` gives one tool's `inputSchema`. `call_api` reaches the HTTP routes that have no tool.

Other rules:

- **Modules.** The tools of AI, forms, automations, the translation workflow, analytics, user profiles, comments, discussions, notes, notifications, digests and custom MCP servers are offered only while their module is on for the project ([Modules](../self-hosting/modules.md)).
- **One project.** A credential for one project gets no `project` argument. A credential for several projects gets a required `project` on every project tool, and `list_projects` joins the core set.
- **Accounts.** A personal agent token, an account connection and an organization token always list `list_projects`, `list_organizations` and `create_project` (when they may create projects), also with one project or a default project: they can still find and create others. A project token lists none of them.
- **Permissions first.** A tool the credential's permissions do not allow is never listed and fails when called (`403 forbidden`).
- **Agent boundaries.** Some changes are Studio only: they have no write tool, and `call_api` answers `403 studio_only` with the Studio link in `details.url`. Others always wait for a person in All tasks, whatever the agent policy ([Agent boundaries](permissions.md#agent-boundaries)).

## Tools by toolset

Load a toolset to list these tools, or call them by name. A tool of an optional module is listed only while its module is on, and a tool the credential may not call is never listed. The core tools are listed by default and with their toolset.

- **`content`**: `add_correction`, `check_preview`, `create_preview_link`, `decode_stega`, `geocode_address`, `get_document_urls`, `get_profile`, `get_revision_diff`, `list_calendar`, `list_preview_links`, `list_profiles`, `list_redirects`, `mutate`, `reschedule_calendar_entry`, `resolve_embed`, `resolve_route`, `restore_revision`, `revoke_preview_links`, `search_everywhere`, `update_preview_link`, `update_profile`, `update_redirects`, `wait_for_changes`.
  Core tools in it: `call_api`, `call_tool`, `create_document`, `delete_document`, `describe_api`, `discard_draft`, `edit_document`, `get_document`, `get_history`, `get_project_context`, `get_schema`, `get_settings`, `list_projects`, `publish`, `query`, `read_docs`, `run_document_actions`, `search_docs`, `search_documents`, `unpublish`, `validate_documents`, `whoami`.
- **`pages`**: `add_synced_block`, `create_template`, `delete_view`, `export_csv`, `list_synced_block_usages`, `list_templates`, `list_terms`, `list_views`, `merge_terms`, `query_view`, `sync_page_structure`, `unsync_block`, `upsert_terms`, `upsert_view`.
  Core tools in it: `get_backlinks`, `get_page_tree`, `move_page`.
- **`data`**: `check_data_integrity`, `clean_up_document_data`, `export_dataset`, `get_dataset`, `import_archive`, `import_notion`, `list_deleted_documents`, `restore_deleted_document`, `run_bulk_action`, `upsert_documents`.
- **`releases`**: `add_to_release`, `cancel_schedule`, `create_release`, `get_release`, `list_releases`, `list_schedules`, `schedule_document`, `validate_release`.
- **`media`**: `clean_up_orphaned_files`, `copy_file_to_library`, `delete_assets`, `get_asset`, `get_media_stats`, `list_asset_folders`, `list_other_files`, `list_similar_assets`, `replace_asset`, `transcribe_asset`, `update_asset_folder`, `update_assets`.
  Core tools in it: `list_assets`, `upload_asset`.
- **`schema`**: `add_field_member`, `delete_type`, `get_structure`, `rename_field`, `set_schema_owner`, `set_type_locked`, `update_structure`.
  Core tools in it: `upsert_type`.
- **`i18n`**: `copy_locale_values`, `get_dictionary`, `get_translation_status`, `get_translation_work`, `list_translation_jobs`, `list_translation_reviews`, `register_dictionary_keys`, `review_translation`, `set_dictionary_entries`, `set_translation_sync`, `start_translation_job`, `submit_translations`.
- **`collaboration`**: `add_comment`, `decide_task`, `delete_comment`, `delete_note`, `edit_comment`, `get_discussion`, `get_note`, `list_comments`, `list_discussions`, `list_inbox`, `list_notes`, `react_to_comment`, `reply_to_discussion`, `resolve_comment`, `set_note_reminder`, `start_discussion`, `update_discussion`, `update_inbox`, `update_note`, `write_note`.
  Core tools in it: `list_mentionable_people` (with page trees), `list_tasks`.
- **`forms`**: `add_submission_note`, `create_form`, `get_form`, `list_submissions`, `send_test_submission`, `update_form`, `update_submission_status`.
- **`automations`**: `cancel_automation_run`, `create_automation_from_template`, `delete_notification_rule`, `get_automation`, `get_automation_run`, `get_automation_version_diff`, `list_automation_runs`, `list_automation_step_types`, `list_automation_templates`, `list_automations`, `list_notification_channels`, `list_notification_deliveries`, `list_notification_rules`, `restore_automation_version`, `retry_automation_run`, `rotate_automation_hook_key`, `run_automation`, `set_automation_enabled`, `test_automation`, `upsert_automation`, `upsert_notification_rule`.
- **`email`**: `delete_digest`, `get_email_message`, `list_digest_sources`, `list_digests`, `list_email_messages`, `preview_digest`, `send_digest`, `send_test_email`, `set_email_suppression`, `upsert_digest`.
- **`analytics`**: `apply_dashboard_template`, `get_analytics_overview`, `get_analytics_usage`, `get_dashboard`, `get_widget_data`, `list_analytics_alerts`, `list_analytics_queries`, `list_analytics_requests`, `list_dashboard_templates`, `query_analytics`.
- **`ai`**: `add_ai_feedback`, `cancel_ai_run`, `delete_ai_action`, `delete_my_ai_preference`, `get_ai_eval_run`, `get_ai_usage`, `list_ai_actions`, `list_ai_agents`, `list_ai_calls`, `list_ai_eval_cases`, `list_ai_feedback`, `list_ai_instructions`, `list_ai_runs`, `list_my_ai_preferences`, `preview_ai_prompt`, `propose_instruction`, `revert_ai_run`, `run_agent_action`, `run_ai_action`, `run_ai_evals`, `set_ai_agents_paused`, `start_ai_run`, `test_ai`, `update_ai_run`, `upsert_ai_action`.
- **`admin`**: `copy_dataset`, `create_snapshot`, `get_activity_event`, `get_plugin_settings`, `get_snapshot`, `import_project_settings`, `list_activity`, `list_mcp_servers`, `list_members`, `list_roles`, `list_snapshots`, `list_tokens`, `promote_dataset`, `refresh_search_index`, `set_project_archived`, `update_dataset`, `update_plugin_settings`, `upsert_mcp_server`.
  Core tools in it: `update_settings`.
- **`instance`**: `get_instance_status`, `get_plugin`, `get_server_backups`, `list_ai_models`, `list_plugin_catalog`, `preview_server_backup_retention`, `run_server_backup`, `verify_server_backup`.
- **`organizations`**: `create_organization`, `create_project`, `get_organization`, `list_organizations`.
- **A plugin's name** (`seo`, `menus`, `seo-insights`, `ai-assets`, …): that plugin's tools ([Plugin tools](mcp-tools/plugins.md)).

The tool pages ([Pages](#pages)) describe each tool, grouped by area and [policy group](mcp-tools/policies.md#agent-policies).

- Tools that map onto an HTTP route run it in-process as the agent. So permissions, validation, side effects and audit entries are those of the HTTP API.
- **confirm** marks destructive tools that need `confirm: true`, or `dryRun: true` where the tool has one.

## Annotations

Every tool has a top-level `title`, and MCP `annotations` with the four hints `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`. So clients can ask before destructive calls.

Each tool declares them with a preset of `src/mcp/registry.ts` ([Extending the tool list](mcp-tools/plugins.md#extending-the-tool-list)).

## Results and errors

A successful call returns the result twice: as pretty-printed JSON text in `content[0].text`, and, when the result is an object, as `structuredContent`:

```json
{ "jsonrpc": "2.0", "id": 1, "result": {
  "content": [{ "type": "text", "text": "{\n \"result\": [ ... ],\n \"ms\": 0.04\n}" }],
  "structuredContent": {
    "result": [{ "_id": "hello-world", "title": "Hello world" }],
    "ms": 0.04
  },
  "isError": false
} }
```

Domain errors are **tool results** with `isError: true`, so the agent can read paths and hints and retry. `content[0].text` is the standard error envelope as JSON text, and `structuredContent` is the same object:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "drafts.9189f5c7-… has 1 error(s)",
    "details": [
      { "documentId": "drafts.9189f5c7-…", "path": "quote", "keyedPath": "quote", "code": "required", "…": "…" }
    ],
    "hint": "Fix the listed paths (keyedPath works in patch set/unset)."
  }
}
```

The server checks every call against the tool's `inputSchema` before the tool runs, and before confirmation or approval. A call that fails a check answers `400 invalid_arguments` and runs nothing.

- **Required arguments.** Each `required` argument must be present, not `null`, and of its declared basic type: `string`, `number`, `integer`, `boolean`, `array` or `object`. The details are `{ tool, missing?: [names], invalid?: [{ argument, expected }] }`, and the hint names the arguments.
- **Unknown arguments.** A top-level argument the tool does not have is refused, so a typo never goes unnoticed. The details are `{ tool, unknown: [names], known: [names] }`.
  - It applies to every tool whose `inputSchema` is a closed object (`additionalProperties: false`): every first-party tool, and plugin tools that close theirs.
  - Only the top level is checked. Values inside an argument, such as a document in `mutate` or the `body` of `call_api`, are passed on as they are.
  - `project` is always accepted: a credential with one project may pass it too.
- **Optional arguments** are checked by the tool itself.

`dryRun: true` checks a change without saving it. A dry run needs no `confirm` and never waits for approval.

- Only tools that list a `dryRun` argument in their `inputSchema` have one.
- `dryRun: true` on any other tool fails with `400 dry_run_unsupported` and runs nothing. The hint says how to call the tool.

An unknown tool name is a JSON-RPC error (`-32602`) whose `data` is `{ code: "unknown_tool", hint }`.

A tool that exists but that the credential may not use is a tool error (`isError: true`) with `code: "tool_not_granted"`. Its `details` name the `tool` and its `toolset`, and the hint says what is missing. For example, a read token calling `list_submissions` needs the form type in its type scope (`types.read: ["*", "<form type>"]`), because submissions are private. Tools of a module or plugin that is off answer `unknown_tool`.

Every error code is listed in [HTTP API: error codes](http-api/error-codes/ai-and-mcp.md#agents-ai-actions-and-mcp).

## Paging

Every list tool that pages takes the HTTP [paging contract](http-api.md#paged-lists):

- `page`: from 1;
- `pageSize`: the tool's schema names its default and its maximum;
- `sort`: an enum in the tool's schema;
- `order`: `asc` or `desc`.

The answer is always one page. It adds `page`, `pageSize`, `total` and `pages` next to the list, and `sort` and `order` where the tool sorts. A call without paging arguments returns page 1.

```json
{ "name": "list_automation_runs", "arguments": {
  "status": ["failed"], "page": 2, "pageSize": 20, "sort": "time", "order": "desc"
} }
```

Page sizes, as default and maximum:

| Tools | Default | Maximum |
|---|---|---|
| `list_assets`, `list_similar_assets`, `list_other_files`, `list_email_messages`, `list_comments`, `list_notes`, `list_ai_runs` | 20 | 200 |
| `list_activity`, the analytics lists | 20 | 500 |
| `list_discussions`, `list_submissions`, `search_documents` | 20 | 100 |
| `get_translation_status` (a type's matrix) | 20 | 200 |
| `list_snapshots` | 30 | 500 |
| `list_automation_runs`, `list_deleted_documents`, `list_profiles`, `list_ai_calls` | 50 | 500 |
| `get_server_backups` (`part: "history"`) | 50 | 200 |
| `list_calendar` | 50 | 5,000 |
| `list_tasks`, `list_members`, `get_page_tree` (the first level) | 100 | 500 |
| `list_tokens` | 500 | 500 |

The analytics lists are `query_analytics`, `list_analytics_queries`, `list_analytics_requests` and `list_analytics_alerts`. The paged plugin tools (`seo_audit`, `seo_ai_audit`, `seo_insights_site`, …) return 20 rows, at most 100.

These tools take no `limit`, `offset` or `cursor`.

Other lists (webhook deliveries, releases, organizations) page through `call_api` with the same parameters. Over HTTP, lists that are small by nature (members, tokens, snapshots, profiles, organizations, releases) answer up to 500 rows by default.

A cursor stays only where a list cannot count:

- `after` on `list_activity` and `list_analytics_requests` tails new entries;
- `cursor` on `get_backlinks`, `query_view`, `list_synced_block_usages`, `check_data_integrity` and `clean_up_document_data` reads the next part.
