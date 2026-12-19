# Changelog: Automation steps (example)

All notable changes to the `automation-step-example` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

Until plugins got their own versions, changes shipped with Separe releases without a version bump of the plugin. The entries below summarise that history and name the Separe release of each change.

## [Unreleased]

### Changed
- **Forms in words.** Both steps describe their fields for the Studio's step dialog (labels, a text area for the message, the slug length and the sender name under *More options*) and have a one-line `summary` for the step palette; their results read *Slug*, *Posted* and *HTTP status* on a run's page.

## [1.3.0] - 2026-11-17

### Added
- **The settings explain themselves**, with a new guide in Help for developers.

### Changed
- **License.** The plugin has its own MIT `LICENSE` file. It stays MIT while the Separe server moves to the AGPL, so you can copy it to start your own plugin ([License](../../docs/getting-started/license.md)).
- Plain labels and units: **Longest slug** (characters, 1 to 200) and **Sender name in chat**.

### Fixed
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).

## [1.2.0] - 2026-11-17

### Changed
- **Settings screens.** The steps' defaults in Admin › Plugin settings and each project's Settings › Plugin settings, instead of the plugin's detail page.

## [1.1.0] - 2026-11-15

### Added
- A `manifest.json` with the plugin's listing data and its version (the one version source), and a `CHANGELOG.md`. Admin › Plugins shows the version, the changelog and the manifest's details.

## [1.0.0] - 2026-11-08

### Added
- Initial release, an example plugin (Separe 0.10.0): the automation steps **Slugify text** and **Post to a chat webhook**.
- Its own icon (Separe 0.31.0).
