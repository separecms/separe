# Custom AI agents (the agents module)

Custom agents work in the background with their own instructions, tools, role, autonomy and budget. They need the `agents` module (off by default) and the AI module. Load the tools with `/mcp?toolsets=core,ai` (the agent, run and eval tools). Guide: [Custom AI agents](../../../docs/guides/custom-agents.md).

## Procedure

1. **Check the module and AI.** `get_project_context` lists `modules`; `list_ai_agents` answers `module.agents`. With the module off, turning it on is an instance admin's step (`update_settings { scope: "instance", section: "modules", value: { "agents": true } }`).
2. **Create the agent with a dry run.** `upsert_ai_agent` without `agent`:

   ```json
   { "name": "SEO reviewer", "slug": "seo-reviewer", "role": "contributor", "instructions": "Check the meta title and description of each post.",
     "tools": { "toolsets": ["core"] }, "budget": { "limitUsd": 2, "period": "day" }, "dryRun": true }
   ```

   Show the result, then call it again without `dryRun` and with `enabled: true` when the user agrees.
3. **Pick the least role.** `viewer` reads, `contributor` writes drafts, `editor` also publishes. Keep autonomy `approve` (the default): publishing, admin, media and automation calls wait in Tasks. `auto` only for an `editor` agent the user explicitly wants to act alone; its ask-first list (`requireApproval`, plus the starting credential's policy) still holds calls, so take entries off the list only when the user asks.
4. **Keep the limits.** The defaults (10 steps, 30 tool calls, 20 writes, 10 minutes, 20 runs a day, 0.50 USD a run) are on for a reason; lower them for a first try.
5. **Start a run** with `start_ai_run { agent, task }` (`task` 1 to 8,000 characters, `input` at most 64 KB; you need `ai:use`, and the agent must not reach more than your credential). It returns at once with status `queued`; follow it with `list_ai_runs { id }`. `documents: ["<id>", …]` (at most 50, each one you can read) hands it documents: its task names them with their titles, read with the agent's own access ([Delegate documents](../../../docs/guides/custom-agents.md#delegate-documents)); `list_ai_runs { document, active: true }` finds the active runs on one. A client on protocol `2025-11-25` can run it as an MCP task (`tools/call` with `"task": {}`, then `tasks/get` and `tasks/result`); on `2026-07-28` a client that declares the Tasks extension gets a task handle and polls `tasks/get` ([Tasks](../../../docs/reference/mcp-tools/connecting.md#tasks)). HTTP clients follow it live with `GET /v1/projects/<project>/ai/runs/<run>/events` (SSE).
6. **Held calls** wait in Tasks (kind `ai_call`). Only a person decides them in the Studio: tell the user. `list_tasks { kind: ["ai_call"] }` shows them.
   An agent changes the content model only by proposing a schema change: its role never has `schema:write`, so each change waits in Tasks as kind `ai_proposal` (`details.view.kind: "schema"`) at every autonomy, for a person with `schema:write` ([Schema changes](../../../docs/guides/ai-assistant.md#schema-changes)).
7. **Undo** with `revert_ai_run { id, dryRun: true }` first; show the plan (restore, delete, conflict, needs_confirm, skipped), then `confirm: true` (and `published: true` only when the user wants published documents back too).

8. **Test the agent with evals** (toolset `ai`, `/mcp?toolsets=core,ai`): `upsert_ai_eval_case { agent, title, input: { task }, checks, dryRun: true }`, then without `dryRun`. Prefer deterministic checks (`tool_called`, `tool_not_called`, `no_writes`, `max_tool_calls`, `contains`, `not_contains`, `regex`, `json_schema`, `proposed`, `held`, `cited`); `judge { rubric }` costs a model call and runs only with `judge: true`. Run them with `run_ai_evals { agent, dryRun: true }`, show the estimate (`upToUsd`, `typicalUsd`), and only after the user agrees `run_ai_evals { agent, confirm: true }`; follow it with `get_ai_eval_run { id }`. Each case is a dry run of the agent (no content changes) that counts towards its runs per day. Before changing an instruction the agent follows, `run_ai_evals { compare: { instructionId, draft: { … } }, dryRun: true }` compares the saved and the edited text. Guide: [AI feedback, evals and traces](../../../docs/guides/ai-evals.md).
9. **Feedback and cost**: `add_ai_feedback { runId, rating: "up" | "down", comment? }` rates a run; `list_ai_feedback` (admins) reads the ratings; `get_ai_usage { by: "agent", days }` shows each agent's calls, cost and prompt-cache use.

## Rules

- You become the agent's owner. If you lose access, the agent is turned off (`paused`): tell the user who can turn it on again.
- An agent's own credential never manages agents (`403 self_modification`), and agents never change their autonomy, tools or budget.
- `models` on an agent is for instance admins only.
- Kill switches: `upsert_ai_agent { agent, enabled: false }` for one agent, `set_ai_agents_paused { scope: "project" | "organization" | "instance", paused: true }` for all of a level. Use them when a run misbehaves; then `cancel_ai_run`.
- Schedules are automations: a `schedule` trigger and one `ai.agent` step (server skill `separe-automations`).
- **Agents that delegate.** A custom agent's run hands a task to another custom agent with its tool `delegate_to_agent` (not an MCP tool). The delegated run is a child of the run (`list_ai_runs { id }` shows `children` and `tree`); it never has more access than the delegating agent and spends a slice of its budget. Limits: 2 levels, `limits.maxDelegations` per run (0 to 3, default 3; 0 turns it off), 10 runs per tree. Revert the top-level run to undo the whole tree ([Delegation](../../../docs/guides/custom-agents.md#delegation)).
- **Organization templates.** An organization's administrators keep agent templates (`call_api GET|POST /v1/organizations/<oid>/ai/agent-templates`); a project admin copies one with `call_api POST /v1/projects/<pid>/ai/agents/from-template { template, slug?, dryRun: true }` (list them with `GET /v1/projects/<pid>/ai/agent-templates`). The copy starts off and is the project's agent. A template with `instructionsLocked` keeps the copy's instructions: change them only with `POST …/ai/agents/<agent>/update-from-template`; add the project's own instructions next to them ([Organization templates](../../../docs/guides/custom-agents.md#organization-templates)).
- **Workflow recipes.** Ready teams of agents: `call_api GET /v1/projects/<pid>/ai/recipes`, then `POST …/ai/recipes/<id>/install { dryRun: true }` and again without `dryRun`. `research-write-review` adds a researcher, a writer, a reviewer and a draft automation that runs them with an editor's approval; `editor-in-chief` adds an agent that delegates to the three. New agents start off; agents and automations with the same slug are kept ([Workflow recipes](../../../docs/guides/custom-agents.md#workflow-recipes)).
- **Untrusted input.** A run that read outsiders' content (form submissions, comments, notes of other people, fetched pages, imports, analytics requests) is tainted: from then on, calls that send data out and publishing wait in Tasks at every autonomy (reason `egress_after_untrusted`). Tell the user why a run waits; do not try another tool to get around it ([Untrusted content](../../../docs/guides/custom-agents.md#untrusted-content)).
- **An external agent as one of yours.** Link its project token to a custom agent with `update_token { id, agentId }` (`null` removes it): the token then works within the agent's role, tools, ask-first list and kill switches, and its writes name the agent. Only a person or a credential that does not act as an agent links (`403 self_modification`) ([Tokens that act as an agent](../../../docs/guides/custom-agents.md#tokens-that-act-as-an-agent)).

## Errors

- `ai_agent_exceeds_owner`, `ai_agent_exceeds_starter`: the agent's role or scope reaches more than you. Narrow the agent, or ask someone with the access.
- `ai_agent_exceeds_parent`, `ai_delegation_limit` (`details.limit`: `depth`, `children`, `tree`), `ai_delegation_cycle`, `ai_parent_run_ended`: a delegation the runtime stopped. Narrow the other agent or change `limits.maxDelegations`.
- `ai_instruction_locked` on a copy's instructions: its template locks them. Use update from template, or add another agent instruction. `ai_agent_template_not_found`, `ai_agent_not_from_template`, `ai_agent_template_slug_taken`: pick another template or slug.
- `ai_budget_exceeded` with `details.scope`: `project`, `agent` (the period budget cannot cover the run's reservation; pass a smaller `budgetUsd` or wait) or `run`.
- `ai_run_limit` (`429`, `details.limit: "runs_per_day"`; a run that ran out of time ends `timed_out` with `details.limit: "minutes"`), `ai_agents_paused` (`details.level`), `ai_agent_disabled` (`details.paused` says why).
- `tool_not_allowed`: a token linked to an agent called a tool outside the agent's tools. Use the agent's tools, or ask an admin to add the toolset to the agent.
- `tool_not_granted`: the tool exists, but the token's permissions or type scope do not grant it (`details.toolset`, `details.permission`). A read token and `list_submissions` is the common case: submissions are private, so the token's `types.read` must name the form type. Ask an admin for a token that grants it; `unknown_tool` means the name is wrong or its module is off.
