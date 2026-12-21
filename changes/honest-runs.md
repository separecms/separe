## AI runs that say when they did not finish

Module: ai, agents

Summary:
- Breaking: an AI agent's run that reaches a limit before its task is done is `failed` with `ai_run_limit`, not `succeeded`.
- Added: **Continue** goes on with a run that stopped at a limit, in the Studio, over HTTP and over MCP, without repeating its changes.
- Changed: the default limits of AI agents and the assistant fit writing an article or translating a post.

### Added
- **Stopped at a limit.** A run's page, the runs list, an agent's activity, goals, automations, delegated runs, emails, webhooks, dashboards, the activity log, HTTP and MCP name the limit a run stopped at (`stopped: { limit, max, setting, left }`), what is left when the agent said it, and what to do next ([When a run stops at a limit](docs/guides/custom-agents.md#when-a-run-stops-at-a-limit)).
- **Continue** a stopped run: `POST /v1/projects/:pid/ai/runs/:id/continue`, `update_ai_run { action: "continue" }` or the button on its page. A new, linked run goes on with what the first one knew, with a fresh allowance and the checks of any start. **Change this limit** opens the setting on the agent's page.
- **The last rounds are for the result:** an agent hears how many rounds are left near its step limit.

### Changed
- **Default limits.** Custom agents: 40 steps, 120 tool calls, 12,000 output tokens per model call and 20 minutes (from 10, 30, 4,096 and 10). The budget of 0.50 USD per run stays the guard. The assistant: 20 rounds, 60 tool calls, 12,000 output tokens and at most 1 USD per message (from 8, 24 and 4,096, without a cap of its own). The ready agents and recipes use the same defaults.
- **The runs list** shows the status next to the agent.

### Fixed
- **A run that spent its whole output on reasoning** ended as succeeded with an empty answer. The model is asked once more, with less reasoning; if it is cut off again, the run stops at the output limit. An empty answer without any change is a failure (`agent_output_invalid`).
- **A tool call cut off by the output limit** never runs; the agent is told to make it again. This also holds in the assistant.
- **A cancelled run** says **Cancelled**, not *Done: nothing changed*.

### Upgrade notes
- **Runs that reach a limit are `failed`** (`timed_out` for the time limit) with the error code `ai_run_limit`. They fire the webhook `ai.run.failed` instead of `ai.run.succeeded`, fail an automation's `ai.agent` step (`ai_run_failed`; handle it with `onError`) and lower an agent's success rate. Read `stopped` to tell them from other failures.
- **Stored limits that equal the old defaults** (10 steps, 30 tool calls, 4,096 output tokens, 10 minutes) take the new ones, in agents and organization templates. Other numbers stay. To keep an old number, set it again on the agent's page.
