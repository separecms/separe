Summary:
- The assistant knows which screen you are on: every message carries the screen, its filters and selection, and the open document; the transcript shows where each question was asked.
- The assistant answers short and matter-of-fact by default: the answer first, no preamble or emoji, longer only when you ask.

### Added

- **Assistant: where you are (TES-776).** The Studio sends a `location` with every message: the route, the screen (an id and a label such as "Trash" or "Content › Posts"), its parameters (the dataset, the type, a list's filters, search and sort) and the selected rows (up to 50 ids and the count). Every screen gets one from its route; the main screens (content lists, the editor, Media, Trash, Releases, Discussions, Submissions, Schema, Query) add what the route does not hold through one hook, `useAssistantLocation`.
- The location goes into the context block of the newest message as data, never into the system prompt, so the cached prompt stays the same on every screen. It says that it replaces any earlier location, and "No document is open." when no document came with it.
- The context chip shows the document, or the screen ("Trash · production", "3 selected"). Its × sends the message without either.
- The location is stored with the person's message (migration `046_ai_message_location.sql`): the transcript in Settings › AI › Activity and Server admin › AI › Activity shows "Asked on …" under each question, the `ai.assistant_message` activity event has `details.location`, and the account's AI data export has it.
- `POST /p/:pid/v1/ai/assistant/:dataset` takes `location` for any client; a wrong shape, an unknown key or a value over its cap is `400 invalid_location` with `details.field` and a hint. `POST /v1/projects/:pid/ai/prompt/preview` and the MCP tool `preview_ai_prompt` take it too.

### Changed

- **Assistant: short answers by default.** Separe's rules for the assistant ask it to lead with the answer in a few sentences or a short list, with no preamble, no repeating the question and no emoji; to go longer only when the person asks for detail or for a written piece; to name ids and technical names only when they help the next step; and to answer in the person's language.
