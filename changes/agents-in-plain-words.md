Module: agents

Summary:
- Added: **How much may it do alone?** An agent's page asks one question with three levels and lists what the agent can do, asks first and cannot do.
- Added: **Goal rules without GROQ.** A standing goal checks for an empty field, an old document or a short text, picked from your schema.
- Security: **Agents publish after reading your members' private content.** Sending data out still waits for a person, and text from outside holds both; the card names what was read.

### Added
- **What an agent does alone.** `abilities` on `GET /v1/projects/:pid/ai/agents/:id`, on creates, updates and dry runs, and in `list_ai_agents { agent }`, computed by the function that decides a run's calls ([How much may it do alone?](docs/guides/custom-agents.md#how-much-may-it-do-alone)).
- **Private types an agent cannot read** are listed on its form. The form and **Run** warn when the text names one ([Types it cannot read](docs/guides/custom-agents.md#types-it-cannot-read)).
- **Rules for standing goals**: `check.rules` and `check.match`, compiled to the check's `filter`. Goals with a GROQ filter stay as they are ([Rules](docs/guides/custom-agents.md#rules)).
- **Try a check before saving**: `POST /v1/projects/:pid/ai/agents/:id/goals/try`, and `check` on the MCP tool `check_ai_goal`.
- **`$daysAgo_<n>`** in a goal's GROQ filter: the time n days before the check.

### Changed
- **The levels are named Suggest changes, Write drafts and Publish too.** The values of `autonomy` stay `suggest`, `approve` and `auto`.
- **The agent form** shows About, Instructions and the level; the rest is under **Advanced**. After **Create agent** the page shows the new agent with **Run** in view.

### Fixed
- **Never allow** (`tools.deny`) with a policy group now holds for every tool that does the same, such as a publish through `run_document_actions`.
- A row of **Per action** no longer says "Ask a person first" and "It cannot do this" at once.
- A publish by an agent whose role may not publish is refused at once, not held for a person first.
- Deletes sent through `call_api` to the data routes wait for a person before the call, like the delete tools.
- Saving an agent in the Studio keeps `*` in the types it reads.

### Security
- **What a run read decides what waits.** After private content that members wrote in the Studio, sending data out and starting runs wait (`egress_after_internal`); publishing does not. After text from outside, publishing waits too (`egress_after_untrusted`). A document whose origin is not known counts as text from outside ([Untrusted content](docs/guides/custom-agents.md#untrusted-content)).
- **Drafts keep the mark.** `_ai.internal` marks what a run wrote after it read members' private content; a run that reads it still waits before sending data out ([The AI stamp](docs/guides/ai-disclosure.md#the-ai-stamp)).
- **The source is named** on the run page, the held call and the assistant's card (`taintSource`, `because`), with the title only for readers of that document.
