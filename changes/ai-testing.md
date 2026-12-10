Summary:
- Evals test the assistant too, with new checks for proposals, calls that wait for a person and citations.
- The assistant offers a Run card only for calls the person may make, and a waiting dry run says so on its card.

### Added

- **Evals of the assistant:** eval cases for the built-in assistant (`agent: "assistant"`), on the Agents tab of Settings › AI. A case is a message, optionally with `input.documentId`; it runs as a turn of the person who starts the eval run, and its proposals, held calls and conversation are discarded afterwards. A token gets the case error `ai_eval_needs_person`.
- **Eval checks:** `proposed { min? }` (the work proposed changes), `held { tool? }` (a call waited for a person; such a case passes instead of counting as held) and `cited { id? | min? }` (the answer cites a document). Every result keeps the start of the answer.
- **AI scenario suite (contributors):** `node scripts/ai-scenarios.mjs` runs realistic tasks against real models on a throwaway server: the assistant, custom agents (HTTP and MCP), and automations with AI steps. It enforces a budget with the project's AI budget, checks that each answer's claims match what happened, and writes JSON and Markdown reports per run and per model outside the repository. A paid run needs `--real` and an explicit `--budget`, and is refused inside tests and the gates; `--mock` runs it against a scripted model at no cost. Every question to the assistant is also checked for a brief answer (TES-776), and three scenarios ask "What is on this screen?" with a Studio location. See CONTRIBUTING § AI scenarios with real models, with a hands-on test protocol for the AI screens.

### Fixed

- **Assistant:** a call the person cannot make gets no card. A contributor who asked to publish saw a Run card that Run then refused; the step now reads "Not run: needs content:publish", and the assistant says what is missing.
- **Assistant:** a dry run that waits for your click (for example `delete_document` with `dryRun: true`) says **Dry run** on its card, and the model reads that the change itself needs another card. The card read only "Deletes data", and the person learned from the answer alone that Run would not delete.
- **Assistant:** a proposal card labels a nested field with the field titles down the path ("SEO › Meta description"), not the raw path segment.
- **MCP:** `edit_document` on a linked field of a translation (translation sync) returns a `note` that the source's value replaced the change. An agent that wrote alt text into German translations was told the edits succeeded while the values were dropped.
