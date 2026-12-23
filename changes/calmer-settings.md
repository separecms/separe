## Calmer project settings

Summary:
- Added: **The project's time zone** is a select in Settings › General. The calendar, reminders, digests and formulas follow it.
- Changed: **Settings show the choices first.** Media and analytics keep their switches in view and fold the numbers under Advanced; embeds and maps have their own tab.
- Fixed: Saving General, Media, analytics or backup settings stores only what you changed, not the defaults of the whole page.

### Added
- **Time zone** in Settings › General (`settings.timeZone`), UTC until you pick one ([Settings](docs/guides/studio/settings.md)).
- **Social embeds** in Server admin › Site address: the Meta app token for every project without its own. It was on each project's Media page ([Social embeds](docs/guides/social-embeds.md#instagram-and-facebook-the-meta-app-token)).

### Changed
- **Settings › Media** has two tabs, **Media** and **Embeds and maps**. Sizes, qualities, cropped shapes, limits and inline PDFs are under **Advanced**, and the presets-only rule folds under the image presets. A value that is not the default opens its section ([Media settings](docs/guides/images-and-media.md#media-settings)).
- **Extra attribution** of the map shows with a custom style, or while a text is stored ([Maps](docs/guides/maps.md#change-the-map-style)).
- **Public API description** in Settings › API › Connections is the new place and name of "Expose schema publicly" (`settings.exposeSchema`). It saves at once.
- **Analytics › Settings** folds sampling, the slow query threshold and the two request log switches under **Advanced** ([Analytics](docs/self-hosting/analytics.md#settings)).
- **Set over the API only:** the HTTP caching times (`settings.cache`), backup compression (`compression`, `projectCompression`) and the grouping of autosaves (`settings.history.groupWindowMinutes`). Stored values stay in force, and the Studio shows one that is not the default.
- **Being a probe for other servers** is turned on over the API. Server admin › Site address shows it with **Turn off** while it is on ([Site address](docs/self-hosting/site-address.md#be-a-probe-for-other-servers)).

### Removed
- The two rows of Settings › General that only linked to Media and Data retention.

### Fixed
- A save in Settings › General, Settings › Media, Analytics › Settings or Backups › Settings sends only the changed values. It no longer writes the page's defaults into the project or the server.
