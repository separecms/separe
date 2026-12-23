Summary:
- **A second website** starts from Settings › Websites: names, what changes, and your existing documents stay on the first one
- **Connect a website** asks whether an address is your website's new one or another website

### Added
- **Add website** asks for the names and addresses, shows what changes from a dry run, and gives the existing documents to the first website, or per type to the new one or both. Nothing is saved before the last step, and the first website shows every document the whole time.
- **`assign` on `PUT /v1/projects/:pid/sites`** (MCP `update_settings`, section `sites`) does the same for scripts and agents. The answer has `unassigned`, `assigned` and `elsewhere`. When it stops halfway the sites stay as they were, and the same request continues.
- **Documents on no website** show on Settings › Websites with **Choose their websites**.
- **Schema builder:** the switch **Each document chooses its websites** (`siteScoped`).

### Changed
- **Connect a website** at another address asks **Replace your website's address** or **Add another website**. A replaced address keeps the path of the preview URL. An address works without `https://`.
- A settings file push warns when documents are on none of its sites.

### Fixed
- URLs and automatic redirects of a project's one website stay when the project gets its first sites.
- A restored revision or a release version from before the sites keeps the document's sites.
