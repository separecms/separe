Summary:
- AI › Activity is now two pages, **Usage** and **Calls**, in Server admin › AI and in a project's Settings › AI: tiles against the period before, charts by hour, day or week, breakdowns with Show all, and one filter bar in the URL.
- The AI log takes more filters: period presets, provider, agent, cost and latency ranges, metadata search, `not.<dim>` and sorting; `GET …/ai/calls/facets` lists the values to filter by; the MCP tools take the same.

### Added

- **AI › Usage** (Server admin › AI › Usage, Settings › AI › Usage): cost, calls, tokens and average latency, each with its change against the period of the same length before; cost and tokens per hour (72 hours or less), per day or per week (beyond four months), starting at the first call of a long period; breakdowns by model, feature, person or agent and project, the top six with **Show all**, a row filters the page; the prompt cache by agent (server) or the usage by agent (project) and the budget.
- **AI › Calls** (Server admin › AI › Calls, Settings › AI › Calls): the AI log, the assistant conversations and, in a project, the runs, one list at a time. The calls sort by time, tokens, cost or latency, and have the quick filters **Failed**, **Slow** and **Expensive**. A call's page shows the agent run it belongs to and the share of input tokens from the prompt cache; calls and conversations without a project read *Server*.
- One filter bar for Usage and Calls at both levels: the period (24 hours to a year, today, yesterday, this or last month, a custom range), and filters for project, feature, model, provider, person or agent, status, cost and latency, with the values and their calls. Every filter is in the URL; **Calls** on the Usage page opens the list with the same filters.
- `GET /v1/projects/:pid/ai/calls` and `…/usage` (and the instance routes): `range` and `tz`, `provider`, `agent`, `cost` and `latency` ranges, `q` (metadata only, never prompts), `not.<dim>`, `project=(none)` on the instance routes, and on the list `sort` and `order`. The usage takes `compare=previous` (adds `previous`) and has `byHour` for 72 hours or less.
- `GET /v1/projects/:pid/ai/calls/facets` and `GET /v1/instance/ai/calls/facets`: each dimension's values with their calls under the other filters.
- MCP `list_ai_calls` and `get_ai_usage`: `range`, `tz`, `provider`, `agent`, `cost`, `latency`, `q`, `run` and `exclude`; `list_ai_calls` takes `sort` and `order`, `get_ai_usage` takes `compare`.

### Changed

- The sidebar's **Server admin › AI › Activity** and the project's **Settings › AI › Activity** tab are replaced by **Usage** and **Calls**. Their addresses redirect: a list or a call, conversation or run opens under `…/ai/calls`, the report under `…/ai/usage`, and `days=` becomes the matching period preset.
- Links to an AI run (tasks, automation runs, evals, custom agents, run notification emails, Data retention) open `settings/ai/calls/<id>`.
- Invalid AI log filters answer `400 bad_request` with a `hint`: an unknown status, period preset, sort or dimension, a malformed range, and `from` after `to`.
