Summary:
- An assistant run's page and report say where a call waits for your click (**Approve in the chat**) instead of reporting nothing to do; steps name documents by title.
- Automations: **Insert a step here** places the new step under the step before it and moves the steps below down; **Test again** repeats the chosen real steps and AI.

### Fixed
- AI runs: an assistant turn whose tool call waits for approval reports it as waiting (outcome review, "1 call waits for approval"), with the item's `conversationId`; the run's own person gets **Approve in the chat**, which opens the conversation, and the Answer section of an assistant run points to the conversation instead of "No answer.".
- AI runs: the timeline and `GET /v1/projects/:pid/ai/runs/:id` show a step's target document by its title, with the id in a tooltip and in `targetId`.
- Automations: a step inserted on a line of a flow with saved positions lands right under the step before it, and the steps below move down by one row, instead of being placed wherever the canvas had room.
- Automations: **Test again** on a test run repeats its `perform` list and `ai`; the run records both (`Run.perform`, `Run.ai`).
- Plugins: the SEO insights pages show the days of the search data in the person's date format (the Studio's `shortDate`), not always "Dec 8".

### Changed
- Studio plugin API: `shortDate` joins `ago` and `fullDate` in `@separecms/studio`.
- `separe doctor --url` (and `separe doctor` in a website): the checks carry `area` like the server's own report, and both print through one routine.
- The type builder reads Required, the featured image and the corrections log by the server's own rules (a warning-level `required` no longer shows the Required chip).
- Tooling: `npm run build:admin` installs the Studio's dependencies only when `admin/package.json` or its lockfile changed, and never over a linked `admin/node_modules`; `scripts/gates.sh` writes its output to a log per checkout (`SEPARE_GATES_LOG` sets another path).
