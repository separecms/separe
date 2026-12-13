Summary:
- Breaking: **One CLI shape.** Fewer commands in four groups: `demo`, `agents`, `instance`, `deploy` and `pull` take over from a dozen others ([upgrade notes](#upgrade-notes)).
- Added: **`separe deploy` and `separe pull`** send or fetch the schema, settings, automations and dictionary of a repository in one step, with one dry run.
- Changed: `separe dataset`, `backup` and `migration` run over HTTP from the `separe` package; image sizes are made after imports and restores by themselves.

### Upgrade notes

Upgrade the server and the `separe` package together, then change scripts, CI jobs and agent instructions that call a command below. The old names answer with the new one (`Unknown command`, then `Next:`).

Start and demo:
- `separe seed` → `separe demo`; `--fetch-media` → `--photos`; `--media-cache` is gone (the cache in `~/.cache/separe/demo-media` is used when it is there). In this repository, `npm run seed` → `npm run demo`.
- `separe example [dir]` → `separe demo website [dir]`. `--read-token`, `--browser-token`, `--forms-token` and `--no-start` are gone: pass an admin token with `--token`, and `--no-install` to only write the files.
- `separe init --agent-skills --mcp` and `separe login --skills --mcp` → `separe init` or `separe login`, then `separe agents`.

Coding agents:
- `separe mcp configure …` → `separe agents mcp …` (the same flags).
- `separe skills install [names] [--dir d]` → `separe agents skills [names] [--dir d]`; `separe skills list` → `separe agents --list`. `--audience`, `--plugins` and `--ref` are gone; `--from <folder or git URL>` stays.

The server (`separe-server`):
- `site-address show`, `modules list` and `sign-in list` → `separe-server instance` (one table of the site address, the modules and the sign-in methods).
- `site-address check|set <address>` → `instance address check|set <address>`; `site-address base-domain <domain|off>` → `instance base-domain <domain|off>`.
- `modules on|off <names>` and `sign-in on|off <method>` → `instance on|off <names>`; `storage move --to …` → `instance move --to …`.
- `search reindex` → `database rebuild-search`; `search status` and `database migrations` → `database status`; `database analyze` → `database optimize`.
- `tokens create --instance` has no `--description`, `--rate-limit` or `--allow-ips`: set them in Server admin › Security › Tokens.

Code and settings in a repository:
- `separe project settings pull [--file f]` → `separe pull settings [--out f]`; `project settings diff` → `separe deploy --dry-run`; `project settings push [--yes]` → `separe deploy [--yes]`. A different file name goes in `settings` of `separe.config.ts`.
- `separe automations pull [--dir d]` → `separe pull automations [--out d]`; `automations push` and `validate` → `separe deploy` (`--dry-run` validates). A file with `"enabled": true` enables its automation after the deploy.
- `separe automations test <id>` → `separe api POST automations/dry-run --data '{"id": "<id>"}'`, or the MCP tool `test_automation`; `automations list` and `runs` → `separe api GET automations` or the MCP tools.
- `separe i18n extract [paths] [--functions …]` → `i18n: { extract: { paths: ['src'] } }` in `separe.config.ts`, then `separe deploy` (`separe deploy --only dictionary --dry-run` lists new and unused keys).
- `separe plugins list [--check]` → `separe deploy --dry-run` (its plugins part compares `plugins` of the config with the server; add `--exit-code` in CI).
- `separe schema owner [code|live]` is gone: `separe schema diff` shows the owner, `separe deploy --takeover` takes a live schema back, and an admin hands it to live editing with `separe api PUT schema/owner --data '{"owner": "live"}'`.
- `separe schema import-acf <file>` → `separe-server migration import-acf <file>`.
- `separe routes pull` → `separe pull routes`; `routes rebuild` → `separe api POST routes/rebuild`.
- `separe firewall pull` → `separe pull firewall`; `firewall lists` and `firewall bans` → `separe-server firewall`; `firewall lists update` → `firewall update-lists`; `firewall lists sources set <ids>` → `firewall update-lists --sources <ids>`.

Content and data:
- `separe preview-links …` is gone: use the MCP tools (`create_preview_link`, `list_preview_links`, `update_preview_link`, `revoke_preview_links`) or `separe api GET|POST preview-links`.
- `separe media warm` is gone: the server makes the image sizes after uploads, imports, restores and promotions.
- `separe backup inspect <id>` → `separe backup show <id>`; `backup diff <id> --against x` → `backup show <id> --against x`; `backup download <id> --out f` → `backup show <id> --out f`.
- A Notion import: `--overwrite` → `--conflict overwrite` (asks for a confirmation, or `--yes`); `--publish` → `--as published`.
- `separe dataset promote --redirects` is gone: redirects go along by default (`--no-redirects` leaves them).

### Added

- **`separe deploy`** sends what the repository holds: the schema (with the Structure and the dashboard), `separe.settings.json`, the automations folder and the dictionary keys found in the code, after one plan of every part. `--only`, `--dry-run`, `--exit-code` and `--yes` work for all parts; plugins are compared, not installed ([CLI reference › Website and code](../docs/reference/cli/content.md)).
- **`separe pull settings|automations|routes|firewall`** writes the server's settings, automations, routing snapshot or firewall snapshot as files.
- **`separe agents`** sets up coding agents in one step: the MCP server for Claude Code, Cursor, Codex and others, and the client skills ([Login and agents](../docs/reference/cli/login-and-agents.md)).
- **`separe-server instance`** shows the site address, the modules and the sign-in methods in one table and changes them (`on`, `off`, `address`, `base-domain`, `move`) ([Server commands](../docs/reference/cli/server.md)).
- **A start screen**: `separe` and `separe-server` without a command say what this folder is connected to and the next command to run.

### Changed

- **Help** is grouped (Start, Website and code, Data, Server in `separe-server`; Connect, Code, Content, Data in `separe`). The options every command takes are listed once, maintainer flags under **Advanced**, and the target on the last line ([CLI reference › Help pages](../docs/reference/cli.md#help-pages)).
- **Errors** end with `Next:` and a command to run, then the error code.
- **`separe dataset`, `backup` and `migration rename-field`** run from the `separe` package over HTTP with `--url`, `--project` and an admin token ([Data commands](../docs/reference/cli/data.md)).
- **Image sizes** are made after imports, promotions and restores, as after uploads.
- **`separe deploy` without a server** says which URL it needs, with `--url`, `separe.config.ts` or `separe login`.

### Fixed

- `separe automations` and `separe i18n extract` were refused by the `separe` package; both live in `separe deploy` and `separe pull` now.
