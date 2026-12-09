## Public beta

Summary:
- Added: **Public beta.** Separe is public: the source on GitHub, the packages `separe`, `@separecms/server` and `create-separe` on npm, and the docs at separe.dev.
- Changed: **Breaking changes are labelled.** From this release on, a change that needs something from you is listed under **Breaking** in the changelog, and its release page starts with **Upgrade notes**.
- Changed: **Update highlights name breaking changes first.** Server admin › Updates and `separe-server upgrade` list them before the security entries.

### Added
- **Public beta.** The source is public at `github.com/separecms/separe`, the packages `separe`, `@separecms/server` and `create-separe` are on npm, and the documentation is at `https://separe.dev/docs`. Start with `npm create separe@latest` or the [quick start](docs/getting-started/quick-start.md).

### Changed
- **Breaking changes are labelled.** A change that stops a working setup from working is listed under **Breaking** in `CHANGELOG.md`, and the release's detailed notes start with **Upgrade notes**: what to change and in which order ([Upgrading](docs/self-hosting/deployment.md#upgrading)). Such a change ships in a minor release, never in a patch. Nothing is deprecated before 1.0: the old behaviour goes away in the release that says so.
- **Update highlights name breaking changes first.** The update check, Server admin › Updates and `separe-server upgrade` show `Breaking: …` entries before the security entries.
- **The migrations are append-only for good.** The baseline of 0.140.0 is final; every later schema change is a new migration, and every release upgrades the database of the release before it.
