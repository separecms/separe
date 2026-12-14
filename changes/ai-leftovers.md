Summary:
- **Update from template** takes the organization template's newer role, tools, ask-first list, budget and limits too, shows what changes first, and keeps what the project changed; the templates dialog edits every field.
- An agent that delegated work reaches works within the delegating agent's access, so a recipe's delegation no longer fails on an existing agent with a higher role.
- Your own assistant answers become eval cases of the assistant; instance admins read a person's AI preferences only with a reason, and the person sees every read.

### Added
- AI agents: `POST /v1/projects/:pid/ai/agents/:agent/update-from-template` with `dryRun: true` lists each change (`changes`: field, project value, template value, `take` or `keep` with the reason); `take: ["budget", …]` or `"all"` also takes fields the project changed. The Studio's **Update from template** opens that list before anything is applied, with a checkbox per kept field.
- Organization agent templates: the Studio dialog edits the role, autonomy, toolsets, allowed and denied tools, the ask-first list, the budget and the limits, as the API does.
- AI evals: `POST /v1/projects/:pid/ai/evals/cases/from-run` takes your own assistant turn (a case of the assistant with your message, the open document, the tools it called and `proposed` or `no_writes`); the run page of an assistant turn has **Turn into an eval case**, and the answer's **Details** link to the run.
- AI preferences: `GET /v1/instance/users/:id/ai/preferences?reason=` (MCP `read_user_ai_preferences`, Server admin › Users › the person › Security › **Read preferences…**): an instance admin reads a person's preferences with a reason, recorded as `user.ai_preferences_read`. The person sees each read (who, when, why) in Account › AI under **Read by an instance admin**, in `adminReads` of `GET /v1/auth/ai/instructions` and `list_my_ai_preferences`, and in the AI data export.
- Demo: an eval case of the built-in assistant (*Proposes a shorter SEO title and leaves publishing to you*).

### Changed
- AI agents: updating from a template takes every synced field the template changed (description, icon, role, tools, autonomy, ask-first list, budget, limits, instructions); a field the project changed since its copy or last update stays the project's unless `take` names it; locked instructions are always taken; name, slug, datasets, types, models and the on switch stay the project's. The response says what was taken and kept, and the activity entry names the template version.
- AI delegation: a delegated run works within the access of every agent above it (permissions, datasets, types), and `ai.run_delegated` records what was narrowed (`details.narrowed`). A role raised mid-run does not widen it.
- Organization agent templates: a `PUT` with some `limits` keeps the stored ones it does not name.
- The assistant offers the **Remember this?** card when you ask it to remember something, as well as for a lasting preference you state.

### Fixed
- AI recipes: installing a recipe over an existing agent with the recipe's slug and a higher role no longer leaves a delegation that fails with `ai_agent_exceeds_parent` (the code is gone; the delegated agent is capped instead).
