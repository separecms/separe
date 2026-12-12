Summary:
- Assistant: answers questions from the knowledge base and the Separe docs with linked sources, and says so when no source answers.
- Assistant: one chip per part of the context (the document, the selection, the screen), each removable; proposals show the words that changed and apply only the fields you keep.
- Assistant: a failed answer says what to do next (Send again, the settings that fix it); your own agent lists, reads, renames and deletes your conversations over MCP.

### Added

- **Questions and answers.** The assistant's `search_knowledge` also searches the Separe docs of this server version (up to 3 sections) and cites them: a docs source opens in **Help**, in a project too. With no match it returns `found: false` and a note, and the assistant says what it did not find and where it looked. `search_knowledge` takes `docs: false` to leave the docs out.
- MCP `search_documents { knowledge: true, docs: true }` adds the Separe docs sections (`docs: [{ path, title, heading, anchor, snippet, uri }]`), `found`, and a `note` when nothing matched. `docs` without `knowledge: true` is `400 bad_request`.
- **Your conversations over MCP.** A person's own connection (a personal agent token or an OAuth connection) lists and searches that person's conversations with `list_ai_runs { kind: "conversation", mine: true }` and reads one with `id` and `mine: true`. Rename and delete go through `call_api` to `PATCH` and `DELETE /p/:projectId/v1/ai/assistant/conversations/:id`, which take the person's own connection as the owner. A token without a person gets `403 forbidden`.
- **Apply some fields of a proposal.** A proposal of several fields has a checkbox per field; **Apply 1 of 2** writes only the ticked ones. `POST …/proposals/:id/apply` takes `paths` and answers `appliedPaths`; the activity names the `skipped` fields.
- The chat: **Stop** keeps what came so far, marked **Stopped**; **Latest** brings you back down when you scrolled up while it streams; a copy button under each answer; the model at the end of the run line.

### Changed

- **Context chips.** The single context chip is now one chip per part: the open document, the selected rows and the screen (with its dataset; the tooltip lists what it sends). Only what the chips show is sent: a removed document goes nowhere, not even in the route. The `location` of a turn takes each part as optional (at least one); without the screen the model reads "Screen: not shared".
- **Errors with a next step.** A failed answer is the Studio's error state: **Send again** for a model or network failure, **Test the models** or **Open AI settings** for a project admin, who to ask for everyone else. A failed run, an attachment that could not be uploaded and the server's check of a schema proposal show the Studio's failed-action style, with Details to copy.
- **One field diff.** Proposals in the chat and agent runs in Tasks show text changes as words removed and added in place (the word diff of a document's history), and other values before and after.
- The project assistant answers questions only from what its tools returned, links its sources (`doc:` and `docs:`), and says plainly when the sources do not say it.
- The chat's header keeps the assistant's name whole; **Project** or **Server**, the persona and the conversation's title sit under it. After the chat closes, the focus goes to the minimized button or **Ask**.
