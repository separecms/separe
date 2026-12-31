## Studio: small gaps closed

Summary:
- Added: **Revoke an organization's open invitation** in Organization settings › Members.
- Changed: **The Getting started checklist** ticks your own steps one by one, and Account leaves out what a single sign-on session cannot open.
- Fixed: files of older form submissions count under forms on the usage page.

### Added
- **Revoke** next to each pending invitation in Organization settings › Members, for administrators, also while the organization is suspended ([Organizations](docs/guides/organizations.md)).
- **`done` for each step of `person`** in the setup checklist (`GET /v1/projects/:projectId/onboarding`, `get_project_context`). The Studio ticks it under **Your part** ([Getting started checklist](docs/guides/projects.md#getting-started-checklist)).

### Changed
- **Account after a sign-in with an organization's provider** has no AI, Chat accounts, Digests and sign-in history. Their addresses say where to sign in for them instead of showing an error ([Single sign-on](docs/guides/single-sign-on.md#what-such-a-sign-in-opens)).

### Fixed
- **Account › Profile** opens after a sign-in with an organization's provider. It kept loading.
- **Usage page:** a file that only the history of a form submission holds counts under forms, not private documents. The total is the same. **Used in** also names an earlier version of a document only when the document itself does not use the file.
- **Titles of types without a `title` field** (for example `headline`): the assistant's proposal of a new document, points that AI places on an image, the documents that use a term, and the front page picker in Languages & URLs show them.
