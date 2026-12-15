Summary:
- Notification channels and rules travel in the project settings file (secrets only as `env:` references); SMS channels can send short links; organization and server rules pick projects by name.

### Added
- **Settings file.** The `notifications` section holds the project's channels and rules, matched by name (a rule names its channels by name). A channel's secret is in the file only as an environment reference, which an instance admin sets; anything else is `secret_in_file` (TES-847).
- **Environment references for channel secrets.** A channel's `url`, `authToken`, `apiSecret` or `token` may be `env:NAME` (instance admins only, `403 env_reference_forbidden` otherwise); the channel stores the reference, not the value.
- **SMS short links.** An SMS channel's **Short links** (`shortLinks`, on for a new channel in the Studio) sends `<server>/n/<code>` in place of the Studio link. `GET /n/:code` redirects to the delivery's Studio page while the delivery is kept (30 days), then answers `404 short_link_not_found`.
- **Project picker.** A rule of an organization or the server picks its projects by name; `GET …/notification-rules/actions` lists them (`projects`).
- **Demo.** The rule *Published posts to the team* is on, with a sent delivery in the log (to the sample email address, which never leaves the server), and a second rule, *Night digest (sample)*, is off with quiet hours.

### Changed
- **The Notifications page** has the header of the other settings pages: the other levels' rules in its description, and the open tab's **New rule** or **New channel** at the top right.

### Security
- An organization's notification rule may name only the organization's own projects (`422 invalid_notification_rule` with `details.unknown`).
