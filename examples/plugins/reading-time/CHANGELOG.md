# Changelog: Reading time

All notable changes to the `reading-time` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

## [Unreleased]

## [1.3.0] - 2026-11-17

### Added
- **The settings explain themselves**, with a new guide in Help. The reading speed has a slider in words per minute and the recommended values.

### Changed
- **License.** The plugin is now under the GNU AGPL v3 (`AGPL-3.0-only`), like the Separe server. It was MIT. Nothing changes in how it works ([License](../../docs/getting-started/license.md)).

### Fixed
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).

## [1.2.0] - 2026-11-17

### Changed
- **Settings screens.** Defaults for every project in Admin › Plugin settings › Reading time, and each project's own reading speed and counted fields under Settings › Plugin settings › Reading time › Counting, instead of the plugin's detail page.

## [1.1.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [1.0.0] - 2026-11-15

### Added
- Initial release: word count and reading time per document. A badge after the document title ("4 min read · 820 words"), the `reading-time.length` validator (minimum and maximum words, per language), a `readingMinutes` field filled on save for GROQ, the route `GET /plugins/reading-time/:pid/documents/:id`, the MCP tool `reading_time_count` and a skill. Settings: words per minute and the fields to count. The plugin guide walks through it.
