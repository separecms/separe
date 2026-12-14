Summary:
- The demo's AI area has two weeks of history: AI calls, runs of the Researcher (now on) and an assistant conversation, written by the seed without a model call (TES-828).
- In the demo, the handbook's "Task" type is now "Backlog item" and the notebook "Personal" is "Scratchpad", so neither is mistaken for Tasks or the Personal filter.

### Changed

- **The demo's AI history** (TES-828). The seed writes made-up AI calls, runs and a conversation through the AI log, the run store and the conversation store. No model is called; costs use plausible prices, and times are relative to when the demo was created.
  - **Settings › AI › Usage** and **Calls**: AI actions (alt text, SEO fields, generated text, a summary, a release summary) and a translation by the team over the last two weeks. Also a call that failed with a provider error, and a translation refused because the Translator role may not use AI.
  - **Runs**: the recipe agent *Researcher* is on (a viewer: it reads and reports, and changes nothing). It has four runs with timelines and reports, one of which failed when the provider timed out.
  - **Conversations**: the demo admin's assistant conversation *How long can an SEO description be?*. Two turns, with the handbook page it cites and the posts it found.
- **Demo names** (TES-828):
  - The handbook's private type `task` ("Task", **Content › Handbook tasks**) is now `backlogItem` ("Backlog item", **Content › Handbook backlog**). Its relation, rollups and views follow: **Backlog**, **Open items**, **Next item due**, and the views *Board* and *All items* (`backlog-board`, `backlog-all`). The Next.js example's schema, structure and generated types follow.
  - The notebook *Personal* is now *Scratchpad*. *Personal* stays the name of the visibility and of the Notes filter.
- **What the demo shows** describes the roles of Notes and the editorial handbook. The handbook is the team's reviewed reference and the assistant's knowledge source. Notes are personal or shared working notes, outside the content model.

### Fixed

- The AI scenario suite (`scripts/ai-scenarios.mjs`) counts and caps only its own spend, not the demo's seeded AI history.
