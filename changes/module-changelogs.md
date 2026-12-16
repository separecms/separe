Summary:
- Added: **Module and plugin indexes.** Each release writes `docs/releases/modules.json` and `docs/releases/plugins.json`: every module and first-party plugin with its description, docs link and changelog, in the shape a website or a plugin registry reads ([Module and plugin indexes](docs/reference/module-and-plugin-indexes.md)).

### Added
- **Module and plugin indexes.** `docs/releases/modules.json` lists every module with its title, summary, description, what stops while it is off, category, requirements, default, docs page and changelog. `docs/releases/plugins.json` lists every plugin in `plugins/` with its catalog fields, icon, what it adds, guide and the released entries of its `CHANGELOG.md` ([Module and plugin indexes](docs/reference/module-and-plugin-indexes.md)).
- **Module changelogs.** A changelog fragment names the modules it is about with a `Module: <name>[, <name>]` line. The release adds its summary bullets to each module's changelog and stops on a name that is not a module ([CONTRIBUTING § Module tags](CONTRIBUTING.md#module-tags)).
- **`node scripts/modules-index.mjs --out <dir>`** writes both indexes for a checkout between releases.
