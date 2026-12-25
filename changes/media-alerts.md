Summary:
- Fixed: **Analytics alerts are sent once** when several servers share the analytics database, also when one stops in the middle of sending.
- Changed: **The selection bar of the media library fits one row.** Less used actions are in its **⋯** menu.
- Fixed: The file picker of a link and of a database cover says that files without a lock are public when the document or type is private.

### Changed
- **Selection bar of the media library.** **Tags**, **Move to…**, **Share** and **Delete** are buttons. **Make private**, **Make public**, **Credits…**, **Fill metadata with AI…**, plugin actions, **Download** and **Export…** are in the **⋯** menu ([Browse the library](docs/guides/images-and-media/library.md)).
- **Plugin media actions** with `placement: 'selection'` are items of that menu ([Studio plugin API](docs/reference/plugin-api/studio.md#media-library-and-document-points)).

### Fixed
- **Analytics alerts with several servers.** A server claims a fired or resolved alert in the database before it sends it. One that stopped before sending is replaced after 5 minutes ([Rules](docs/self-hosting/analytics.md#rules)).
- **Link fields and database covers.** In a private document or for a private type, the picker says that files without a lock are public, and **Upload new** stores a private file.
- **Analytics › Alerts:** the column **Notified** of the history says how many emails and webhooks went out, how many emails failed, or that the cooldown held the alert back.
