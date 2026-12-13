Summary:
- The assistant reads PDFs with every model (as their text where the model does not read PDF files), retitles a conversation after its third turn, and answers your own agent over MCP with `ask_assistant`.
- AI assist in the editor shows suggestions with the assistant's field diff and applies only the fields you tick.

### Added

- `ask_assistant` (MCP, toolset `ai`): one assistant turn as yourself from a personal agent token or an OAuth connection, answered as one JSON object (answer, citations, proposals, calls waiting for your click, title, usage, error). It takes a run as context (`run`) and media asset ids as attachments, with the upload's checks; private files are never sent. Project tokens and agents' own credentials get `403 forbidden`. TES-815
- `POST /p/:pid/v1/ai/assistant/:dataset?format=json`: the same turn as one JSON answer; the body takes `assets` (media asset ids) next to `attachments`. TES-815
- A conversation gets a better title after its third turn: one short model call on the AI budget (AI log purpose `title`), once, never after the person renamed it. The turn's stream has a `title` event. TES-815
- PDFs reach a model that does not read PDF files as their text (at most 100,000 characters, kept in the conversation); the chip says "as text". A PDF without readable text is refused at upload with `422 llm_pdf_unavailable`. The assistant's status has `attachments.pdfAs` (`file` or `text`). TES-815
- AI suggestions apply in part: `POST /p/:pid/v1/agent/action/:dataset { apply, paths }` writes only those fields of a suggestion for one existing document and answers `appliedPaths`. TES-815

### Changed

- The editor's AI assist dialog shows each changed field with the shared field diff (removed and added words, as in the assistant's proposals). On a suggestion for several fields of one document, untick the fields you do not want; **Accept** writes the ticked ones. TES-815
- The assistant's PDF capability comes from one place: Anthropic, OpenAI and OpenRouter models read the file itself, unless **Accepts images** is off for the model; every other model gets the text. TES-815
- Assistant turns asked over MCP are runs with trigger `mcp`. TES-815
