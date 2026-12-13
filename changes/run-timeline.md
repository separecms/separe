Summary:
- An AI run's page starts with a short report (what it changed, what waits for you, what failed) and shows its steps as one timeline: model calls with their cost, tool calls with what they worked on and what came back, held calls, and the runs it delegated to as a tree.
- An agent's page says in one line what it may do, and shows what it did: its runs of the last 7 days, the share that succeeded, their cost and its latest runs.
- The same timeline shows the AI runs of an automation run and the run under an assistant answer; agents read the report and the timeline with `list_ai_runs { id }`.

### Added

- **The report after a run**: computed from the run's records, no model call. One line ("Created 1 document · 1 proposal waits for review · 1 step failed") and three parts: the documents it changed and the proposals a person applied, the proposals and held calls that wait in Tasks and the delegated runs still working, and the failed steps and delegated runs (a click scrolls to the step). On the run page, in `GET …/ai/runs/:id` (`report`), in the runs list with `?report=1`, and over MCP (`list_ai_runs { id }`, `report: true`). TES-772
- **The run timeline** (`RunTimeline`): the steps of a run in order, each with its time from the start of the run, its duration and, for a model call, its cost and tokens from the AI log. Tool calls show the document they read or the words they searched and a one-line result (*3 documents*, *Created drafts.ab12*); reads and changes have their own icons, and three or more reads in a row fold into one line. A delegated run sits under the step that started it and opens to its own steps. The foot sums up the run and its tree. TES-772
- **What an agent did**: on an agent's page, its runs of the last 7 days, the share that succeeded, the failed or cancelled ones and their cost, and its latest five runs with their report line. `GET …/ai/agents/:id` returns it as `activity` (also `list_ai_agents { agent }`). Project admins see every run of the agent, other people their own. TES-772
- **Titles in the report**: Changed and Waits for you name documents by their titles as the viewer may read them (`title` on each item of `report.changed.items` and on a proposal in `report.waiting.items`); the id stays in the tooltip. TES-772
- **The step limit in the report**: a run whose `maxSteps` rounds ran out before it finished has a *Stopped at the step limit* note in its timeline and says so in its report line; with nothing changed and nothing waiting, its outcome is `failed`. TES-772
- **May do**: the agent page's status strip starts with one plain line of its role, autonomy and budget. TES-772
- **Automation runs**: an automation run's page lists the AI runs of its `ai.agent` steps with their report line and timeline. TES-772

### Changed

- **Run page**: the report replaces the separate waiting notices; while the run works it shows how long it has worked, what it cost so far, and its controls in one place (**Open Tasks**, **Open its run**, **Cancel run**). The delegated runs moved from their own card into the timeline; **Whole tree** sits in the timeline's header. TES-772
- **Run steps** in `GET …/ai/runs/:id` and the run events: each step has `summary`, `target`, `read` and `childRunId`; a model call also `costUsd` and `tokens`. A plain tool result's one-line summary now says what came back (*2 items*, *post p1*) instead of *Result*. TES-772
- **The assistant's run line**: opening it shows the run as the same timeline (compact). TES-772
