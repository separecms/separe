## The IP setting works with Client details off

Summary:
- **Choose how addresses are kept without the Client details module.** The IP address setting (truncated, hashed or not kept) is available and applied at the server, organization and project levels while the module is off. Nothing else about the client is recorded until you turn the module on.

### Changed
- **Client details settings while the module is off** (TES-838): Server admin › Client details, Organization settings › Client details and a project's Settings › Client details stay in the menu. They show only **IP address**, with a line and a link to turn the module on. `GET …/client-details` answers with `module: { enabled, source }`. `PATCH …/client-details` accepts `ip`, and another key answers `404 module_disabled` with `details.allowed: ["ip"]` and a hint to turn the module on. The MCP section `clientDetails` (`get_settings`, `update_settings`) works the same way at every scope ([Client details](docs/guides/client-details.md#the-ip-address)).
- **An organization's own activity entries** follow the organization's IP setting. They followed the server's (TES-838).
- **Hashed, described** (TES-838): the logs (activity, analytics request log, sessions) get a new hash each day; form submissions and token use keep the same hash within the project, so repeat senders stand out. The Studio says so under **Hashed**, and so do the guides and the MCP section's manual.

### Fixed
- **Server admin › Client details** no longer offers **Save** before anything changed while the server's IP mode is at its default (TES-838).
