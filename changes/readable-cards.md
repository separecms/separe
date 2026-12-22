## Cards you can read

Module: ai, agents

Summary:
- Changed: a call an AI asks you to decide says in words what will happen, to which documents and with which values, everywhere it waits.
- Changed: Separe makes the dry run itself before it asks, and its result is on the card: you decide once.

### Added
- **One description of a held call** on the assistant's card, in All tasks, on the run's page, in Approvals and in chat channels: what will happen and what it means, documents by title, values under the titles of their fields. It says when something is shortened, not listed or unknown to the tool. **The whole call** opens the call as it was made ([What a card says](docs/guides/approvals.md#what-a-card-says)).
- **The check:** for a change to documents or document types, the assistant and agent runs show the result of the dry run on the card of the real call ([The check](docs/guides/approvals.md#the-check)).
- **`preview`** has `consequence`, `documents`, `check`, `notes` and `dryRun`. A run's `approvals` and the assistant's `call` events have a `preview` too ([its fields](docs/reference/http-api/automations-and-webhooks.md#the-description-of-a-held-call)).

### Changed
- **Dry runs of document and schema tools** run without a person in the assistant and in agent runs, also `delete_document`, `upsert_documents`, `run_bulk_action` and `restore_revision`, and also when the tool is on the agent's **Ask a person first** list.
- **Changed values** in proposals and drafts read as text, not JSON.
- **Task titles of held calls** say what the call would do (*Writer: Publish 1 post now*), and the task names its document and type. An approval rule limited to document types therefore covers held calls about one document of such a type.

### Fixed
- **The assistant's dry runs refuse a field the schema does not have**, as the call itself does. They answered that the change was fine.
