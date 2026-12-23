Summary:
- Fixed: edits of several people or tokens in the same millisecond all stay in a document's history, in the right order.

### Fixed
- **Document history.** When different people or tokens changed one document in the same millisecond, an edit could be merged into the wrong revision, and steps of the history were lost. Each step stays now, newest first.
