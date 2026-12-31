---
updated: 2026-12-31
---

# Error codes: agents, AI and MCP

The error codes of agents, AI actions, MCP, custom MCP servers and OAuth for MCP clients.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

## Agents, AI actions and MCP

AI actions (`POST /p/:projectId/v1/agent/action/:dataset`, the `run_agent_action` tool) and the MCP server. See [AI agents](../../../guides/ai-agents.md).

| Status | Code | When it happens · what to do |
|---|---|---|
| 403 | `ai_disabled` | The project is not allowed to use the server's models (only instance admins use AI there; automation steps never run). |
| 403 | `ai_forbidden` | The caller has no `ai:use` in the project: the member's role is not in the project's AI `roles`, or the token was not given `ai:use`. |
| 402 | `ai_budget_exceeded` | The project's spend in the budget's current period reached its limit, or its organization's connection reached the spending cap. |
| 403 | `ai_private_media` | An AI feature that sends a file (alt text, AI focal points, image edits, AI tags, transcripts). |
| 400 | `invalid_ai_settings` | `PATCH /v1/projects/:pid/ai`: an unknown field or an invalid value (`details.field`). |
| 502 | `agent_provider_auth` | Instance admins only: the AI provider rejected the API key. Check or replace the key in Server admin › AI. |
| 502 | `agent_provider_setup` | The AI service of the server (or of the organization, when its connection answers) needs an administrator (the key, the credit or the model). Trying again does not help. Instance admins get the cause instead: `agent_provider_auth`, `agent_provider_no_credit` or `agent_provider_model_unknown`. |
| 502 | `agent_provider_no_credit` | Instance admins only: the account at the AI provider has no credit left. Add credit or raise the limit at the provider, or choose another provider. |
| 502 | `agent_provider_model_unknown` | Instance admins only: the AI provider does not know the chosen model. Choose another model in Server admin › AI; for an OpenAI-compatible endpoint also check the base URL. |
| 503 | `agent_provider_rate_limited` | The AI provider is busy (`429`, or it answers that it is overloaded). Wait for `Retry-After`, or add a fallback model in [Server admin › AI](../../../guides/ai/models.md#models-and-fallbacks) so another model answers meanwhile. |
| 504 | `agent_provider_timeout` | The AI provider did not answer in time. Try again, or ask for less at once. |
| 422 | `invalid_llm_settings` | `PATCH /v1/instance/ai` or `/v1/organizations/:oid/ai`: a field is invalid or missing (`details.field`; an incomplete setting also lists `details.missing`), or the stored key cannot be decrypted. |
| 422 | `llm_test_failed` | `PATCH /v1/instance/ai` with `verify: true` (a model failed; nothing was saved) or `POST /v1/instance/ai/test` (the main model failed). |
| 422 | `llm_models_unavailable` | `POST /v1/instance/ai/models` (MCP `list_ai_models`). |
| 422 | `llm_vision_unavailable` | A request with images (alt text, `ctx.llm.vision`, the `altText` action, an image attached in the assistant) while no model in Server admin › AI accepts images. |
| 422 | `llm_pdf_unavailable` | A PDF attached in the assistant has no text Separe can read (a scan), and the model does not read PDF files (Anthropic, OpenAI and OpenRouter do). |
| 409 | `llm_not_configured` | The server has no LLM: AI actions, AI translation, automation steps, plugins' `ctx.llm`, `POST /v1/instance/ai/test` (MCP `test_ai`). |
| 502 | `agent_provider_unreachable` | The AI provider could not be reached (DNS, network, a refused address). Try again; an instance admin checks the base URL in Server admin › AI and outbound access. |
| 502 | `agent_provider_error` | The AI provider has a problem and did not answer. Try again in a few minutes. |
| 422 | `agent_refused` | The model declined the request. Rephrase the instruction, or edit the content yourself. |
| 502 | `agent_output_truncated` | The output hit the model's token limit. Ask for fewer fields or shorter text at once. |
| 422, 502 | `agent_output_invalid` | The model returned no JSON, no usable values (`502`), or values that fail validation (`422`, `details` lists the issues). Also the error of an agent run whose model answered nothing twice. Run the action again, or narrow `paths`. |
| 422 | `nothing_to_generate` | `generate` found no empty fields an agent can write. Pass `paths` to regenerate specific fields, or use `transform`. |
| 422 | `no_target_field` | `summarize` or `seo` on a type without a summary or SEO field. Pass `paths` with the fields to write. |
| 422 | `unsupported_field` | A path names a field type agent actions cannot write (references, images, files…). |
| 422 | `unsupported_path` | A path into an array item (`items[0].title`). Target the array field itself or a top-level or object field. |
| 422 | `ai_excluded` | The field or the document type has `options.aiAssist.exclude: true` (Sanity's convention): AI never writes it and the model never sees it. |
| 422 | `not_an_image`, `no_image` | `altText` or `points` on a field that is not an image, or an image field that has no image yet; `describeImage` on a file that is not an image. |
| 422 | `image_points_off` | `points` on an image field without `options.points`. Turn the option on in the schema ([Image points](../../../guides/images-and-media/images.md#image-points)). |
| 422 | `too_many_image_points` | `points` on an image that already has `options.points.max` points. Remove points first, or raise `max`. The same code is a validation issue of a value with too many points ([Validation codes](../../validation-codes.md)). |
| 404 | `proposal_not_found` | Applying a suggestion that is someone else's or unknown. Run the action again. |
| 400 | `ai_action_placeholder_invalid` | A saved action has an unknown or malformed placeholder, or `{{instruction:<slug>}}` names no instruction that reaches the `action` surface. |
| 403 | `ai_action_placeholder_denied` | A placeholder of a saved action reads an excluded field or a document the caller cannot read. Use another action, or ask an admin. |
| 400 | `ai_action_input_required` | The saved action has `{{input}}` and the run sent no `input`. |
| 422 | `ai_action_unknown_field` | The saved action's path or a placeholder names no field of the type; the hint lists the fields. |
| 422 | `ai_action_unsupported_field` | A saved action cannot write that field (a reference, a file), or the target does not fit (`arrayItem` on a field that is not an array of objects). |
| 422 | `ai_action_wrong_type` | Running a saved action on a document of another type. |
| 409 | `ai_action_limit` | The dataset holds 200 saved actions already. Delete ones nobody uses. |
| 400 | `invalid_ai_instruction` | An instruction field is invalid (`details.field`): the title, slug, body length, activation, `appliesTo`, a lock below organization, an `auto` instruction without a condition, an `on_request` one without a description, or a project route asked for another level. |
| 404 | `ai_instruction_not_found` | No instruction with that id in this scope, or no instruction with that slug applies (`list_ai_instructions { slug }`, the assistant's `read_instruction`). |
| 404 | `ai_instruction_version_not_found` | The instruction has no such version (at most 100 are kept). |
| 409 | `ai_instruction_slug_taken` | The scope has an instruction with that slug. Change that one, or pick another slug. |
| 409 | `ai_instruction_locked` | `replaces` names a locked instance or organization instruction, or a new instruction takes the slug of one. Add your own instruction next to it with another slug, or ask its admin to unlock it. |
| 409 | `ai_instruction_limit` | The scope holds 100 instructions already. Delete or merge some. |
| 409 | `switched_off_above` | The built-in instruction is switched off for the server or the organization (`details.source`), so this level cannot turn it on. |
| 422 | `ai_instructions_too_large` | The save would put a prompt over 24,000 characters of always-on instructions. |
| 422 | `no_organization` | An instruction tool with `level: "organization"` in a project that belongs to no organization. Use `level: "project"`. |
| 400 | `invalid_ai_agent` | `PUT …/ai/agents/:id` with an unknown field, or a name or description that is not valid (`details.field`). |
| 422, 400 | `unknown_toolset` | A custom agent's `tools.toolsets` (`POST`/`PUT …/ai/agents`, `422`) or the MCP URL's `?toolsets=` (`400`, in a JSON-RPC error `-32602` whose `data` carries the fields) names something that is not a toolset: a policy group, a module or a typo. `details.unknown` and `details.valid` list the names; the hint names the closest one ([Toolsets](../../mcp-tools.md#toolsets)). |
| 404, 403 | `ai_agent_not_found` | No agent with that id or slug in the project. The built-in ones are `assistant` and `actions`. `403` for a token whose linked agent is gone. |
| 403 | `ai_agent_disabled` | The project's `actions` agent is turned off: AI actions, saved AI actions, bulk `runAction` and the `ai.saved_action` step refuse before any model call. |
| 422 | `ai_agent_setting_unavailable` | A change to a built-in agent's tools, autonomy, models, budget or limits, a new name for `actions` or `digest`, or a new instruction of the `assistant` agent. Built-in agents change `description` and `enabled`, and the assistant its `name`; how the assistant answers is a persona. |
| 404 | `ai_run_not_found` | No run with that id that you may read (your own, or any as a project admin). |
| 403 | `ai_agents_paused` | A kill switch pauses every agent run of the server, the organization or the project (`details.level`). Runs end; no run starts. |
| 403 | `ai_agent_exceeds_owner` | A custom agent's role or scope would reach more than your own access (`details.beyond`). |
| 403 | `ai_agent_exceeds_starter` | The agent can do more than whoever starts the run (`details.beyond`), at the start or later (the run then fails). |
| 404 | `document_not_found` | A run's `documents` names one that does not exist or that you cannot read (`details.id`). Nothing starts. |
| 422 | `too_many_documents` | A run's `documents` has more than 50 ids. |
| 422 | `conversation_empty` | `POST …/ai/actions/draft` (MCP `draft_ai_action`) with a conversation that has no messages yet. |
| 409 | `conversation_surface` | An assistant turn names another `surface` than its conversation has, or a [Craft](../ai.md#craft) conversation should move back to the panel. |
| 400 | `invalid_plan` | The plan Craft's model sent has a wrong shape: no title, no steps, more than 20, an id used twice or an unknown status. |
| 400 | `invalid_run` | An assistant turn's `run` is not `{ kind: "agent" \| "automation", id }`, or it was sent to the assistant outside projects. |
| 422 | `ai_delegation_limit` | `delegate_to_agent`: a delegation limit stops it (`details.limit`: `depth`, `children` or `tree`; `details.max`). |
| 404 | `ai_agent_template_not_found` | No agent template with that id or slug in the organization (or the copy's template was deleted). |
| 400 | `invalid_ai_agent_template` | A template field is invalid or set per project (`scope`, `models`, `enabled`; `details.field`). |
| 409 | `ai_agent_template_slug_taken` | The organization has a template with that slug. |
| 409 | `ai_agent_template_limit` | The organization keeps at most 50 agent templates. |
| 404 | `ai_recipe_not_found` | No workflow recipe with that id (`GET …/ai/recipes` lists them). |
| 409 | `ai_agent_not_from_template` | Update from template on an agent made in the project. |
| 422 | `ai_delegation_cycle` | `delegate_to_agent`: the agent is itself or already works above this run (`details.chain`). |
| 409 | `ai_agent_slug_taken` | The project has an agent with that slug. |
| 409 | `ai_agent_builtin` | Deleting a built-in agent. Turn it off instead. |
| 409 | `ai_agent_credential_missing` | The agent's credential is gone (a database restore). Save the agent again. |
| 422 | `ai_agent_not_runnable` | A background run or a standing goal of a built-in agent. Runs and goals are for custom agents. |
| 400 | `invalid_ai_goal` | A standing goal's field is missing, unknown or invalid: an empty title, a filter that does not parse, a rule about a field its types do not have or an operator the field does not offer, an unknown type, a schedule under 60 minutes, an unknown event or dataset (`details.field`). |
| 404 | `ai_goal_not_found` | No standing goal with that id on this agent. |
| 422 | `ai_goal_limit` | The agent has 10 standing goals, the most an agent has (`details.max`). |
| 404 | `ai_goal_report_not_found` | No report with that id of this goal. A goal keeps its newest 20 reports and those whose fixes ran. |
| 429 | `ai_goal_check_rate_limited` | A goal checked on demand again within 10 seconds (`details.retryAfterMs`). |
| 409 | `ai_goal_not_checked` | Running the fixes of a goal that has no report yet. Check it first. |
| 409 | `ai_goal_nothing_to_fix` | Running the fixes of a report in which every document met the goal, whose check failed, or whose documents are gone or unreadable to you. |
| 409 | `ai_goal_fix_started` | The fixes of this report already ran (`details.runId`). Check the goal again for a new report. |
| 422 | `ai_goal_document_not_in_report` | Running the fixes for a document the report does not list. |
| 422 | `ai_autonomy_not_allowed` | Autonomy `auto` for an agent whose role cannot publish. |
| 403 | `ai_floor` | Inside an agent run, a delete no person approved. The run holds such calls in All tasks. |
| 429 | `ai_run_limit` | A start past the agent's `limits.runsPerDay` (`details.limit: "runs_per_day"`). Also the error of a run that stopped at one of its limits; see below. |
| 409 | `ai_run_finished` | Cancelling, pausing or taking over a run that already ended. |
| 409 | `ai_run_conflict` | Reverting, replaying or continuing a run that is still active: cancel it, or wait. Also continuing a run that did not stop at a limit, was delegated (`details.rootRunId`) or was continued already (`details.runId`). |
| 409 | `ai_run_paused` | Pausing a run that is paused already. Resume it, or take it over. |
| 409 | `ai_run_not_paused` | Resuming a run that is not paused. |
| — | `ai_run_taken_over` | The error of a run a person took over (not an HTTP answer). Its `result.handover` lists the drafts, proposals and next steps. |
| 409 | `ai_trust_overridden` | A trust entry (`notify` or `silent`) that a wider ask-first entry covers, so it would never act. `details.field` names the entry, `details.requireApproval` the entry that wins. |
| 404 | `ai_run_step_not_found` | Reverting a step of a run that wrote nothing (`details.step`). Pick a step the timeline marks **Wrote**. |
| 409 | `ai_run_step_delegated` | Reverting a step that delegated to another run. Revert that run instead (`details.runId`). |
| 422 | `ai_model_not_allowed` | Replaying a run with a model outside the project's set. `GET …/runs/:id/replay` lists the models. |
| 409 | `ai_model_unavailable` | A replay's model is no longer in the project's set or its connection is gone. Replay again with another model. |
| 502 | `ai_run_failed` | The `ai.agent` automation step: its run failed, was cancelled or stopped at a limit (`details.runId`, `details.error`, `details.stopped`). |
| 409 | `agent_credential` | Changing or deleting an AI agent's credential as a token. Change or delete the agent. |
| 422 | `run_as_agent_credential` | An automation's `runAs.credential` is an AI agent's credential. Run the agent with an `ai.agent` step. Automations saved with one are paused at start. |
| 403 | `ai_assistant_disabled` | The AI assistant is off for the project (the `assistant` agent's `enabled`). |
| 422 | `llm_chat_unavailable` | None of the project's models supports chat with tool calling (the assistant needs one). |
| 403 | `assistant_irreversible` | Outside projects, the assistant's `call_api` was asked to delete or make another change that cannot be undone (a `DELETE`, a restore, purge, erase, wipe or reset path). |
| 403 | `assistant_instance_scope` | Inside a project, the assistant's tool call asked for `scope: "instance"`: the project assistant does not change the server's settings. |
| 404 | `persona_not_found` | An assistant turn or a personas change names a persona that is not here (`details.available` lists the ones that are). |
| 409 | `persona_disabled` | An assistant turn asks for a persona that is switched off here, or a level sets a default it switches off. |
| 400 | `invalid_persona` | A persona of a personas change has the wrong shape, a built-in's or a taken id, an unknown toolset, or Separe is switched off (`details.field` names it). |
| 422 | `schema_change_invalid` | The assistant's or an agent's `propose_schema_change` describes a change that does not fit the schema (an unknown type or field, a field that exists, a kind that is not offered). |
| 409 | `schema_proposal_stale` | Applying a schema proposal after a type it touches changed (`details: { types, baseVersion, version }`). Nothing is written. Ask the assistant again for the change on the current schema. |
| 409 | `schema_undo_refused` | Undoing a schema change that cannot be undone alone: a type changed again since, or other types use it. |
| 409 | `schema_undo_loses_content` | Undoing a schema change that content has used since (`details.losses`). Nothing is changed. |
| 403 | `assistant_mode_person_only` | Someone other than the person signed in to the Studio sets an assistant conversation to `mode: "do"`. |
| 400 | `invalid_location` | An assistant message's `location` has the wrong shape, an unknown key or a value over its cap (`details.field` names it). Fix it as the hint says, or leave `location` out ([the assistant API](../ai.md#the-persons-location)). |
| 409 | `call_continued` | Continuing an assistant conversation after a call it already continued after (`continueAfter`). Send a message to go on. |
| 409 | `call_decided` | Running or cancelling an assistant call that already ran or was cancelled (also from another tab). Nothing to do; ask the assistant again for another change. |
| 410 | `call_expired` | Running an assistant call older than 30 minutes. It did not run; ask the assistant to make the call again. |
| 404 | `call_not_found` | A held call that is not part of this conversation (another conversation, dataset or person). Ask the assistant again. |
| 413 | `ai_attachment_too_large` | An assistant attachment over its limit: 5 MB for an image, 10 MB for a PDF, 200 KB for a text file (`details.maxBytes`). |
| 415 | `unsupported_audio` | A [spoken message](../ai.md#a-spoken-message) that is not webm, ogg, mp4 (m4a), mp3 or wav, that has a picture, is empty, or whose length cannot be read. |
| 413 | `audio_too_long` | A spoken message over 5 minutes (`details.seconds`, `details.maxSeconds`). |
| 415 | `ai_attachment_type` | An assistant attachment that is not a PNG, JPEG, WebP or GIF image, a PDF, or UTF-8 text (plain, Markdown, CSV, JSON). The kind is read from the bytes, not the name. |
| 404 | `ai_attachment_not_found` | An attachment id that is not yours, not in this project (or outside projects), or no longer kept (unsent uploads are removed after 24 hours). |
| 409 | `ai_attachment_sent` | An attachment id sent with a message already. Upload the file again to send it once more. |
| 400, 429 | `ai_attachment_limit` | More than 4 attachments on one message (`400`), or 10 uploads already waiting to be sent (`429`). |
| 403 | `ai_memory_tainted` | "Remember" for the project or the server in a chat that read outside content (a file, a form submission, a web page). Save it for yourself, or suggest it for the project (a project admin reviews it). |
| 404 | `ai_memory_not_found` | Undoing a save that is not yours, not from this conversation, or already removed. |
| 429 | `ai_memory_limit` | The assistant offered more than 3 "Remember this?" cards in one answer. The model reads it and offers the most useful one. |
| 409 | `approval_mismatch` | The stored arguments of a held call differ from the ones it was held with. It was not run; ask the assistant again. |
| 409 | `proposal_decided` | Applying or discarding a proposal that was already applied or discarded (also from another tab). AI action proposals too. Nothing to do. |
| 409 | `proposal_pending` | Running or approving a call that publishes a document while a proposed change to it is undecided in the same conversation or run. `details.proposals` names the changes. Apply or discard them first, or send their ids in `apply` when you run an assistant call. |
| 409 | `proposal_replaced` | Applying or discarding a proposal that a newer one for the same document replaced (`details.replacedBy`). Decide the newer one. |
| 410 | `proposal_expired` | A proposal older than 30 minutes (on its stored time; a restart does not expire it). AI action proposals too. Ask again for the change. |
| 499 | `client_closed` | The request was cancelled while the model was answering (the panel's Stop button, a closed tab). The partial answer is kept. |
| 400 | `approval_unavailable` | A call that has to wait outside projects and that too few people could ever approve. |
| 403 | `studio_only` | An agent (MCP, an API token of any kind, an AI agent, the assistant, `call_api`) made a change that only a person in the Studio makes, or read an area agents cannot read (the firewall, security traffic, sign-ins, sessions, other people's AI preferences). `details.area` names the area and `details.url` the Studio screen ([Agent boundaries](../../permissions.md#agent-boundaries)). |
| 403 | `approval_required` | An agent's call of a route that always waits for a person (modules, plugins, webhooks, CORS, promoting, settings files, copying to another server) reached the route without being held: from an AI run or tool that was not approved, a non-JSON request, or a credential without an MCP form. `details.url` is the Studio screen. |
| – | `credential_gone` | An approved call could not run because the agent credential was deleted or its user lost access; the approval is marked failed. Reconnect the agent. |
| – | `unknown_tool` | An approved call names a tool that no longer exists (a plugin was disabled, a provider removed); the approval is marked failed. |
| 403 | `tool_not_granted` | An MCP call names a project tool that exists, but the credential may not use it: its permission or its type scope does not grant it. A read token calling `list_submissions` gets it, because form submissions are private types. `details` has `tool`, `toolset` and, when a permission is missing, `permission`; the hint says what to grant. A tool outside projects that exists but needs another credential gets it too, with the reason in the message (`create_project` with a project token: it needs an organization token or an organization administrator's or developer's personal credential; the instance and organization tools); `details.credential` names the kind of credential. This holds for direct calls and for `call_tool`. Tools of a module or plugin that is off stay `unknown_tool`. |
| 403 | `insufficient_scope` | An OAuth connection called an MCP tool that needs a scope its grant does not hold, and the person who connected it holds that permission (`upsert_type` without `schema:write`, `create_project` without `admin`). HTTP `403` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"`: the client authorizes again with that scope and the person ticks it on the consent screen. `details` has `tool`, `required` and `scope`. |
| 400 | `invalid_path` | `call_api` with a path that is not absolute, has a query string or `#`, `..`, `//`, a backslash or an ambiguous escape (an encoded slash, backslash or dot, `%25` before two hex digits, a broken escape). Encode an id or a name once, and pass query parameters in `query`. |
| 403 | `path_not_allowed` | `call_api`: a path outside the routes the credential reaches (its projects, their organizations, and the instance for an instance admin's agent credential). For backup targets, see [General](general.md#general-content-and-delivery). |
| 403 | `project_not_allowed` | A tool call (or the path of a `call_api` call) names a project the credential cannot act in. Call `list_projects`. |
| 400 | `project_required` | A multi-project credential called a project tool without `project`. `details.projects` lists them. Also `call_api` without `project` on a path of a project. |
| 400 | `stream_not_supported` | `call_api` on a live stream (Server-Sent Events: `…/data/live/…`, `…/activity/live`, `…/analytics/live`, AI run events, the assistant). It answers at once; `details.route` names the route and the hint what to read instead. |
| 400 | `invalid_arguments` | An MCP tool call with a top-level argument the tool does not have (a typo, or an argument it no longer takes). |
| 400 | `dry_run_unsupported` | `dryRun` on an MCP tool without a `dryRun` argument, or on a `call_api` route, settings section or release action that has no dry run. |
| 400 | `unknown_section` | `get_settings` or `update_settings` with a section that does not exist or whose module is off. The hint lists the sections. |
| 400 | `replace_unsupported` | `update_settings` with `mode: "replace"` on a section that only merges. Use `mode: "merge"`. |
| 400 | `read_only_section` | `update_settings` on a section that is read-only there (the firewall: a person changes it in the Studio). |
| 403 | `human_required` | `decide_task`: approving or rejecting a tool call. Only a person signed in to the Studio decides those; the agent that asked may `cancel`. Other routes: [General](general.md#general-content-and-delivery). |
| 409 | `review_cannot_undo` | Rejecting an agent's draft when there is nothing to undo: somebody changed the same fields since (`details.reason: "edited"`), or the change was not recorded (`not_recorded`). Nothing changed. Decide the text in the editor, then approve to close the task. |
| 409 | `task_closed` | `decide_task` on a request or automation step that is already decided, cancelled or expired, or on a proposal that a newer one replaced or whose run was reverted. `list_tasks` with `status: "closed"` shows the outcome. |

- **`not_an_image`, `no_image`**: Upload the image first. `not_an_image` is `400` from the image editor and the near-duplicate search on an asset that is not an image.
- **`ai_instruction_not_found`**: Inherited instructions are changed at their own level.
- **`ai_instructions_too_large`**: `details.surfaces` lists the prompts (project, dataset, agent, surface, characters). Shorten it, narrow it with `appliesTo`, or make it `on_request`.
- **`ai_agent_disabled`**: A project admin turns it on: `PUT /v1/projects/:pid/ai/agents/actions` with `{ "enabled": true }`, in the Studio.
- **`ai_run_limit`**: As the error of a run (not an HTTP answer), it stopped at a limit before its task was done. `details` is `{ limit, max, setting, left? }`, with `limit` `output_tokens`, `steps`, `tool_calls`, `writes` or `minutes`. The run is `failed` (`timed_out` for `minutes`). Continue it, or raise `details.setting` on the agent ([When a run stops at a limit](../../../guides/custom-agents.md#when-a-run-stops-at-a-limit)). A run that spent its budget has `ai_budget_exceeded` instead and is continued the same way.
- **`approval_unavailable`**: Too few people could approve the call: the organization has no active administrator and the server no active instance admin (for a server call: no active instance admin), or an approval rule asks for more people than there are. `details`: `scope`, `organizationId`, `need`, `have`, `rules`. Make someone an administrator or change the rule in **Approvals** ([Approvals outside projects](../../../guides/approvals.md#approvals-outside-projects)).
- **`studio_only`**: Nothing changed. Tell the user what you wanted to change and why, and give them `details.url`. Do not retry: no role, policy or approval lets an agent through.
- **`approval_required`**: Make the call over MCP (its tool, or `call_api`): it waits for a person in All tasks or Approvals and runs once approved. Over the HTTP API, a token's call of such a route is held the same way and answers `202` with the request.
- **`invalid_arguments`**: `details` is `{ tool, unknown, known }`; the hint lists the tool's arguments. Nothing runs.
- **`dry_run_unsupported`**: Nothing runs. `describe_api { filter }` marks the routes that support it.
- **`ai_private_media`**: The file is in a private dataset and the project does not allow AI to send its files (`settings.ai.privateMedia`, Settings › AI › Advanced). `422`: a private file (form upload), which is never sent.
- **`invalid_ai_instruction`**: Also an entry of `ai.instructions` in settings as code.
- **`schema_change_invalid`**: `details: { change, op }` names the operation; the hint lists what exists. The model gets it as the tool's result.
- **`schema_undo_refused`**: `details.types` names the types that changed since. Change them in the type builder, or ask the assistant for the change you need now.
- **`schema_undo_loses_content`**: send `confirm: true` to undo anyway. The documents and values stay stored.
- **`assistant_mode_person_only`**: agents, tokens, team chats and "see as" always ask. The person turns on **Do it** in the Studio.

- **`path_not_allowed`**: `call_api` with a path outside the project's routes (`/v1/projects/<project>/…`, `/p/<project>/<version>/…`, its saved views, dashboards and plugin routes) and its organization's routes (`/v1/organizations/<organization>/…`). Other projects and other organizations are not reachable, and project tokens cannot reach organization routes. The instance routes (`/v1/instance/…`) are reachable only for an instance admin's personal agent token or connection with `admin` and no limit to some projects or an organization; anyone else gets this code, before any approval.
- **`stream_not_supported`**: `call_api` returns one response, so it refuses the live streams at once. `describe_api` marks them `stream: true, callable: false`. Read the same data with the tool or route the hint names (`wait_for_changes`, `list_activity`, `get_analytics_overview`, `list_ai_runs`).
- **`ai_disabled`**: The project may not use the server's models, and its organization has no [connection of its own](../../../guides/ai/projects.md#connections-of-an-organization). An instance admin allows the project to use the server's models (**Allowed to use the server's models** in Server admin › AI › Projects): `PATCH /v1/projects/:pid/ai { "enabled": true }` (MCP `update_settings`, section `ai`). See [Server AI: Projects](../../../guides/ai/projects.md#projects).
- **`ai_forbidden`**: `details.roles` lists the allowed roles. A project admin adds the role, or gives the token `ai:use`.
- **`ai_budget_exceeded`**: `details` has `period` (`day`, `week` or `month`), `spentUsd`, `limitUsd`, `periodStart` and `resetsAt` (UTC). For the [cap of an organization's connection](../../../guides/ai/projects.md#spending-cap) it has `scope: "organization"`, `organizationId`, `period`, `periodStart` and `resetsAt`, without amounts. Logged with status `budget`.
  - The hint says when AI resumes, and how an instance admin raises the limit. `0` is unlimited:

    ```http
    PATCH /v1/projects/<project>/ai
    Content-Type: application/json

    { "budget": { "limitUsd": <USD>, "period": "…" } }
    ```
- **`invalid_ai_settings`**: `details.field` names the field, for example `roles[1]`, `knowledge.sources[0].dataset` or `models[0]`. The `hint` lists what is allowed. `assistant` and `contexts` are refused with a hint to the assistant agent and to instructions.
- **`invalid_llm_settings`**: The `hint` names the accepted values. A key or header value with a line break or an environment reference (`env:NAME`) is refused: paste the value itself. See [Server AI](../../../guides/ai/operations.md#troubleshooting).
- **`llm_test_failed`**: `details.code` is the first failure's provider error, and `details.response` its answer. `details.results` holds every model's result. The `hint` names the fix: key, base URL, model id or JSON schema support.
- **`llm_models_unavailable`**: The provider refused the key, could not be reached or has no model list (`details.status`, e.g. `404` for many gateways: type the model id instead).
- **`llm_vision_unavailable`**: Set **Accepts images** on a model that can see them, or add one as a fallback.
- **`llm_not_configured`**: Or the organization's connection cannot be used (`details.organizationId`): an administrator enters its key again in Organization settings › AI. Or none of the models the project picked is in Server admin › AI any more. Choose a provider in [Server admin › AI](../../../guides/ai.md), or set the project's `models` again.
- **`unsupported_field`**: Use text-like fields, numbers, booleans, dates, slugs, Portable Text, string arrays and objects of those.
- **`ai_excluded`**: Remove the option, or pick another field.
- **`ai_agents_paused`**: Whoever paused it resumes it: `PUT /v1/projects/<project>/ai/agents/pause { "paused": false }` (or the organization's or the instance's route; MCP `set_ai_agents_paused`).
- **`ai_agent_exceeds_starter`**: Ask someone with that access to start the run, or narrow the agent (a lower role, fewer datasets or types).
- **`document_not_found`**, **`too_many_documents`**: Hand the run only documents you can read, at most 50. For more, start several runs, or name a query in the task.
- **`conversation_empty`**: Ask the assistant first, then save the conversation as an action.
- **`conversation_surface`**: Leave `surface` out to go on with a conversation, or start a new one. `details.surface` is the one it has.
- **`invalid_plan`**: The model reads it and sends the plan again. People do not see it.
- **`unsupported_audio`**, **`audio_too_long`**: Record again, in shorter parts. `details.formats` lists what is read.
- **`invalid_run`**: Send `run` as `{ "kind": "agent", "id": "<run>" }` (an AI run) or `{ "kind": "automation", "id": "<run>" }`, in a project's assistant.
- **`ai_delegation_limit`**, **`ai_delegation_cycle`**: the agent's model reads them as the result of `delegate_to_agent` and does the task itself or reports what is left. A project admin changes `limits.maxDelegations` (0 to 3) ([Delegation](../../../guides/custom-agents.md#delegation)).
- **`ai_budget_exceeded`** of a run: `details.scope` is `project`, `organization` (the cap of its connection), `agent` (its period budget cannot cover the run's reservation; `details.spentUsd`, `reservedUsd`, `runUsd`) or `run` (the run spent its own budget).
- **`ai_assistant_disabled`**: A project admin turns it on: `PUT /v1/projects/:pid/ai/agents/assistant { "enabled": true }` in the Studio (Settings › AI › Agents). Instance admins are exempt.
- **`llm_chat_unavailable`**: Add an Anthropic, OpenAI, OpenRouter or OpenAI-compatible model in Server admin › AI.
- **`assistant_irreversible`**: Tell the person where to do it in the Studio: Server admin (users, organizations, backups) or the organization's settings.
- **`assistant_instance_scope`**: Open the assistant in Server admin (outside projects) for the server's settings.
- **`persona_not_found`**: Pick one of the personas in the hint (`GET …/ai/assistant/status` lists them).
- **`ai_attachment_type`**, **`ai_attachment_too_large`**: `GET …/ai/assistant/status` lists what this model reads (`attachments.images`, `attachments.pdf`) and the limits. Paste a long text as a shorter file, or the part that matters.
- **`llm_pdf_unavailable`**: Paste the text you need from the PDF, or pick a model that reads PDF files (Anthropic, OpenAI or OpenRouter) in Server admin › AI.
- **`ai_memory_tainted`**: Start a new conversation without the file or submission to save for everyone, or pick **Remember for me** or **Suggest for the project**.
- **`persona_disabled`**: Pick another persona, or switch it on: Settings › AI › Personas.
- **`invalid_persona`**: Fix the field the message names; the hint shows the shape.
- **`human_required`**: Tell the user to decide it under **All tasks**.

## Custom MCP servers

The [custom MCP servers](../../../guides/mcp-servers.md) of a project: the routes under `/v1/projects/:projectId/mcp-servers`, and the servers at `/mcp/:address`.

| Status | Code | When it happens · what to do |
|---|---|---|
| 422 | `invalid_mcp_server` | A title, text or definition does not fit. `details.field` names the place, such as `types.post.filter`; the hint lists what is possible. |
| 403 | `mcp_server_beyond_access` | The server would give something you do not have yourself (`details`). Leave it out, or ask a project admin to set the server up. |
| 403 | `person_required` | A project token tried to make or take over a server. A server belongs to a person: use the Studio, a personal agent token or an OAuth connection. |
| 409 | `mcp_server_changed` | Somebody saved the server since you read it (`details.revision`). Read it again and repeat your change. |
| 409 | `mcp_server_stopped` | A dry run of a change to a server that shows nothing, because its owner cannot read the content. Take it over (`takeOver: true`), or choose other content. |
| 409 | `too_many_mcp_servers` | The project has 20 servers (`details.max`). Delete one. |
| 409 | `too_many_tokens` | The server has 50 tokens. Delete the ones nobody uses. |
| 404 | `mcp_server_not_found` | No server answers at this address: it was deleted or turned off, the module is off, or the address is mistyped. |
| 422 | `reference_not_visible` | A write points at a document or file the server does not show, or that does not exist (`details.ids`). Search for one that is there. |
| 403 | `published_only` | Something other than published content was asked of a connection that reads published content only. Leave `perspective` out. |

At a server's address `401 invalid_token` means one of four things. The message says which:

- the token is unknown, or belongs to another server;
- it has expired;
- the server is stopped: its owner, or whoever made the token, lost access to the project;
- the OAuth connection has expired, or its person may not use the server any more.

## Chat app

The [chat app](../../../guides/chat-channels.md): a project's chat app connections, the platform's events and a person's linked chat accounts.

| Status | Code | When it happens · what to do |
|---|---|---|
| 401 | `chat_signature_invalid` | `POST /p/:projectId/v1/chat/:id/events`: the request is not signed by the chat platform for this connection (a missing or bad signature, another app, expired or too old). Google Chat: check the Cloud project number, and that the authentication audience is **Project number**. Slack: check the signing secret and the server's clock. Teams: check the app ID and the messaging endpoint. |
| 403 | `chat_workspace_refused` | The same route: the request is signed, but it comes from another Slack workspace or Teams tenant than the connection's. Use the app in the connected one, or save the credentials of the right app. |
| 422 | `invalid_chat_connection` | `POST` or `PATCH …/chat-connections`: a field is invalid (`details.field`), for example the project number is not digits, the Slack token is not a bot token or the Teams app ID is not a GUID. Also a `space` of a test that is not one of this platform. |
| 409 | `chat_connection_incomplete` | `POST …/chat-connections/:id/test` (or a send) while a credential is missing (`details.missing`), or a stored one cannot be read (was `SEPARE_SECRET_KEY` changed?). Add them with `PATCH`, then test again. |
| 409 | `chat_connection_in_use` | `DELETE …/chat-connections/:id` while Google Chat channels send through the connection. `details.channels` lists them (`id`, `name`). Delete them, or pick another connection in them (Settings › Notifications › Channels), then delete the connection. |
| 409 | `chat_connection_off` | A Google Chat channel sends through a connection that is turned off. Turn it on in Settings › Notifications › Chat app. |
| 502 | `chat_platform_error` | The chat service refused the app's credentials or a message (`details.status`, for Slack also `details.error`). Check the credentials and that the app is a member of the space or channel; for Google Chat also that its API is enabled in the Cloud project. |

## OAuth error codes

The OAuth endpoints (`/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`) answer in the OAuth format ([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749#section-5.2)):

```json
{ "error": "<code>", "error_description": "…" }
```

- `/oauth/authorize` redirects back to the client with `error` when it can.
- The consent API (`/v1/oauth/requests/…`) uses the Separe envelope, with the same codes.
- MCP clients handle these themselves. You see them when a client is misconfigured.

| Status | Code | When it happens · what to do |
|---|---|---|
| 400, 404 | `invalid_request` | Malformed body, `state` over 2048 characters, or no PKCE (`code_challenge` with `code_challenge_method=S256` is required). `404` for a consent request that expired or does not exist. |
| 400 | `invalid_client_metadata` | Registration with an unsupported `token_endpoint_auth_method`, `grant_types` without `authorization_code`, or `response_types` other than `["code"]`. |
| 400 | `invalid_redirect_uri` | Registration without 1 to 10 redirect URIs, or a URI with a fragment, plain http to a non-loopback host, or a scheme other than https, loopback http or a reverse-domain private-use scheme (`com.example.app:`). |
| 401 | `invalid_client` | Unknown `client_id` or failed client authentication. Register the client again. |
| 400 | `invalid_grant` | An authorization code or refresh token that is unknown, used, expired or revoked, a `redirect_uri` that differs from the authorization request, a failed PKCE check, or a grant whose approving user lost access. Start the authorization again. |
| 400 | `invalid_scope` | An unknown scope, approving a permission the client did not request, or `admin` for the HTTP API resource. Supported scopes are the project permissions. |
| 400 | `invalid_target` | `resource` is neither this server's MCP endpoint (`<SEPARE_PUBLIC_URL>/mcp`) nor its HTTP API (`<SEPARE_PUBLIC_URL>/v1`), or differs from the authorization request. |
| 400 | `unsupported_grant_type` | `grant_type` other than `authorization_code` or `refresh_token`. |
| 403 | `access_denied` | Registration is disabled (`SEPARE_OAUTH_DCR=0`), the person denied consent, or the approver lacks the project or permission. |
| 403 | `agent_policy_requires_mcp` | An HTTP API call with a login (`separe login`) whose grant has an agent policy, or a write with an API token (project or organization) that carries an agent policy: approvals exist only on MCP. |

- **`agent_policy_requires_mcp`**: Make the change over MCP, where the policy applies (`call_api` reaches the same routes). Or remove the policy: from the grant under **Account › Connections**, from a token under **Settings › API › Tokens**. Tokens with a policy can still read over HTTP (`GET` and the [`POST` requests that only read](../../http-api.md#post-requests-that-only-read)).
