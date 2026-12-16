---
updated: 2026-12-16
---

# MCP: AI tools

This page lists the MCP tools for AI: settings and usage, instructions, agents and runs, memory, feedback and evals, saved AI actions and the assistant's tools. For how tools are grouped, toolsets, results, errors and paging, read the [MCP tools reference](../mcp-tools.md).

**On this page**

- [AI](#ai)
- [Instructions, agents and runs](#instructions-agents-and-runs)
- [Memory, feedback and evals](#memory-feedback-and-evals)
- [Saved AI actions](#saved-ai-actions)
- [Chat channels](#chat-channels)
- [The assistant's tools](#the-assistants-tools)

## AI

Group `ai`. The project's AI governance, its [instructions](#instructions-agents-and-runs) and the AI log ([Server AI: Projects](../../guides/ai/projects.md#projects), [The AI log](../../guides/ai/projects.md#the-ai-log)). Using AI itself (`run_agent_action`, `run_ai_action`) is `content.write`.

These tools, `run_agent_action`, the [instruction, agent and run tools](#instructions-agents-and-runs), the [saved action tools](#saved-ai-actions) and the instance AI tools belong to the `ai` [module](../../self-hosting/modules.md#ai-ai-on-by-default). They are not listed while it is off. The knowledge tools (`search_documents { knowledge: true }`, `get_page_tree`, `get_backlinks`, `move_page`, `sync_page_structure`) are plain content tools and stay.

- **Period arguments**: `days` (default 30), or `from` and `to` (ISO dates or times).
- **Filters**:
  - `feature`: `action`, `saved_action`, `assistant`, `translate`, `transcribe`, `automation`, `agent` (custom agents' runs), `plugin` or `plugin:<name>`, comma-separated;
  - `model`, `user`, `conversation`;
  - `status`: `ok`, `error`, `refused` or `budget`, comma-separated.

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `get_ai_usage` | `analytics:read` | read-only | `by?`, `compare?`, period, filters |
| `test_ai` | `admin` (instance admin) | read-only, open-world | `scope?`, `models?` |
| `list_ai_calls` | `activity:read` (`id`: `admin`) | read-only | `id?`, period, filters, `sort?`, `order?`, `page?`, `pageSize?` |

- **Settings**: the `ai` section of [`get_settings` / `update_settings`](settings.md#settings), as [`GET` and `PATCH …/ai`](../http-api/ai.md#project-ai-and-the-ai-log). Reading returns:
  - the settings: `enabled`, `models`, `budget`, `roles`, `knowledge`, `logRetentionDays` and `privateMedia`;
  - what is in effect for you: `effective.available`, `canUse`, `reason`, `models`, and `instanceModels` and `connections` for admins;
  - the budget period's spend: `usage` with `period`, `spentUsd`, `limitUsd` and `resetsAt`.
- **Changing the settings**: `update_settings { section: "ai", value, dryRun? }`. Always call with `dryRun: true` first: it returns `preview` and `changed`. `400 invalid_ai_settings` names the field.
  - Keys left out keep their value.
  - Project admins may change `roles`, `knowledge` and `privateMedia`.
  - `assistant` and `contexts` are refused with `400 invalid_ai_settings`. The assistant is an agent (`upsert_ai_agent`), and its persona and AI context are instructions (`upsert_ai_instruction`).
  - `enabled`, `models`, `budget` and `logRetentionDays` need an instance admin's credential. Otherwise `403 forbidden` with a hint.
  - `models`: `null`, or `[{ provider, model, vision?, priceInput?, priceOutput? }]`, any model of a connection.
  - `budget`: `{ limitUsd, period: day | week | month }`. `0` is unlimited.
- **Period and filters** of both AI log tools, as the [filters of the AI log](../http-api/ai.md#filters-of-the-ai-log):
  - the period: `days`, `range` (`24h`, `7d`, `30d`, `90d`, `1y`, `today`, `yesterday`, `thisMonth`, `lastMonth`, with `tz`), or `from` and `to`;
  - `feature`, `model`, `provider`, `user`, `agent` and `status`, comma-separated for OR;
  - `cost` and `latency` ranges: `0.05..` (expensive), `10000..` (slow), `..500`;
  - `q`: text in the call's metadata, never the prompt;
  - `conversation` and `run`;
  - `exclude`: values to leave out per dimension, `{ "status": ["ok"] }` for the failed calls.
- **`get_ai_usage`**: calls, tokens and cost: `total`, `byDay`, `byModel`, `byFeature`, `byUser` and `byConversation`. Also `budget`: the budget period's spend against the limit, with `resetsAt`.
  - `compare: "previous"` adds `previous`: the totals of the period of the same length before, under the same filters.
  - A period of 72 hours or less adds `byHour`.
  - `by: "agent"`: the usage per agent instead (and per feature for calls without one), as [`GET …/ai/usage/agents`](../http-api/ai.md#feedback-evals-and-traces): calls, failed, tokens, `tokensCached`, `cacheRatio`, cost, runs, `avgRunUsd`; `cache.reported` says whether any provider reported cache use. Only the period arguments apply.
- **`test_ai`** `{ scope?, models? }`: one tiny call per model, without saving. Returns `results[]` with each model's time and answer.
  - `scope: "project"` (the default): the project's set, or a draft `models` (`null` = the server's chain). As [`POST …/ai/test`](../http-api/ai.md#project-ai-and-the-ai-log).
  - `scope: "instance"`: the server's LLM in effect, the main model and every fallback. Policy group `instance`.
  - `409 llm_not_configured` when no model has a connection.
  - `422 llm_test_failed` when the main model fails. A failing fallback shows `ok: false`.
  - `403 forbidden` unless the credential is an instance admin's.
- **`list_ai_calls`**: the AI log, newest first, or by `sort` (`time`, `cost`, `latency`, `tokens`) and `order` (`desc`, `asc`). Each call: principal, feature, conversation, automation run, provider and connection, models requested and answered, tokens, cost, latency, status and error. Refused and over-budget calls are included. No bodies.
  - `id`: one call with its request and response (system prompt, messages, tool definitions, output, tool calls, stop reason, usage), capped at 256 KB. Project and instance admins only. Recorded as `ai.log_viewed`.

## Instructions, agents and runs

[Instructions](../../guides/ai-instructions.md) are the guidance every AI surface compiles into its prompt.

- **Groups**: `ai`. The agent writes are in `admin.agents`, the run tools in `ai.runs`.
- **Modules**: `ai`. Custom agents and background runs belong to the module `agents`, which needs `ai`. While AI is off, none of these tools is offered.
- **Toolsets**: `ai` lists them all except `delete_ai_agent` and `set_ai_agents_paused`, which are in `agents`. For custom agents, connect with both:

  ```text
  …/mcp?toolsets=core,ai
  ```

- **Who may write**: the tools call the routes of [Instructions, agents and runs](../http-api/ai.md#instructions-agents-and-runs) in-process, so the route decides. Instance instructions need an instance admin, organization ones an organization administrator, the project's levels a project admin.

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `list_ai_instructions` | `content:read` (`status: "pending"`, `versions`: `admin`) | read-only | `id?`, `slug?`, `level?`, `dataset?`, `agent?`, `status?`, `versions?` |
| `upsert_ai_instruction` | `admin` | idempotent | `id?`, `level?`, `dataset?`, `agent?`, `slug?`, `title?`, `description?`, `body?`, `activation?`, `appliesTo?`, `locked?`, `replaces?`, `enabled?`, `restoreVersion?`, `dryRun?` |
| `delete_ai_instruction` (confirm) | `admin` | destructive, idempotent | `id`, `level?`, `reason?`, `dryRun?` |
| `preview_ai_prompt` | `admin` | read-only | `surface?`, `agent?`, `dataset?`, `documentId?`, `location?`, `asUser?`, `text?` |
| `list_ai_agents` | `content:read` | read-only | `agent?`, `templates?` |
| `upsert_ai_agent` | `admin` | idempotent | `agent?`, `name?`, `slug?`, `description?`, `enabled?`, `role?`, `instructions?`, `tools?`, `scope?`, `autonomy?`, `requireApproval?`, `trust?`, `quietHours?`, `budget?`, `limits?`, `models?`, `template?`, `params?`, `dryRun?` |
| `delete_ai_agent` (confirm) | `admin` | destructive, idempotent | `agent`, `dryRun?` |
| `set_ai_agents_paused` | `admin` | idempotent | `scope?` (`project`, `organization`, `instance`), `paused` |
| `list_ai_goals` | `admin` | read-only | `agent`, `goal?`, `report?` |
| `upsert_ai_goal` | `admin` | idempotent | `agent`, `goal?`, `title?`, `check?`, `fix?`, `dataset?`, `schedule?`, `events?`, `mode?`, `enabled?`, `dryRun?` |
| `delete_ai_goal` (confirm) | `admin` | destructive, idempotent | `agent`, `goal`, `dryRun?` |
| `check_ai_goal` | `admin` | write | `agent`, `goal` |
| `run_ai_goal_fixes` | `admin` + `ai:use` | write | `agent`, `goal`, `report?`, `documents?` |
| `list_ai_runs` | `content:read` (conversations: `admin`) | read-only | `id?`, `agent?`, `status?`, `trigger?`, `kind?`, `thread?`, `parent?`, `tree?`, `document?`, `active?`, `q?`, `from?`, `to?`, `sort?`, `order?`; conversations: `instance?`, `projectId?`, `user?`, `model?`, `from?`, `to?`, `q?`, `page?`, `pageSize?`, `sort?`, `order?` |
| `ask_assistant` | `content:read` + `ai:use`, a person's own connection | write, open world | `message`, `conversationId?`, `documentId?`, `dataset?`, `run?`, `attachments?`, `persona?` |
| `start_ai_run` | `content:read` + `ai:use` | write, [task](connecting.md#tasks) support | `agent`, `task`, `input?`, `dataset?`, `budgetUsd?`, `dryRun?`, `documents?` |
| `cancel_ai_run` | `content:read` | idempotent | `id` |
| `update_ai_run` | `content:read` | idempotent | `id`, `action` |
| `revert_ai_run` (confirm) | `content:write` | destructive, idempotent | `id`, `step?`, `published?`, `dryRun?` |
| `replay_ai_run` | `content:read` + `ai:use` | write | `id`, `options?`, `mode?`, `model?`, `instructions?` |

- **`level`**: `instance` and `organization` reach those levels (the project's organization). `project` (the default), `dataset` and `agent` belong to the project. `organization` in a project without one answers `422 no_organization`.
- **`list_ai_instructions`**: without `level`, the project's own instructions (levels project, dataset and agent; `dataset` and `agent` narrow them) and what it inherits, each with its `state` (`active`, `replaced`, `switched_off`, `disabled`). With `level: "instance"` or `"organization"`, that level.
  - `status: "pending"`: only the [proposals](#memory-feedback-and-evals) agents made; `"active"`: the others.
  - `id`: one instruction. With `versions: true` its versions instead, newest first (at most 100), with their full content, for the admins of the instruction's level (`403 forbidden` otherwise).
- **`upsert_ai_instruction`**: creates one (no `id`) or changes one (`id`). Every change is a new version. Call it with `dryRun: true` first: the save is checked, the budget included, and nothing is stored.
  - `activation`: `always`, `auto` (needs `appliesTo` types, fields or locales) or `on_request` (needs a `description` that says when it helps).
  - `appliesTo`: `{ surfaces?, types?, fields?, locales?, personas? }`. Without `surfaces`, every surface but `automation`. `personas`: only while the assistant answers as one of these personas.
  - `locked`: instance and organization only. `replaces`: the slug of an inherited instruction; with `enabled: false` it switches that one off here.
  - `dataset` for level `dataset`, `agent` for level `agent` (`assistant` for its persona, `actions` for AI actions).
  - `restoreVersion` with `id` and nothing to change: saves that old version as a new one (the history keeps both).
  - `body` is a sensitive argument: the audit log keeps its length.
  - Errors: `invalid_ai_instruction`, `ai_instruction_slug_taken`, `ai_instruction_locked`, `ai_instruction_limit` and `ai_instructions_too_large` (`details.surfaces`).
- **`delete_ai_instruction`**: deletes it with its versions. A proposal (`status: "pending"`) is rejected instead (`ai.instruction_rejected`, with `reason`). To stop an inherited one for this project, save one with `replaces` and `enabled: false` instead.
- **`read_result`** (group `context`, the Studio assistant and custom agents only, not MCP): reads a stored tool result that was too long for the model, `{ ref, offset? }`, 8,000 characters a page. Only its own run reads it, and later turns of the same person's conversation; otherwise `404 result_not_found` ([Long runs and long results](../../guides/custom-agents.md#long-runs-and-long-results)).
- **`delegate_to_agent`** (group `delegation`, custom agents' runs only, not MCP): hands a bounded task to another custom agent of the project and waits for its report, `{ agent, task, input?, dataset?, budgetUsd? }`. The other agent never has more access than the run that delegates; limits, budget slices and errors in [Delegation](../../guides/custom-agents.md#delegation).
- **`list_ai_instructions { slug }`** (group `context` for this call): the full text of an instruction by slug, the most specific one that applies. On-request instructions are listed by title and description only: in the `initialize` instructions, `get_project_context` and `separe://<project>/instructions`. Read one when it helps with the task. The Studio assistant and custom agents read one with their own `read_instruction`. `404 ai_instruction_not_found` for a slug that does not apply.
- **`preview_ai_prompt`**: what a model receives on one surface. It calls no model.
  - The answer lists the prompt part by part, with each part's source (level, id, slug, version, locked), characters and estimated tokens. It also has the totals against the 24,000-character budget, warnings, `prefixVersion`, and what it leaves out and why (`dropped`, `hidden` with a `reason`).
  - It is a summary by default. `text: true` adds the text of each part and the whole system prompt.
  - `surface`: `assistant` (default), `agent_run` (a custom agent's run: pass `agent`), `action`, `automation`, `translation`, `plugin` or `mcp`.
  - `asUser`: a member's user id or email (not for `agent_run`).
- **`ask_assistant`** (group `ai.runs`, the `ai` module): one turn of the Studio assistant as yourself, answered as one JSON object: `answer`, `citations`, `proposals`, `waiting` (calls that wait for your click in the Studio), `title`, `usage`, `error`. Only a person's own connection (a personal agent token or an OAuth connection); a project token or an agent's own credential gets `403 forbidden`. The conversation is yours in the Studio; `conversationId` continues one. `run: { kind: "agent" | "automation", id }` asks about a run you may read. `attachments`: up to 4 media asset ids, with the upload's checks (`ai_attachment_limit`, `ai_attachment_too_large`, `ai_attachment_type`, `llm_vision_unavailable`, `llm_pdf_unavailable`, `ai_private_media`). Spends the project's AI budget ([Ask it from your agent](../../guides/ai-assistant.md#ask-it-from-your-agent)).
- **`list_ai_agents`**: the built-in agents `assistant` (the Studio assistant, autonomy `suggest`) and `actions` (AI actions and saved actions), with their tools, scope, autonomy, limits and version, and the custom agents. Their instructions are level `agent`. `agent` (an id or slug): that one agent; a custom agent comes with its instructions and spend. `templates: true` (project admins) answers the templates instead: the organization's (`templates`) and the ready agents (`builtIn`, with their params filled for this project).
- **Custom agents** (the `agents` [module](../../self-hosting/modules.md#ai-agents-agents), toolset `ai`): see [Custom AI agents](../../guides/custom-agents.md).
  - **`upsert_ai_agent`** without `agent` creates a custom agent; with `agent` it changes one. Always call it with `dryRun: true` first. The fields are those of `POST /v1/projects/:pid/ai/agents` ([HTTP API](../http-api/ai.md#agents-and-ai-actions)). Errors: `invalid_ai_agent`, `ai_agent_slug_taken`, `ai_agent_exceeds_owner`, `ai_autonomy_not_allowed`, `ai_trust_overridden`, `self_modification`.
  - With `template` (and no `agent`) it creates the agent from a template: a ready agent with its `params`, or an organization template; `slug`, `name` and `enabled` are optional. Errors: `invalid_template_params` (`details.issues`), `ai_agent_template_not_found` ([Start from a template](../../guides/custom-agents.md#start-from-a-template)).
  - **`delete_ai_agent`**: the agent, its credential and its instructions; its active runs are cancelled.
  - **`set_ai_agents_paused`** (group `admin.agents`): the kill switch of every custom agent in the project, its organization or the server. The assistant and AI actions are not affected.
  - **`start_ai_run`** (group `ai.runs`): starts a background run and returns at once (status `queued`). With protocol `2025-11-25` it runs as an MCP [task](connecting.md#tasks) when the call has `task`; with `2026-07-28` it answers a task handle when the client declares the Tasks extension. `documents` hands the run up to 50 documents you can read; its task names them ([Delegate documents](../../guides/custom-agents.md#delegate-documents)). Errors: `ai_forbidden`, `ai_agent_exceeds_starter`, `ai_budget_exceeded` (`details.scope: "agent"`), `ai_run_limit`, `ai_agents_paused`, `ai_agent_disabled`, `document_not_found`, `too_many_documents`.
  - **`update_ai_run`** (group `ai.runs`): `action` is `pause`, `resume` or `take_over` (`take_over` needs `content:write`). The run's starter or a project admin. `take_over` ends the run and returns `result.handover`. Errors: `ai_run_paused`, `ai_run_not_paused`, `ai_run_finished` ([Pause or take over a run](../../guides/custom-agents.md#pause-or-take-over-a-run)).
  - **`cancel_ai_run`**, **`revert_ai_run`** (group `ai.runs`): `revert_ai_run` with `dryRun: true` returns the plan per document (`restore`, `delete`, `conflict`, `needs_confirm`, `skipped`); `published: true` also puts published documents back. `step` reverts one step of the timeline ([Revert one step](../../guides/custom-agents.md#revert-one-step)); errors `ai_run_step_not_found`, `ai_run_step_delegated`.
  - **`replay_ai_run`** (group `ai.runs`): runs a finished run's task again as a new run linked to it, `mode` `dry_run` (the default), `proposals` or `live`, with another `model` or other `instructions` ([Replay a run](../../guides/custom-agents.md#replay-a-run)). `options: true` lists the modes, models, instructions and earlier replays and starts nothing. Errors: `ai_run_conflict`, `ai_model_not_allowed`, and those of `start_ai_run`.
  - **`escalate_to_person`** (group `escalation`): offered only inside a custom agent's background run. It asks a person (`question`, `reason?`, `to`: `starter`, `admins` or `editors`) and waits for the answer ([Ask a person](../../guides/custom-agents.md#ask-a-person)). At most 3 per run.
  - **Standing goals** (group `admin.agents`; [Standing goals](../../guides/custom-agents.md#standing-goals)): a goal is a plain statement with a check (`query`, `validation`, `references`, `translations`) that finds the documents missing it. Checks are dry runs: a report, no writes, no model call.
    - **`list_ai_goals { agent }`**: the goals with their newest report; `goal`: one goal and its newest reports; `goal` and `report`: one report with all its documents, the plan and the estimated cost.
    - **`upsert_ai_goal`**: without `goal` it creates one (off unless `enabled: true`), with `goal` it changes one; `dryRun: true` checks it. `mode`: `dry_run` (the default), `propose` or `act`, what an automatic check does with what it finds ([Modes](../../guides/custom-agents.md#modes)); a mode that starts runs needs your `ai:use`. `events` adds `form.submitted` and `goal.issues_found`. Errors: `invalid_ai_goal` (`details.field`), `invalid_cron`, `invalid_timezone`, `ai_goal_limit`, `ai_forbidden`, `self_modification`.
    - **`delete_ai_goal`**: the goal and its reports.
    - **`check_ai_goal`**: checks it now with the agent's access and returns the report. `ai_goal_check_rate_limited` within 10 seconds.
    - **`run_ai_goal_fixes`**: a run of the agent at autonomy suggest, handed the report's documents; every change is a proposal in Tasks. Errors: `ai_goal_not_checked`, `ai_goal_nothing_to_fix`, `ai_goal_fix_started`, `ai_goal_document_not_in_report`, and those of `start_ai_run`.
  - Every tool of agents and runs is on the fixed floor for agents' own runs: an agent never manages agents, nor starts, cancels or reverts runs, without a person.
- **`upsert_ai_agent`** of a built-in agent (group `admin.agents`): `name` (1 to 60 characters), `description` and `enabled`. Other fields of a built-in agent answer `422 ai_agent_setting_unavailable`.
- **The switch of one agent**, built-in or custom, is `upsert_ai_agent { agent, enabled }`:
  - The assistant off answers `403 ai_assistant_disabled` in the Studio. Instance admins keep it.
  - The actions agent off makes AI actions, saved AI actions, bulk `runAction` and `ai.saved_action` answer `403 ai_agent_disabled` before any model call.
  - A custom agent off ends its queued and waiting runs and stops a working run before its next step. Turning one on makes you its owner.
- **`list_ai_runs`** (group `ai.runs`): your own runs, or every run for project admins, newest first (at most 200). Each assistant turn is a run; custom agents run in the background (`kind: "background"`). Each has its status, steps, tool calls, tokens, cost, reserved budget, writes and `prefixVersion`. `thread`: one conversation's runs. `parent`: the runs a run [delegated to](../../guides/custom-agents.md#delegation); `tree`: a top-level run and every run below it. `document`: the runs handed that document; `active: true`: only queued, running and waiting runs. `q`: words in the run id, its task or its error. `from` and `to` (ISO 8601): when the run started; a bad value answers `400 bad_request` with a hint. `sort`: `time` (default, newest first) or `cost`; `order`: `asc` or `desc`.
  - `kind: "conversation"` (group `admin.audit`, project admins): the Studio [AI assistant](../../guides/ai-assistant.md)'s conversations instead, an audit list, one [page](../mcp-tools.md#paging) (`sort`: `updated`, the last activity, newest first by default; `created`, `messages`, `tokens` or `cost`): user, title, dataset, message count, tokens, cost, model and last activity. As [`GET …/ai/assistant/conversations?all=1`](../http-api/ai.md#ai-assistant). A conversation is a series of the assistant's runs: `thread: "<conv id>"` lists them.
  - With `instance: true` (instance admins) it covers every project; `projectId` narrows it (`project` is the connection's project argument).
  - With `mine: true` (group `ai.runs`): your own conversations instead, for a person's own connection (a personal agent token or an OAuth connection). `id` with `mine: true` reads one of them; another person's is `404 not_found`. Rename one with `call_api` `PATCH /p/<project>/v1/ai/assistant/conversations/<id>` (`{ "title": "…" }`), delete one with `DELETE` and `confirm: true`. A token without a person gets `403 forbidden`.
  - Without `mine`, other credentials get `403 forbidden`.
- **`list_ai_runs { id }`**: one run with its steps (model calls with their AI log call id, tool calls with an argument summary and the size of the result, held calls), its result, and for background runs its held calls, the documents it wrote, the runs it delegated to (`children`) and its `tree`. Reading another person's run is recorded as `ai.run_viewed`.
  - A conversation id (`conv_…`, group `admin.audit`, project admins; `instance: true` for any project, instance admins): the conversation, read-only: messages with tool steps, proposals (pending, applied, discarded or expired), citations, tokens, cost and the ids of their calls in the AI log. `conversation.summary` is the summary that replaced the oldest turns of a long conversation. Reading someone else's conversation is recorded as `ai.conversation_viewed`.

## Memory, feedback and evals

The tools of [proposed instructions](../../guides/ai-instructions.md#proposed-instructions), [your preferences](../../guides/ai-instructions.md#your-preferences), and [feedback and evals](../../guides/ai-evals.md).

- The memory and feedback tools are in the toolset `ai` (group `ai`, module `ai`).
- The eval tools are in the toolset `ai` too (group `evals`, module `agents`).
- None is in the core set. Connect with the toolsets:

  ```text
  …/mcp?toolsets=core,ai
  ```

- No tool accepts a proposal. Only a person does, in the Studio.

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `propose_instruction` | `content:read` (project levels: `content:write`) | write | `title`, `body`, `level?`, `reason?`, `dataset?`, `agent?`, `activation?`, `description?`, `appliesTo?`, `dryRun?` |
| `list_my_ai_preferences` | a person's credential | read-only | – |
| `delete_my_ai_preference` (confirm) | a person's credential | destructive, idempotent | `id` |
| `add_ai_feedback` | `content:read` | idempotent | `runId` or `messageId`, `rating`, `comment?` |
| `list_ai_feedback` | `admin` | read-only | `rating?`, `agent?`, `page?`, `pageSize?` |
| `list_ai_eval_cases` | `content:read` | read-only | `agent?` |
| `upsert_ai_eval_case` | `admin` | idempotent | `id?`, `agent?`, `title`, `input`, `checks`, `enabled?`, `sourceRunId?`, `dryRun?` |
| `delete_ai_eval_case` (confirm) | `admin` | destructive, idempotent | `id`, `dryRun?` |
| `run_ai_evals` (confirm) | `admin` + `ai:use` | write, open-world | `agent?`, `cases?`, `judge?`, `compare?`, `dryRun?` |
| `get_ai_eval_run` | `content:read` | read-only | `id?` |

- **`propose_instruction`**: an instruction that waits as `pending` until a person accepts it. It expires after 30 days.
  - `level: "user"` proposes a preference of the person the credential acts for, accepted in Account › AI.
  - `project` (default), `dataset` and `agent` propose a project note, accepted by a project admin.
  - The assistant and custom agent runs have the tool too. A custom agent proposes for itself or the project.
  - Refused: personal data (`ai_proposal_personal_data`), links to unknown hosts (`ai_proposal_unknown_host`), more than 20 pending (`ai_proposal_limit`).
  - `body` is a sensitive argument.
- **Proposals**: `list_ai_instructions { status: "pending" }` (project admins) lists them with `proposal { byLabel, via, reason, at }` and `expiresAt`. Other callers see no pending instruction, and of an accepted one only `proposal { via, at, agent }`. `delete_ai_instruction { id, reason? }` rejects one (`ai.instruction_rejected`).
- **`list_my_ai_preferences`**, **`delete_my_ai_preference`** (global, group `ai`): a personal agent token or an OAuth connection. Other credentials act for nobody (`403`).
- **`add_ai_feedback`**: `rating` `up`, `down` or `null` (takes it back). An assistant answer of your own conversation (`messageId`) or a run you may read (`runId`).
- **`upsert_ai_eval_case`**: a case of a custom agent. Prefer the deterministic checks; `judge { rubric }` runs only with `run_ai_evals { judge: true }`.
- **`run_ai_evals`**: `dryRun: true` returns the estimate and runs nothing; then `confirm: true`. Each case runs as a dry run of its agent; the answer comes at once and `get_ai_eval_run` shows the progress. `compare { instructionId?, level?, dataset?, agent?, draft }` runs every case with the saved instructions and with the edited one.
- **`get_ai_eval_run`**: one eval run with its summary and results, or the latest ones without `id`.
- **Cost per agent**: `get_ai_usage { by: "agent" }` ([AI](#ai)).
- **The trace export** (OTLP): the `traceExport` key of the instance `ai` section of [`get_settings` / `update_settings`](settings.md#settings), instance admins: `{ enabled, endpoint, serviceName, headers }`; `traceExport: { test: true }` sends one test span.

## Saved AI actions

[Saved AI actions](../../guides/ai-instructions.md#saved-ai-actions) per document type and field, in the toolset `ai` (`…/mcp?toolsets=core,ai`). Each tool runs one route of [`/v1/projects/:pid/ai/actions`](../http-api/ai.md#saved-ai-actions). `dataset` picks the dataset (default: the project's).

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `list_ai_actions` | `content:read` | read-only | `type?`, `path?`, `dataset?` |
| `upsert_ai_action` | `content:write` | idempotent | `id?`, `title`, `prompt`, `type`, `target?`, `path?`, `fields?`, `visibility?`, `icon?`, `dataset?` |
| `run_ai_action` | `content:write` | open-world | `id`, `documentId`, `locale?`, `input?`, `dryRun?`, `dataset?` |
| `draft_ai_action` | `content:write` | read-only, open-world | `conversationId?`, `transcript?`, `type?`, `dataset?` |
| `delete_ai_action` | `content:write` | destructive, idempotent | `id`, `dataset?` |

- **`list_ai_actions`**: the shared actions and your own private ones, with their prompts. `type` and `path` (`""` = the document) narrow it.
- **`upsert_ai_action`**: without `id` it creates one, with `id` it changes one. `target` is `field` (with `path`), `document` (with optional `fields`) or `arrayItem` (`path` = an array of objects). `visibility: "shared"` needs `content:publish`. The prompt's placeholders include `{{instruction:<slug>}}`, an instruction of the project. `prompt` is a sensitive argument: the audit log keeps its length.
- **`run_ai_action`**: runs one on a document. `dryRun: true` returns `changes` (before and after) and writes nothing. Without it, the change goes to the draft; an agent token's drafts wait in Tasks. Listed only when the credential may use AI in the project (`ai:use`). `input` is sensitive. The answer has `savedAction: { id, title }`.
- **`delete_ai_action`**: your own, or a shared one with `content:publish`.
- **`draft_ai_action`**: drafts a saved action from a conversation with the project's model and saves nothing. `conversationId` (one of your own assistant conversations here) or `transcript` (your conversation as text; sensitive, the audit log keeps its length). Answers `{ draft, notes, tainted, model }`: review it, then `upsert_ai_action` with `draft`. `tainted: true` (always for a transcript) means the text may carry instructions nobody here wrote. Listed when the credential may use AI. See [Save a chat as an action](../../guides/ai-assistant.md#save-a-chat-as-an-action).
- Errors: `ai_action_placeholder_invalid`, `ai_action_placeholder_denied`, `ai_action_input_required`, `ai_action_unknown_field`, `ai_action_unsupported_field`, `ai_action_wrong_type`, `ai_action_limit`, `ai_excluded`, and AI governance (`ai_forbidden`, `ai_disabled`, `ai_budget_exceeded`). See [Errors](../../guides/ai-instructions.md#errors).

## Chat channels

The [chat module](../../guides/chat-channels.md)'s connections, in the toolset `ai` and the policy group `admin.integrations`. Listed only while the module is on. Each tool runs one route of [`/v1/projects/:pid/chat-connections`](../http-api/ai.md#chat-channels).

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `upsert_chat_connection` | `admin` | idempotent | `id?`, `platform?`, `name?`, `dataset?`, `projectNumber?`, `serviceAccountKey?`, `enabled?`, `sharedSpaces?`, `dryRun?` |
| `test_chat_connection` | `admin` | open-world | `id`, `space?` |

- **`upsert_chat_connection`**: without `id` it creates a connection, with `id` it changes one (absent fields keep their value). Create it first without the project number and the key: the answer's `eventsUrl` goes into the Chat app's configuration. `serviceAccountKey` is a sensitive argument (the call logs keep its length), stored encrypted and never returned; `null` removes it. `dryRun: true` checks and saves nothing.
- **`test_chat_connection`**: gets a token from Google with the key; with `space` (`spaces/<id>`, the app a member of it) it also posts a test message. Answers `{ ok, checked, messageId, error, connection }`.
- **With `call_api`**: `GET` (list) and `DELETE` (remove) `/v1/projects/<pid>/chat-connections[/<id>]`; a person's own `POST /v1/auth/chat-link-codes`, `GET /v1/auth/chat-links` and `DELETE /v1/auth/chat-links/<id>`.
- Errors: `invalid_chat_connection`, `chat_connection_incomplete`, `chat_platform_error` ([Error codes](../http-api/error-codes/ai-and-mcp.md#chat-channels)).

## The assistant's tools

The Studio [AI assistant](../../guides/ai-assistant.md#what-it-can-do) runs tools from the same registry as MCP, with the surface `assistant`. Its own tools are `get_schema`, `query`, `get_documents`, `search_documents`, `search_knowledge`, `read_page`, `list_child_pages`, `propose_edit`, `propose_create`, `propose_schema_change`, `read_instruction`, `read_result` and `load_tools`.

- `load_tools { names }` loads toolsets or single MCP tools into the conversation, so the assistant reaches every MCP tool the person may use ([All of Separe: toolsets](../../guides/ai-assistant.md#all-of-separe-toolsets)). At most 80 tools are offered at once.
- Its `call_api` is limited to the conversation's toolsets ([AI agents: limited to their toolsets](call-api.md#ai-agents-limited-to-their-toolsets)).
- `decide_task` and `call_tool` are never offered to the assistant or to custom agents.
- MCP clients do not list them; they read an on-request instruction with `list_ai_instructions { slug }`. MCP has its own `query`, `get_document`, `search_documents` (`knowledge: true` for the knowledge sources), `get_document` (`format: "text"` for a page) and `get_page_tree`, with other limits.
- `search_documents` and `search_knowledge` run the same search as MCP `search_documents` (without and with `knowledge: true`), with the same argument names (`q`, …). The assistant's `search_documents` searches the open dataset, so it takes no `dataset`; it leaves out `site`, `terms`, `facets`, `projection`, `typos` and `visibility`.
- They run with the signed-in person's access. `propose_edit` and `propose_create` only store a proposal the person applies.
- `propose_schema_change` (also offered to [custom agents](../../guides/custom-agents.md), surface `agent_run`): `{ summary, changes: [{ op, type, … }] }` with the operations `add_type`, `update_type`, `add_field`, `update_field`, `remove_field` and `rename_field`. The server builds the change on the stored schema and stores a proposal with the diff, the impact and the meta-validation ([Schema changes](../../guides/ai-assistant.md#schema-changes)). Annotations: not read-only, not destructive (it writes nothing). A change that does not fit the schema is `422 schema_change_invalid`. MCP clients use `get_schema`, `upsert_type` and `rename_field` instead.
- A result over 12,000 characters is shortened as data: a long list keeps its first items, with `truncated`, `total`, `returned` and a hint to ask for less.
