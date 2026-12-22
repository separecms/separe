## Translation review: accept and publish are two steps

Summary:
- Breaking: accepting a translation keeps it as a draft; publishing is its own confirmed step, for one or many translations ([upgrade notes](#upgrade-notes)).

### Upgrade notes
- **Scripts and integrations that published with `accept`:** send `"decision": "publish"` to `POST /v1/projects/<project>/translation/review`, or to the MCP tool `review_translation`. `accept` still answers `accepted`, but the document stays a draft.
- **Agent policies:** `review_translation` with `publish` counts in the group `content.publish`; `accept` counts in `content.write`.

### Added
- **Publish…** in **Translations › Review** and on a job's page (TES-936), for one translation or a selection. The dialog checks the drafts first and names the ones that cannot be published yet ([Review](../guides/localization.md#review)).
- **Publish N accepted…** on a job's page, for accepted translations that are still drafts. The job's items have `draft`.

### Changed
- **Accept** on a translation publishes nothing. People need `content:write` for it, tokens `content:publish`.

### Fixed
- **Approve** in the Inbox closes the translation's review too. Deciding one language of a document no longer closes the Inbox task of the other languages in the same draft.
