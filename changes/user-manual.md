Summary:
- Added: **A user manual for the people who work in the Studio.** 24 short pages, one task each, from signing in to releases, translations and notifications.
- Changed: Help shows the manual first, and **Help** in the account menu opens the page about the current screen.

### Added
- **[Using the Studio](docs/README.md#using-the-studio)**: step-by-step pages for editors, marketers, clients and project admins, in Help, in `/llms.txt` and for agents and the assistant (`search_docs`, `read_docs`). Each page links to its technical pages, and they link back.
- **`scripts/check-docs-manual.mjs`**, part of the docs links gate: the shape of the manual's pages, their words and role names, and the links in both directions.

### Changed
- **Help has two parts**, Using the Studio and Developers and self-hosting, in the contents and on the Help home.
- **Help in the account menu** opens the page about the current screen: a post, its history or comments, a list, the media library, a file, the calendar, members, approvals and notifications. It opened the Help home on every screen.
- **Approval rules** in Settings › Members › Approvals show their name as the heading, with the id next to it.
- **A disabled Publish button** says in plain words that the role cannot publish and whom to ask.

### Fixed
- **Hotspot & crop** no longer darkens the whole window when an image has a focal point; the shade stays on the image.
- The message after publishing a release with one document reads "1 document is live".
- **⌘K** lists an action that matches what you typed above "Ask Assistant", so Enter runs it.
