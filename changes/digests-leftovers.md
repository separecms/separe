Module: digests
Summary:
- Organization and server digests can open with an AI summary and go to notification channels, as project digests do. Their summary uses the server's models, with no budget.
- The digest editor's next runs show in the zone each run goes out in, for example *Mon 21 Dec, 08:00 Europe/Bratislava*.
- The settings file carries the **Digest summaries** agent (`ai.agents.digest`) while the digests module is on.

### Added
- **AI summary for organization and server digests.** `aiSummary: { enabled: true }` now works at every level. Organizations and the server have no AI budget or agents of their own, so an organization or server digest's summary uses the server's models (Server admin › AI), as the assistant outside projects does. It needs the AI module on at that level, and nothing counts against a project's budget. Each call is in the AI log as feature `digest`, without a project, and an organization digest's calls also name the organization. `GET …/digest-sources` answers `aiSummary` at every level.
- **Channels for organization and server digests.** `targets` takes the place's own notification channels: the organization's or the server's. Chat spaces are still for project digests only (`400` elsewhere). An organization digest's channels get the audience role's copy in each project's public datasets, without private types and without administrator sections such as **Usage**. A server digest has no audience role (`audienceRole: null`), and its channels get an instance admin's copy. `GET …/digest-sources` answers `targets` at every level. Changing the targets of an organization or server digest is Studio only (`403 studio_only`), as it is for a project digest.
- **`upcoming`** in the answer of `POST`/`PATCH …/digests`, dry run included: the next three runs as `{ at, timeZone, local, recipients, channels }`.
- **`ai.agents.digest` in the settings file** while the digests module is on in the project. A push that changes it needs the module on in the target project.

### Changed
- **Next runs in the digest editor** show each run on the clock of the zone it goes out in, with the zone named. When recipients are in several zones, each run also says how many people get theirs then. Hovering a run shows it in your own time.
- **The digest editor** shows **Channels** and **Open with an AI summary** for organization and server digests too, with texts that say whose channels and models are used.

### Fixed
- **No second email for a digest's own time zone.** With recipient zones on, a run at the digest's own zone happened even when every recipient followed a zone of their own and the digest had no channels. Nobody was due at that run, so it mailed everyone again, with the time since their own copy. The digest's own zone now has a run only when someone or a channel follows it.
