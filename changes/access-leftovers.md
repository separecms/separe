Summary:
- Changed: disconnecting an app, or revoking a connection in an organization, names the project tokens it created and can revoke them too.
- Fixed: **Account › Security** in a single sign-on session offers another sign-in instead of a password form that the server refuses.

### Changed
- **Disconnect and Revoke of a connected app** name the project tokens the app created, with a checkbox to end them too, as for tokens: in **Account › Connections**, a project's **Settings › API › Connections** and **Organization settings › API**. The `DELETE` routes take `dryRun=true` and `derived=true` ([Project tokens a token created](docs/guides/access-control/tokens.md#project-tokens-a-token-created)).
- Disconnecting an app from a project is in the activity log (`oauth.grant_revoked`).

### Fixed
- **Account › Security** showed the password form, and the two-factor setup of somebody in several organizations, in a session of single sign-on that may not change them. It has **Sign in another way** there. `GET /v1/auth/account` says what such a session may not change (`closed`).
