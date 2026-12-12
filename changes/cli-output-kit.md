Summary:
- Both CLIs lay their output out the same way: text wraps to the terminal (80 columns when piped) with a hanging indent, errors lead with the sentence and put the code on a muted line, tables have a header, and every change ends with one `✓` line.
- `--json` on `seed`, `users create`, `tokens create`, `tokens revoke --instance` and `typegen`; a command without JSON output refuses `--json` with a hint.
- Breaking: the `message` of a CLI error (and of its `--json` form) is the sentence alone, without the `403 forbidden:` prefix; the code and the HTTP status are fields.

### Added

- **`--json`** on the commands that create or change something and had none:
  - `seed`: `{ project, database, organization, admin, organizations, tokens, urls, images, earlier }`; with `--organization --refresh`, the refresh report.
  - `users create`: `{ user: { id, email, name, instanceAdmin }, signInUrl }`.
  - `tokens create` (project, `--personal` and `--instance`): `{ token: { …, kind, secret }, mcp: { url, claudeCode } }`; `tokens revoke --instance`: `{ revoked: { id, label } }`.
  - `typegen`: `{ file, source, queries, files, issues }`, plus `typescript` without `--out`.
  - The shapes are in the command sections of the CLI reference and in its new section *Output for scripts and agents*.
- A command without JSON output answers `--json` with `unknown_flag` and a hint, instead of ignoring it.
- `status` in the JSON form of an error when a server answered.

### Changed

- **One output kit for `separe` and `separe-server`** (`sdk/cli/layout.ts`, `sdk/cli/tty.ts`):
  - Text wraps to the terminal on word boundaries, at 80 columns when piped. Words, URLs and paths are never broken. Wrapped lines hang under their value: after a label, in the second column of a help table, after a status glyph. Commands to copy are never wrapped.
  - The same glyphs everywhere: `✓` done, `!` warning, `✖` error, `–` skipped.
  - A command that changed something ends with one `✓` line in the past tense (`✓ Signed in as …`, `✓ Created the API token …`, `✓ Wrote lib/separe.types.ts (3 queries from 2 files)`).
  - Counts read as words: `1 project`, `2 sections`, never `section(s)`.
- **Errors** on standard error: the sentence first, then the code (and `HTTP <status>` for a server's answer) muted on its own line, then the details as `key: value` lines, then `hint:`. The hint of a validation issue is on its own line under it. A query error shows the query with a caret under the position.
- A flag error or an unknown subcommand prints the error and its hint, no longer the whole help page.
- **Tables** for `tokens list --instance`, `modules list`, `project list`, `backup list`, `preview-links list`, `skills list` and the schema diff: a muted header and a coloured status column. On a terminal a row too wide is cut with `…`.
- **`tokens create`** prints the success line, the token's facts and the connect command, and the secret last, alone on its line and in the accent colour. The security emails it sends print as one muted line each on standard error (`Email to …: <subject>`) when no email transport is set.
- **Progress:** `seed` and `backup create` show a spinner on a terminal and end each step with one `✓` line. Never in piped output or with `--json`.
- Help pages print through the same layout in both CLIs, with the title in bold. `separe-server` puts its own name in a help text or a hint before it wraps it.
- With `NO_COLOR` or `--no-color`, the banner is one line (`Separe <version> · <subtitle>`) instead of the mark in solid blocks.
- `separe seed` prints the commands of its summary (the Website and Schema agent lines) on their own lines, so they copy whole.

### Upgrade notes

- Scripts that read the text output of a command, or that match the `403 forbidden:` prefix of an error message, read `--json` instead: the text wraps at 80 columns when piped, and an error's `message` is the sentence alone. Use `error.code` and `error.status` of the JSON form.
