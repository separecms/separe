Summary:
- The Studio uses the width of the window on every tool page: a discussion, a release, an activity event, a deleted item, an email and a note open as wide as their lists, with the side column at the right edge.
- Forms keep a readable width from the same left edge, so a page's title no longer jumps sideways or sits in a centred column; Server admin's lists (Users, Organizations, Modules & plugins, Approvals) are wide too.
- Every page header has one way back: the breadcrumb, or on an item's page the link to its list, never both; Account has its breadcrumb.

### Changed
- **One width rule for the Studio.** Every page of a tool takes the full content width: its lists, boards, logs and dashboards, and the page of one of its items (a discussion, a release, an activity event, a deleted item, an email, a translation job, a dictionary key, a schema type, a note). An item's side column (a discussion's category and followers, a note's details) sits at the right edge. The posts of a discussion keep a comfortable line length inside the wide page.
- **Forms stay readable, from the same left edge.** Settings, Organization settings, Account and Server admin's pages of forms keep their readable width, but start where a wide page starts instead of in a centred column, so the title stays in place as you move between pages. Server admin's Users, Organizations, Modules & plugins and Approvals, and a user's page, are wide like its Activity and Health.
- **Tabs of a tool start at the tool's left edge.** An automation's Runs and Versions use the full width under its tabs and its Settings start under them; Translations › Settings starts under the tabs.
- **Plugin tool pages** (SEO, AI visibility, Share images, Search insights, Menus) use the same column as the built-in tools ([Plugin API › Studio](docs/reference/plugin-api/studio.md)).
- **The dashboard** has the gutters of every other page, so its title lines up with the rest of the project.

### Fixed
- **One way back on every page.** A release's page and a dataset's page showed both the link back to their list and the breadcrumb; they show the link only. A note's page had an arrow and a breadcrumb that led to the same place; it has the Studio's breadcrumb and a page heading (`<h1>`) for screen readers.
- **Account has a breadcrumb** (Account › the section), as Server admin and Settings have.
- **A deleted item's page** shows the type's symbol without a box, like every other page header.
