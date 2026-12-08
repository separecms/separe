# Changelog: Color palette

All notable changes to the `color-palette` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

Until plugins got their own versions, changes shipped with Separe releases without a version bump of the plugin. The entries below summarise that history and name the Separe release of each change.

## [Unreleased]

## [1.4.0] - 2026-11-17

### Added
- **The settings explain themselves**, with a new guide in Help.

### Changed
- **License.** The plugin has its own MIT `LICENSE` file. It stays MIT while the Separe server moves to the AGPL, so you can copy it to start your own plugin ([License](../../docs/getting-started/license.md)).
- Plain labels: **Swatches** (each with a name and a colour) and **Allow other colours**.

### Fixed
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).

## [1.3.0] - 2026-11-17

### Added
- **Preview page** (Settings › Plugin settings › Color palette › Preview): the palette editors see, with the contrast of text on each swatch.

### Changed
- **Settings screens.** The default palette in Admin › Plugin settings › Color palette, and a project's palette under Settings › Plugin settings › Color palette, instead of the plugin's detail page.

## [1.2.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [1.1.0] - 2026-11-15

### Added
- A `manifest.json` with the plugin's listing data and its version (the one version source), and a `CHANGELOG.md`. Admin › Plugins shows the version, the changelog and the manifest's details.

## [1.0.0] - 2026-11-06

### Added
- Initial release, an example plugin (Separe 0.2.0): a swatch picker for `color` fields and the `color-palette.inPalette` validator.
- Its own icon (Separe 0.31.0).
