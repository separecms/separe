Summary:
- The assistant chat shows each tool step as a compact card (reads grouped, input and output on a click), numbered citations, and questions suggested for the screen and your role.
- "Remember this?": the assistant offers to remember a preference, and you save it with a click, for you or (with the right role) for the project or the server; Undo and "Saved from a chat" included.
- Attach images, PDFs and text files to a message, and search your conversations.

### Added

- **Step cards** in the assistant chat and on the audit page of a conversation: one line per tool step with what it worked on, its status and its time; reads in a row fold into one line ("3 reads"); a click shows the input and output as formatted JSON (cut at 4,000 characters, secrets masked). The run and its cost are one muted line under the answer, with the model and tokens on hover. The `tool` event and the stored steps carry `target`, `read`, `ms`, `input` and `output`.
- **Suggested questions** in an empty chat, for the screen you are on and what you may do there (no edits for readers, no schema changes without `schema:write`, no server questions for non-admins). A persona's own starters win.
- **Search your conversations**: a search box in the conversation list (`/` or ⌘F focuses it) over the titles and messages of your own conversations in this scope. `GET …/ai/assistant/conversations?q=` searches messages too, and so does `list_ai_runs { kind: "conversation", q }`.
- **Remember this?** cards: the assistant's `propose_instruction` in the Studio only offers a card. The person saves it with a click: for themselves (everyone), for the project (project admins), as a suggestion for the project (members with `content:write`) or for the server (instance admins, outside projects). **Undo** on the card; **Saved from a chat on …** with a link to the chat in Account › AI and on the instruction screens. A **Remember** button under every answer starts one by hand. Routes `POST …/ai/assistant/:dataset/memory`, `…/memory/:id/undo` and `/v1/ai/assistant/memory[/:id/undo]`.
- **Numbered citations**: a number chip after each cited link and the same numbers in Sources. A citation opens its document (or, outside projects, the docs page in Help) and keeps the chat; on a phone the chat waits as its button.
- **Attachments**: images (when the model accepts images), PDFs (Anthropic, OpenAI, OpenRouter) and text files, by the paperclip, paste or drop. Each chip shows its size and token estimate. Routes `POST|GET|DELETE …/ai/assistant/:dataset/attachments[/:id]` and `/v1/ai/assistant/attachments[/:id]`, the turn's `attachments`, and the status's `attachments` and `memory` fields. Migration `049_assistant_attachments` (both engines).
- Error codes `ai_attachment_too_large`, `ai_attachment_type`, `ai_attachment_not_found`, `ai_attachment_sent`, `ai_attachment_limit`, `ai_memory_tainted`, `ai_memory_not_found`, `ai_memory_limit` and `llm_pdf_unavailable`.

### Changed

- The assistant's step list replaces the collapsed "Steps" line; the run's model calls open from the muted line under the answer.
- Deleting a conversation, a person's AI data and the AI log retention delete the conversation's attachments too.

### Security

- Nothing the model reads can save a memory: a card stores only on the person's click, the server checks the option against the person's role again, locked instructions stay locked, and agents, tokens and "see as" get `403 human_required`.
- A chat that read outside content (an attachment, a form submission, a web page) saves for the project or the server only as a suggestion for review (`403 ai_memory_tainted`); its cards warn.
- Attachments are checked from their bytes, private to the person who uploaded them in the scope they were uploaded in, served with `no-store` and `nosniff`, read by the model as data, and taint the run.
- A citation the reader can no longer open is `unavailable`, without its id or title, and the answer's own link to it loses its text.
