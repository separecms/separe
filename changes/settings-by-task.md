Summary:
- Settings search finds what you came for: the words people use (2fa, sitemap, seo), single settings inside a page, and the settings of plugins. It opens the page at that setting, and continues in ⌘K when nothing fits.
- Settings › Members starts with the people; one line above them says whether two-factor is required and who sees the emails.
- Media: **Other files** is now **Attachments**: a tab that stays in place, says what it holds, and lists its files by where they came from.

### Added
- **Find a setting** finds settings inside pages, settings of the plugins that are on, and common synonyms. A match opens the page at the setting, unfolds **Advanced** when it is there, and marks it for a moment. The address (`/settings/media#m-alt`) can be shared.
  - Tools of the project, documents such as **Site settings** and pages of your account show with an arrow. For admins, a module or plugin that is off leads to its switch.
  - **Search all** hands the words over to `⌘K`. The palette and **Find a page** in Server admin use the same index and ranking.
  - Everyone finds only what they may open.
- `GET /v1/instance/plugin-settings` and `GET /v1/projects/:projectId/plugin-settings` name the settings of each page (`fields: [{ name, title }]`), without values.
- Settings › API › Connections and Settings › AI › Agents link to each other, and searching "agent" finds both.
- Settings › Websites links to the document with the website's own name, logo and SEO defaults.

### Changed
- **Settings › Members:** the members come first. **Member emails** is under the list, and the state of the two-factor policy shows above it with a link to its tab.
- **Media › Other files** is **Media › Attachments**. The pane on the left lists where the files came from (comments, discussions, forms, private documents, plugins) with their number, instead of the library's folders. A text above the list explains them. The address (`?files=other`), the API and the tools (`list_other_files`) keep their names.
- **Media › Attachments** has the list header of the library: search, **Filter** with a chip per filter, **Display**, and the selection's actions in its place. **Person** is **Filter › Files of a person**. Links with filters (`of.…`) work as before.
- The account menu says **Profile** and **Account**, as the pages do; "settings" are those of a project, an organization or the server.

### Fixed
- Settings › Members › Two-factor: the number of people without it opens the list of members filtered to them.
- Languages & URLs: the sections have their names for screen readers.
- `⌘K` and the searches do not match a plural inside another word ("cors" found "score").
