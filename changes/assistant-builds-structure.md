Summary:
- Added: **The assistant builds the content model.** Ask for a taxonomy with its terms, a new type or several at once, and it makes them in one change, goes on with the task and reports what it did.
- Added: **Ask or Do it.** A switch in the chat lets the assistant make safe changes without a click. It still asks before it deletes, publishes or touches stored content.
- Added: **Undo a schema change** from its card in the chat, with what would be lost.

### Added
- **Taxonomies, singletons, page trees and Notion-style pages** in `propose_schema_change`: `add_taxonomy` with first `terms`, and kinds for `add_type`. New types may point at each other in any order, and all is saved as one schema version ([Schema changes](docs/guides/ai-assistant.md#schema-changes)).
- **Ask or Do it** per conversation: `mode` in a turn and in `PATCH …/ai/assistant/conversations/:id`, and `canDoIt` in the status. Only a person signed in to the Studio can turn it on (`403 assistant_mode_person_only`); approval rules win, and text from outside ends it ([Ask or Do it](docs/guides/ai-assistant.md#ask-or-do-it)).
- **Undo**: `POST …/ai/assistant/:dataset/proposals/:id/undo` with `409 schema_undo_loses_content` and `409 schema_undo_refused` ([Undo](docs/guides/ai-assistant.md#undo)).
- **Activity**: `ai.proposal_undone` and `ai.assistant_mode_changed`.
- **Demo**: a conversation in Shop content in which the assistant made a taxonomy.

### Changed
- **The card of a schema change** starts with what it does in plain words, including what happens to stored content.
- **After Apply** on a schema change the assistant goes on by itself, as after **Run** (`continueAfter` takes the proposal id).
- **The content model of the demo project Shop content** is edited in the Studio.

### Fixed
- **A schema change of a type with the article editor** no longer lists a change of the editor layout when only a field was added.
- **The chat keeps the latest answer in view** when a card grows while it streams.
- **A taxonomy field** with a plural title reads "Select topics…", not "topicss".
