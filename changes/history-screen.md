Summary:
- Changed: **The document History shows what each edit changed.** The timeline lists the revisions by day with the time, who made them and the changed fields; a revision opens against the version before it, or against the current one.
- Changed: **Nested fields read as text, not JSON.** History, the review inbox and AI proposals show only the parts of an object or a list that changed, with their field names.

### Added
- **What this changed** and **Against current** on a revision, in the address as `?against=current` ([What a revision changed](docs/guides/studio/editor.md#what-a-revision-changed)).
- **`GET …/data/history/:dataset/documents/:id/changes?pairs=<from>~<to>`**: the names of the fields that changed between pairs of revisions, without values. A private field the caller may not read is not named.
- **`previous`** on every history row, over HTTP and in the MCP tool `get_history`: the revision before it.
- **Keyboard in the timeline**: the arrow keys, Home and End move through the revisions.

### Changed
- **The header of a revision** shows what happened and when, who did it (once), and through which client, for whom and how many edits as labelled facts. **Restore this version** is the one main action.
- **Restore dialogs** name the fields that change and say that nothing is published.
- **History opens on the newest revision** instead of an empty pane, and lists up to 200 revisions.

### Fixed
- **References in a change** show the titles of their documents in History, the review inbox and AI proposals, also inside a list such as a byline. A document you may not read, or that is gone, shows its id.
- **Long names** of people and tokens no longer run over the edge of the timeline: they end in an ellipsis and show in full on hover and focus.
- **A field with the same content in another key order** is not a difference.
