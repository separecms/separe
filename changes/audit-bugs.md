## Fixes from a code audit

Summary:
- Fixed: **Single sign-on.** Saved views, pins and saved filters work in the organization a session belongs to.
- Fixed: **Reads that send a body.** Rows of views, search, comment counts and integrity checks work in "See as", in archived projects and for tokens with an agent policy.
- Fixed: **Terms field.** A failed load is shown as an error and never leads to a duplicate term.

### Fixed
- **Views, pins and saved filters with single sign-on.** `/v1/views/**` answers a session limited to one organization for that organization and its projects. Any other `scope` stays `403 sso_session_limited`.
- **`POST` requests that only read** answer like a `GET` in "See as" without changes (`see_as_read_only`), in archived projects (`project_archived`), for tokens with an agent policy (`agent_policy_requires_mcp`) and during database maintenance: rows and export of views, documents by id, integrity checks, comment counts, search and [the others in the list](docs/reference/http-api.md#post-requests-that-only-read). `call_api` runs them without an approval.
- **Terms field.** When the terms cannot be loaded, the picker says so with **Try again** instead of "No topics yet", and a picked term is not called missing. It offers a new term only once it knows the existing ones (for a large taxonomy: after the search on the server), and only to people who may create it.

### Security
- **Deleting a saved filter** by id (`DELETE /v1/views/activity/:id`, `analytics`) asks for read access to its log, like reading and saving it. "See as" in one organization or project does not delete the person's filters elsewhere.
- **Backup targets with rclone:** a user name and password in the address of a remote are hidden in error messages.
