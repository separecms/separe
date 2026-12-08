# Changelog: Blocks kit

All notable changes to the `blocks-kit` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

## [Unreleased]

## [1.0.0] - 2026-11-22

### Added
- **Call to action** (`kitCallToAction`), a block for rich text and a section for page builders: a heading, a text, a button and a tone. Its preview in the editor looks like the result, and it has an entry under Insert.
- **Pricing table** (`kitPricingTable`), a page-builder section with plans, two layouts (`cards` and `compact`), picker thumbnails and two presets. Its section card shows the plans.
- **Website components** in `next.js`: `CallToAction`, `PricingTable` and `components`, for `blockComponents()` and `<Sections>` from `separe/react`, with a starting stylesheet (`styles.css`).
- **An agent skill**, `blocks-kit`: how to add the types to a field and write them with valid data.
