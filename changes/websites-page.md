## Settings › Websites

Summary:
- Changed: **Settings › Websites is one calm page.** Each website is one line that opens to its fields, rare settings are under Advanced, and one button saves everything.
- Fixed: Clearing the preview URL in Settings › Websites no longer deletes the preview secret that the other websites use.

### Changed
- **Your websites** lists the websites of a project with several of them, closed to a name and an address. A project with one website sees only its preview settings and **Add website** ([Multisite](docs/guides/multisite.md)).
- **Draft preview** has a label for every field. **Other preview addresses** and **Shared preview URL** (for websites without their own) are under **Advanced** ([Visual editing](docs/guides/visual-editing.md#security)).

### Fixed
- Saving an empty preview URL keeps the preview secret. It goes only when a person empties its field.
- One line, not two, under the header of Settings › Websites and Settings › Preview links › Settings.
