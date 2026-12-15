Summary:
- AI agent runs can be paused, resumed and taken over: the person who takes over gets the run's drafts, proposals and planned next steps (Studio, HTTP and MCP `update_ai_run`).
- New agent › From a template opens a gallery of six ready agents (SEO reviewer, copy editor, translator, freshness reviewer, link checker, alt text writer), filled in for the project and checked with a dry run.
- Agent suggestion rules name the custom agent they cover, and the server refuses a trust entry that an ask-first entry overrides.

### Added
- **Pause, resume and take over a run** (TES-844). The run's starter or a project admin pauses a background run (`POST …/ai/runs/:id/pause`): a queued or waiting run waits at once, a working run after its current step. Decided approvals and finished delegated runs do not wake it. Resume (`…/resume`) queues it again. Take over (`…/take-over`, `content:write`) ends it as cancelled with `ai_run_taken_over`, and `result.handover` lists the drafts it wrote, its proposals in Tasks, and the calls it held or planned next. The run page has **Pause**, **Resume** and **Take over**, a **Paused** status and a **Taken over** card. MCP: `update_ai_run { id, action }`. Activity: `ai.run_paused`, `ai.run_resumed`, `ai.run_taken_over`. Errors: `409 ai_run_paused`, `409 ai_run_not_paused`.
- **Agent template gallery** (TES-844). **New agent › From a template…** shows the organization's templates and six ready agents as cards with their role, autonomy and what they write. A ready agent takes its parameters with this project's defaults (the document type it writes, the languages of a translator), shows a dry run of the agent, and is added off. HTTP: `GET …/ai/agent-templates` answers `builtIn`; `POST …/ai/agents/from-template { template, params }` (`422 invalid_template_params`). MCP: `list_ai_agents { templates: true }`, `upsert_ai_agent { template, params }`.
- **Demo:** the demo admin's paused run and a run the demo admin took over (the Researcher), and the ready agents filled in for the Demo site.

### Changed
- **Agent suggestions cover custom agents only.** A rule in Settings › AI › Agent suggestions names one custom agent or every custom agent (`agent`, default `*`). The Studio assistant and the AI actions always show their suggestions as proposals.
- **Trust that would never act is refused.** Saving `notify` or `silent` for an action that a wider ask-first entry covers answers `409 ai_trust_overridden` (`details.field`, `details.requireApproval`). The Studio leaves such entries out when it saves.

### Fixed
- **Run cost.** The run page said "of $0.20 reserved for it" when nothing was reserved. It now shows the run's budget, and the amount held only while the run works.
- **Read-only AI conversations** render the assistant's Markdown and its document links instead of plain text.
