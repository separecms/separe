Summary:
- Replay an AI run with another model or other instructions (a dry run by default), and revert one step of a run from its timeline (TES-772).
- Agents get trust per action (propose, act and notify, act silently), quiet hours, and can ask a person a question; standing goals can propose or make their fixes after a check, and project admins choose per field whether an agent's suggestion is shown, hidden or applied (TES-773).

### Added

- **Replay a run** (TES-772). **Replay** on a finished run's page runs its task again as a new run linked to it: **Dry run** (the default), **Proposals** or **Live**, with another model of the project's set or other instructions for that run only. The original lists its **Replays**; the replay names the run it replays. HTTP `GET` and `POST /v1/projects/:pid/ai/runs/:id/replay`; MCP `replay_ai_run` (`options: true` lists the modes, models and instructions). Activity `ai.run_replayed`. Errors `ai_model_not_allowed`, `ai_model_unavailable`.
- **Revert one step** (TES-772). The timeline marks the steps that wrote (**Wrote**) and **Revert this step** undoes only that step, with the run revert's plan and confirmations; a reverted step shows **Reverted**. `POST …/runs/:id/revert { step }` and `revert_ai_run { step }`. Errors `ai_run_step_not_found`, `ai_run_step_delegated`.
- **Trust per action** (TES-773). An agent's `trust` maps a tool or policy group to `propose`, `notify` (it acts and the starter gets an Inbox update, activity `ai.agent.acted`) or `silent`. The agent's page sets it per action (edit drafts, publish, media, automations) next to **Ask a person first**. The fixed floor and the ask-first list always win.
- **Ask a person** (TES-773). A custom agent's background run asks a question with its tool `escalate_to_person` (to its starter, the admins or the editors) and waits: the question is a request in Tasks and the Inbox's **Needs you** (activity `ai.agent.escalated`); **Send answer** gives the agent the answer, **Decline** lets it go on without one. At most 3 per run.
- **Quiet hours** (TES-773). An agent's `quietHours` (`from`, `to`, time zone) hold the runs automations, schedules and goals start until they end.
- **Goal modes and events** (TES-773). A standing goal's `mode`: **Report only** (the default), **Propose fixes** or **Fix** after each automatic check, the runs started as the admin who set the mode. New events `form.submitted` and `goal.issues_found` (one goal's findings wake another); a check that finds documents records `ai.goal.issues_found` for the Inbox.
- **Agent suggestions** (TES-773). Settings › AI › **Agent suggestions** (`suggestions` in the project's AI settings): per document type and field, an agent's suggested edit is shown in Tasks, hidden, or applied to the draft at once (revertible from the run).
- The demo: the SEO reviewer has trust per action and quiet hours, a second goal in mode Propose fixes, the Editor in chief's run has a dry-run replay, and a suggestion rule hides an agent's change of a slug.

### Changed

- The standing goals list (`GET /v1/projects/:pid/ai/agents/:id/goals`, `list_ai_goals`) answers `modes`, the modes a goal can have, in place of the constant `mode: "dry_run"`; each goal keeps its own `mode`.
- A run that failed because no model is set up says so in plain words, with a link to Settings › AI.
- The agent page's title has no icon.
