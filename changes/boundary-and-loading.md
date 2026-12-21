## Project boundary

Summary:
- Security: callers without access get the same `404` for a real and an unknown project, whatever they send.

### Security
- **Malformed requests to a project you cannot see answer `404 not_found`.** About 50 project routes checked the request before the caller's access, so the answer to a malformed one (`400`) showed that a project id exists; about 50 more differed in a response header. Every project route now gives a caller without access the answer for an unknown id ([Projects a caller cannot see](docs/self-hosting/security.md#projects-a-caller-cannot-see)).
- **`/v1/dashboards/project/:id` and `/v1/views/…?scope=project:<id>`** answer `404 not_found` to people and tokens outside the project instead of `403 forbidden`.
- **Incoming hooks, email events and chat events** name an unreadable or too large body only after the key or signature matched.
- **Redirect routes** ask an anonymous caller to sign in (`401`) before they look up the dataset, so the name of a private dataset is not confirmed.
