Summary:
- Breaking: Comments, Discussions and Notes are one module, Workspace, with a switch for each. An upgrade keeps every switch: what was off stays off and what was on stays on.
- Settings › Feeds has three tabs: Website feeds, Custom feeds and Delivery. One guide covers them all, and every feed address stays the same.

Module: workspace, feeds

### Added

- **Workspace.** The module `workspace` holds the parts `workspace.comments`, `workspace.discussions` and `workspace.notes`. A part is on where its own switch and the module's are on, at the server, the organization and the project. Turning Workspace off keeps the switches of its parts ([Workspace](docs/guides/workspace.md)).
- **Modules & plugins** lists the parts under Workspace, says how many are on, and marks a part that is off with its module. Search and the status filter find parts too.
- `partOf` and `missing` in the module lists of the API and MCP, and `parts` in `docs/releases/modules.json`.

### Changed

- **Settings › Feeds** is split into tabs, each with its own address. The settings, routes and feeds are the same.
- **The feeds guide** includes custom feeds ([Feeds](docs/guides/feeds.md#custom-feeds)).
- A page of a part that is off says which switch to turn on.
- What comments, discussions and notes share (files, mentions, email limits, formatting) lives in `src/workspace/`.

### Upgrade notes

The migration runs at the first start. No comment, discussion or note is touched, and nothing starts or stops.

- **Each part** keeps the switch it had at the server, in each organization and in each project, under its new name.
- **Workspace** is on. It is off only where all three were off, and then its parts keep their switches too: turning Workspace on there starts nothing until you turn a part on.

Change these in scripts, settings files and agents:

- **Module names:** `comments`, `discussions` and `notes` are `workspace.comments`, `workspace.discussions` and `workspace.notes`. A switch write with an old name answers `400 not_a_module` with the new one. This holds for `PATCH …/modules`, `update_settings` and `separe-server instance on`.
- **Module lists** (`GET …/modules`, `get_project_context`, `ctx.project.modules` in a plugin) have the new names, and `module_disabled` names them in `details.module`.
- **Settings files** you keep in a repository: rename the three under `settings.modules`.
- **Snapshots and archives** made before the upgrade need no change: importing their settings gives each part the switch it had.
