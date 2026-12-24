## Fixes from a code audit

Summary:
- Fixed: **Single sign-on.** Saved views, pins and saved filters work in the organization a session belongs to.

### Fixed
- **Views, pins and saved filters with single sign-on.** `/v1/views/**` answers a session limited to one organization for that organization and its projects. Any other `scope` stays `403 sso_session_limited`.

### Security
- **Deleting a saved filter** by id (`DELETE /v1/views/activity/:id`, `analytics`) asks for read access to its log, like reading and saving it. "See as" in one organization or project does not delete the person's filters elsewhere.
