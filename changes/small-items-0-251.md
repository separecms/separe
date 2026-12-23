## A second demo run, a parent page for copied notes

Summary:
- Changed: `separe demo` on a server that has the demo **keeps its projects** and adds only the missing ones.
- Added: **Copy to a page** lets you pick the parent page.
- Changed: `/llms-full.txt` links to the lists of error codes instead of quoting them.

### Added
- **Copy to a page: the parent page.** In a page tree, pick the page the copy goes under, with the same picker as **Move to…** ([Copy a note to a page](docs/guides/workspace.md#copy-a-note-to-a-page)).

### Changed
- **`separe demo` again** keeps the demo projects that are there, as they are, and creates the missing ones. It says what it kept and how to start over. A project of yours with the name of a demo project is left alone ([Reset the demo](docs/getting-started/demo.md#reset-the-demo)).
- **`separe demo --json`** has `kept`, the demo projects that were there. `tokens` is `null` when the Demo site was one of them ([demo](docs/reference/cli/server.md#demo-json)).
- **`/llms-full.txt`** lists the pages of error codes as links; the overview that says which page has a code stays in the file ([Meta and MCP](docs/reference/http-api/meta-and-mcp.md)).

### Fixed
- **The sidebar** marks one tool as open: More is not highlighted next to an open pinned tool.
- **The Next.js example** installs with `npm ci`: its lockfile had a client older than the example needs.
