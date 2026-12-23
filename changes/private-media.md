Summary:
- Added: Files and folders of the media library can be **private**: only the team and tokens with an explicit grant open them. Existing files stay public.
- Security: Making private media public needs the right to publish, and AI agents wait for a person on MCP first.
- Security: The files of a deleted private dataset could be opened by anyone who knew their address. They answer 404 now.

### Added

- **Private files and folders.** A file is private when it is private itself or a folder above it is. Its id and URL stay the same: without rights the URL answers 403, and public queries do not find the file ([Private files and folders](docs/guides/images-and-media/private-files.md)).
- **In the Studio:** a lock on private files and folders, **Visibility** on the file's page, **Make private** and **Make public** for a selection and a folder, private uploads and folders, a **Visibility** filter and column. A confirmation says how many files change and which published documents lose one, and **Undo** takes it back.
- **Publishing a page with a private file** asks first and offers **Make public and publish**. Validation reports it as the warning `asset_private`.
- **New files are public or private:** an admin chooses it for the project in **Settings › Media** (`settings.media.newFiles`). The default is public.
- **API and MCP:** `visibility` in uploads, imports, `list_assets`, `update_assets` and `update_asset_folder` (with the action `visibility`). A change answers with `effect`, in a dry run too.
- **Plugins:** `ctx.assets.get` returns `visibility: "private"`, `ctx.assets.read` takes `allowPrivate`, and `ctx.assets.upload` takes `visibility: "private"` and `derivedFrom` (a file made from a private one is private).

### Security

- **Files of a deleted dataset.** After a private dataset was deleted, its files opened at their addresses without signing in. A file that no dataset holds answers `404`. The bytes stay in the storage, because a snapshot can need them.
- **Tokens do not see private files** without `separe.privateMedia` in `types.read`. `content:read` is not enough.
- **`media.public`:** on MCP every AI agent waits for a person before it makes private media public, also one whose policy was stored before. The HTTP API does not ask, as for every entry of an agent policy. The entry `!media.public` turns that off per agent ([Agent policies](docs/reference/mcp-tools/policies.md#agent-policies)).
- **Webhooks, feeds, live updates, share images, plugins and AI features** leave private files out unless they may read private data.
- **The docs on asset URLs** say plainly that the files of a public dataset are public and listed by public queries.
