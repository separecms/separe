Summary:
- Standing goals for custom agents: a goal such as "Every product has a description" with a check that finds the documents missing it, checked on a schedule, after publishing or uploads, or on demand. Each check is a dry run with a report; the fixes run as proposals that wait in Tasks.

### Added

- **Standing goals** (the `agents` module): a custom agent keeps goals, each a plain statement with a deterministic check: a GROQ filter (`query`), validation errors, broken references or outdated and missing translations, narrowed to document types. Checks read the current content with the agent's access, call no model and change nothing. Settings › AI › Agents › an agent › **Standing goals**: add and edit goals, Check now, the newest report with its first documents, the full report. New goals are off. TES-773
- **Reports**: which documents miss the goal and why, what the agent would do (the documents of one run, how many runs, or why it cannot run now) and the estimated cost of the first run. A goal keeps its newest 20 reports. TES-773
- **When goals are checked**: on a schedule (every hour or more, or a cron with a time zone), after a document of its types is published or an asset is uploaded (at most once every 15 minutes), or on demand, while the goal and the agent are on; kill switches and the project's AI switch stop the checks. TES-773
- **Run the fixes as proposals**: from a report, a run of the agent at autonomy suggest, handed the report's documents; every change waits in Tasks for a person, whatever the agent's own autonomy. TES-773
- **Fix runs in few steps**: the fix task asks the agent to read the handed documents in one round and propose every change in the next, so an agent with the default step limit gets through a report. TES-773
- **HTTP and MCP**: `GET|POST /v1/projects/:pid/ai/agents/:id/goals`, `GET|PUT|DELETE …/goals/:goal`, `POST …/goals/:goal/check`, `GET …/goals/:goal/reports/:report`, `POST …/goals/:goal/fix`; the tools `list_ai_goals`, `upsert_ai_goal`, `delete_ai_goal`, `check_ai_goal` and `run_ai_goal_fixes` (project admins, on the fixed floor for agents' own runs). Activity: `ai.goal_created`, `ai.goal_updated`, `ai.goal_deleted`, `ai.goal_checked`, `ai.goal_fix_started`. TES-773
- **Demo**: the SEO reviewer has the goal "Every blog post has an SEO description" with a stored report. TES-773

### Changed

- **Agent runs keep the autonomy they started with**: a run works at the lower of the agent's autonomy and the autonomy it was started at, and raising the agent's autonomy no longer changes a run that is already going. TES-773
