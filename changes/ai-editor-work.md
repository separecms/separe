Summary:
- AI in the editor's daily work: save an assistant chat as an AI action, continue an agent or automation run in the chat, and write a release's summary with AI.
- Delegate documents to an agent from a list selection, a task or a failed schedule; a chip in the document header links to the active run.

### Added

- **Save as action:** the assistant's header drafts a saved AI action from the conversation (name, document type, the field or the whole document, prompt, icon). You review and edit it in the action editor, then create it; it shows in the ✨ menu and the ⌘K palette. A chat that read outside content says so above the prompt. Over HTTP `POST /v1/projects/:pid/ai/actions/draft`; MCP `draft_ai_action` (read-only, open-world).
- **Continue in chat:** on an agent run's page and an automation run's page, it opens the assistant on a new chat about the run, with a removable chip. The assistant reads the run with your access (its task, status, answer or error, steps, documents) as data. A tainted run, or an automation run an outside event started, marks the chat as one that read outside content. A turn's body takes `run: { kind, id }`.
- **Release summary:** a Summary section on a release's page. **Write summary** drafts what the release adds, changes and removes, with the notable field changes, from the versions you can read; versions you cannot read are counted and the text says so. Edit it and save it on the release. Over HTTP `POST /p/:pid/v1/releases/:dataset/:id/summary/draft`, stored with `sanity.action.release.edit` (`metadata.summary`); MCP `draft_release_summary`. The release has `summary` (migration 050).
- **Delegate to an agent…** on a list selection (the selection bar and ⌘K), on tasks about a document and on failed schedules: pick the agent, write the instruction, and the run gets the documents. `start_ai_run` and `POST …/ai/runs` take `documents` (at most 50, each one you can read); the run's task names them with titles read with the agent's own access. Runs store their documents (migration 051).
- **Run chip:** while an agent run handed a document is active, a chip in its header links to the run. `GET …/ai/runs?document=&active=1` and `list_ai_runs { document, active }` find those runs.
- Demo: the *Winter edition* release has a summary.
- Error codes: `summary_too_long`, `document_not_found`, `too_many_documents`, `conversation_empty`, `invalid_run`.

### Changed

- The Run dialog of an agent takes the documents it hands over and, from a selection or a task, an agent picker.
- Delegate to an agent from the palette on an open document hands the document to the run.
