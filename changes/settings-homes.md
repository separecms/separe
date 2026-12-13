Summary:
- Breaking: **One IP policy.** The client details setting `ip` (truncated, hashed or the new "not kept") decides how the activity log, the analytics request log, sessions and token use keep addresses; the analytics `ip`, the instance activity `ip` and the `maxIp` logging limit are gone ([upgrade notes](#upgrade-notes)).
- Changed: **One home per setting.** A shorter Server admin menu, server setup and status on Health only, client details and ended preview links on Data retention, Client details and AI tabs in organization settings, and "Allowed to use the server's models" for a project's AI switch.
- Fixed: the magic link check no longer contradicts itself, session idle timeouts read in hours, Live traffic's duration fits, and paused backup schedules say Paused.

### Upgrade notes

- **IP addresses.** `PATCH …/analytics/settings` with `ip`, `PATCH /v1/instance/activity/settings` with `ip` and `PUT /v1/instance/logging` with `maxIp` now answer `400` (`invalid_analytics_settings`, `invalid_activity_settings`, `invalid_logging_limits`) with a hint to the client details routes. Stored values are ignored.
- What a log keeps now: the client details `ip` of its level (the project's, else the organization's, else the server's), truncated by default. A project that stored `hash` keeps truncated addresses until you choose **Hashed** in its client details; a project or server that stored `full` keeps truncated addresses (the full address is never kept).
- To choose hashed or not kept: turn the client details module on (Server admin › Modules & plugins, or `npx separe-server instance on client_details`), then set **IP address** in Client details, or `PATCH /v1/instance/client-details { "ip": "hashed" }` (MCP `update_settings`, section `clientDetails`). Switch its **Forms** and **Security** areas off if you want nothing else recorded.
- **Retention.** A project's client details days and its ended preview links' days change only on Data retention: `PATCH /v1/projects/:projectId/retention { "clientDetails": 30, "previewLinks": 14 }` (MCP section `retention`). Their own settings routes accept the value in effect and answer `400 bad_request` with that call for another one.
- **Dashboards.** The organization dashboard has no `server-setup` widget: read it on the instance dashboard (`get_dashboard { scope: "instance" }`).

### Added
- Data retention lists **Client details** (within the server's cap) and **Ended preview links**; Settings › Client details and Settings › Preview links show their days with a link there (TES-823).
- Organization settings › **Client details**, a section of its own while the module is on, instead of a part of Modules & plugins (TES-823).
- Organization settings › **AI** has tabs like Server admin › AI: Instructions, Personas and Agents. **Pause all agents** sits with the agents at every level: Server admin › AI › Agents (a new page), Organization settings › AI › Agents and a project's Settings › AI › Agents (TES-823).
- **Server needs attention (n)** on the organization home (one organization) and All organizations: the quick checks that warn or fail and the open steps of Getting started, linking to Server admin › Health (TES-823).
- Client details `ip: "none"` (**Not kept**).

### Changed
- **The activity and analytics settings** show *Follows Client details: <mode>* with a link, instead of their own IP choice; the activity limits no longer have an IP limit. `GET …/activity/settings` and `GET …/analytics/settings` return `ip: { mode, follows: "client_details" }` (TES-823).
- **Server admin › Health** holds the instance dashboard (Getting started with the server, backups, disk and storage, updates). The organization home and All organizations no longer show the server cards (TES-823).
- **The per-project AI switch** reads **Allowed to use the server's models** (Server admin › AI › Projects, a project's AI page and Settings › AI); the `ai_disabled` message, its hint and the MCP section `ai` say the same. The stored field stays `settings.ai.enabled` (TES-823).
- **Server admin menu** (TES-825): Database & storage (with Stored files), Live traffic with Traffic and Sign-ins tabs and one Live switch, Sign-in methods with Sessions, and Site address with Search engines and Address search. The old addresses open the new places.
- **One Transport card** for the server, an organization and a project's email: the transport in use, sender, test and connection check (TES-825).
- **Quieter screens** (TES-825): AI trace export is a summary with **Set up**/**Change** opening its form (no second Save); Backups combines its warnings into one; Database maintenance says in a few words what each action locks; the setup wizard folds the proxy options under **Behind a proxy?**; Server admin pages no longer show a badge that links to themselves.

### Fixed
- **Magic link check** on Sign-in methods: it passes only when the magic link is on and email can be sent, and says which is missing (TES-820).
- **Sessions idle timeout** is shown and set in minutes or hours (TES-820).
- **Live traffic**: the Duration column no longer overflows (TES-820).
- **Backups**: a schedule turned off is *Paused*, not struck through, and the doctor counts failures only for enabled schedules (`status: "paused"` in `GET /v1/instance/backups/overview`) (TES-820).
