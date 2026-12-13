Summary:
- Organization settings › Usage shows more: a tile per quota, a year of API requests, storage by kind, each project's storage and, for administrators, the AI spend this month per project.
- `GET /v1/organizations/:oid?usage=detail` and `get_organization { usage: true }` return the same in one read.

### Added

- **`GET /v1/organizations/:oid?usage=detail`**: the organization read plus `usageDetail`: each project's storage by source, members by role, API requests per month for this month and the 11 before it, and for administrators the AI spend this calendar month (in total and per project, with the project's AI budget) and pending invitations. A connection limited to some projects gets those projects only, without the request history and AI spend. MCP: `get_organization { usage: true }`. TES-831

### Changed

- **Organization settings › Usage**: tiles for projects, members, storage and API requests this month (a bar and the share where a quota is set, the change against last month, members by role, pending invitations), the AI spend this month for administrators, a chart of the API requests of the last 12 months, storage by kind, and a table of the projects with their storage, AI spend and AI budget. The Projects and Members tiles open those pages. Stored bytes and the storage quota show in the same units. TES-831
- **Storage by kind**: discussion attachments have a colour of their own (they looked like private document files). TES-831
