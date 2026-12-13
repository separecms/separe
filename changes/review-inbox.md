Summary:
- Tasks › Needs you: one review inbox for AI work (proposals, held calls, requests, proposed instructions and memory), grouped by run, with a field diff for text, Portable Text, references and images, keyboard triage (`J` `K` `A` `R` `E`) and bulk decisions.
- Partial approve and edit before approve of an agent's proposal, and rejections with a reason the agent reads, offered as a proposed instruction; the same choices over HTTP and MCP (`decide_task` `fields`, `values`, `learn`).

### Added

- **Tasks › Needs you.** The review inbox replaces the **AI agents** tab (`?tab=agents` still opens it). It lists an agent's proposals (`ai_proposal`), a run's held calls (`ai_call`), MCP agents' requests (`tool_call`) and proposed instructions and preferences (`ai_instruction`, new kind, id `aiinstr:<id>`), grouped by the run they come from, with the agent, the run's task and a link to the run. Empty, loading and error states, search, Waiting and All ([Needs you](../docs/guides/ai-agents.md#needs-you)).
- **The field diff for references and images.** The shared field diff shows references as chips with the document's title and images as thumbnails, from the new `details.refs` of a proposal task (titles and URLs only for what the viewer may read). Text and Portable Text keep the word diff.
- **Partial approve.** Untick fields of a proposal to apply the others (`decide_task` and `POST …/tasks/decide` with `fields`). The decision keeps `appliedPaths` and `skippedPaths`.
- **Edit before approve.** **Edit** (or `E`) turns a proposal's text fields into text areas (`values` over the API). The agent's fields are written as an AI write a person approved; the edits are a second write as the person, so history and the AI stamp show who wrote what.
- **Reject with a reason the agent reads.** A proposal stores the reason (`details.decision.reason`, migration `054_review_decisions`), a held call's run gets it at once, and the run's API lists its proposals with their decisions. **Suggest this reason as an instruction** (`learn: true`) turns it into a proposed instruction *Avoid: …* for the agent, which an admin accepts in the same inbox.
- **Instructions and memory in Tasks.** Accept (with an edited title and text), or reject with a reason, a proposed instruction where the other AI work waits. Admins see project, dataset and agent proposals; a person sees their own preferences.
- **Keyboard triage.** `J` and `K` move, `A` approves, `R` rejects, `E` edits, `X` selects; the shortcut line above the list shows them, and the `?` sheet lists them.
- **MCP parity.** `list_tasks` lists the new kind with `refs`, `run` and `decision`; `decide_task` takes `fields`, `values` and `learn`, with the same permissions as the Studio: applying, approving and accepting need a person signed in (`403 human_required`, `ai_proposal_needs_person`).
- **Demo.** A finished run of the SEO reviewer left two proposals (an SEO title, description and excerpt; a title and a share image) in **Tasks › Needs you**, next to the proposed instruction *Headlines in sentence case*.

### Fixed

- A person's edit right after an approved AI write no longer merges into the AI's revision: the history keeps both, so the provenance of the AI write stays.
