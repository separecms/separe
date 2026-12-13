Summary:
- AI fills a media file's title and description: **Generate title and description** on an image's page (with ✨ next to both fields, and in **Fill missing metadata**), and the agent action `describeImage` over MCP and HTTP.
- Plugin side sections of a media file's page join its one **Save changes** (`setPending` on asset panels).

### Added

- **AI title and description for images.** The agent action `describeImage` (`{ assetId, paths?, locale?, instruction? }`) reads an image asset with the vision model, like `altText`, and returns a suggestion `{ assetId, title, description }`; it writes nothing. It runs through `run_agent_action` (MCP) and `POST /p/<project>/v1/agent/action/<dataset>`, needs `ai:use` and `content:write`, and answers `422 not_an_image` for other files. On a media file's page it is the core action **Generate title and description**: a ✨ next to **Title** and **Description**, part of **Fill missing metadata**, with the results in the shared review (a diff per field, Accept / Reject / Accept all) and written only by **Save changes**. PDFs, video, audio and SVGs do not show it. TES-837
- **Plugin API: side sections join the page's Save.** Asset panels with `placement: 'side'` receive `setPending(pending | null)` and `saving`: a section passes `{ save, reset }` while it has unsaved changes, and the page's **Save changes**, ⌘S, **Reset** and the unsaved-changes guard cover them. `save()` runs after the file's details are written; a rejection keeps the changes and names the section. Panels that save on their own keep working. TES-837

### Changed

- **A plugin's settings page edited in one of its tools** links there once: the card **Open Share images**, with the header showing only the plugin's other tools. TES-837
- **The side sections of a media file's details** stay mounted while folded (and in the quick look's other tabs), so unsaved changes in a plugin section survive folding it. TES-837
