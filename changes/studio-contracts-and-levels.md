Summary:
- **Tokens, members and roles work the same on every level:** the server, an organization, a project and your account share one token dialog, one list of invitations, one selection bar and one preview of a bulk change.
- Fixed: the types of the plugin API match what the Studio provides.

### Changed

- **Tokens.** Creating a token, its one-time view, Revoke and the rate limit field are the same on every level. The rate limit in a project's **Agent permissions** also says which numbers it takes.
- **Invitations in Server admin › Users** show the role in a column, when the invitation was last sent and how many times, like a project's invitations.
- **Selected people** (a project's members, an organization's members, the server's users) use the selection bar of the other lists, with **Clear selection** at its end.
- **One definition of the plugin contract.** The Studio is checked against `sdk/studio.d.ts` when it is built, so an export that is missing or typed differently stops the build ([Studio extension points](docs/reference/plugin-api/studio.md)).

### Fixed

- **Preview of a bulk role change:** changing the role quickly shows the preview of the last choice. A slower answer for an earlier choice could replace it.
- **Types for plugins:** `ApiError` has its constructor. `TypeDef.preview` takes `image`, `description` and `category`, and `select` is optional. `title` and `body` of the `editor` option may be `null`, as in a resolved schema.
