Summary:
- Releases show at a glance what goes live when: open releases by what needs attention and by date, and a release with its time, contents and check in one row above its documents.

### Added
- **HTTP API:** `GET /releases/:dataset?overview=true` adds what each release contains and whether it would publish. A release has `people`, `revertOf` and `revertedBy`, and a version has `base`, what its diff compares with.
- **Demo:** a published release.

### Changed
- **Releases:** open releases are in groups (Needs attention, Scheduled, Planned, No date yet), published ones by month, each with its date, documents and check.
- **A release:** its documents are a list next to the changes of the chosen one, and its address keeps the choice. A new document shows its content instead of a list of additions. **Share** is a button at the top.

### Fixed
- A published release said that its documents had no changes, and called every document changed. It compares with what was live before it, and names the documents it published for the first time as new.
- A document without a title left a gap in the list of a release's documents.
