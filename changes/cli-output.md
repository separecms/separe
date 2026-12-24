## CLI output

Summary:
- Breaking: `--dry-run` on a subcommand without a dry run (`backup delete`, `backup prune`, `backup server create`, `instance on|off`, …) is an error instead of being ignored, and `separe migration run --json` over several datasets prints one JSON document.
- `separe firewall block --json` stores the block. It printed the result without saving it.
- The CLI prints tables, one `✓` line per change and counts in words in every command, and `--json` answers with JSON everywhere it is accepted, errors included.

### Added
- **`--json` results** where the flag was accepted but text came back: `dataset export`, `backup show --out`, `backup delete`, `backup targets remove`, `backup schedule remove`, `firewall update-lists`, `documents validate`, `cors remove`, `pull` and `schema pull` with `--out` or as code ([JSON results](../reference/cli/data.md#json-results)). `embeds refresh` accepts `--json`; its answer is JSON already.
- **Tables** for `dataset list`, `backup targets list`, `backup schedule list`, `backup server list`, `cors list`, `digest list`, the items of an import and the sources and bans of `firewall`.

### Changed
- On a terminal, a table that is too wide cuts names and labels first, so ids, addresses and dates stay whole to copy ([Layout](../reference/cli.md#layout)).
- A command that changed something says so in one `✓` line: `dataset export|import|promote`, the `backup` commands, `backup server`, `instance on|off`, `firewall block|unblock`, `upgrade` and others. A dry run starts with `Dry run`.
- Counts are written out (`1 document`, `2 documents`), also in the messages of a server.
- The start screens, `database status`, `backup restore --dry-run` and `firewall` wrap to the terminal.
- `backup targets` and `backup schedule` without an action, or with an unknown one, name the actions instead of printing the whole help.
- `server_only` names `--url` when `SEPARE_URL` is set and the command does not read it.

### Fixed
- **`firewall block --json` and `unblock --json`** stopped before the change was saved.
- **`backup delete --dry-run --yes` deleted the snapshot**, and `backup prune --dry-run --yes` pruned. Both are refused now (`bad_flag`).
- With `--json`, an error is JSON in every command, unknown flags and unknown commands included.
- The errors of `cors`, `digest` and `demo website` go to standard error, like those of the other commands. With `--json`, `demo website` prints the error as its answer on standard output.
- `backup server create` shows its progress on standard error.
- The link of `users reset-link` and the path of `backup server create` stand on their own line.

### Upgrade notes
- **`--dry-run`.** Remove it from scripts that pass it to `dataset list|export`, `backup create|list|show|delete|prune|targets|schedule`, `migration import-acf`, `backup server create|list|status|verify`, `instance on|off` or `database status|unlock|rebuild-search`. It never had an effect there: the command ran for real. Use `backup show <id>` or `backup list` to see what a delete would remove.
- **`migration run --json` with several `--datasets`** prints `{ "datasets": [ … ] }`, one object per dataset, instead of one JSON document after another. A run of one dataset prints the same object as before.
- **Scripts that read text.** The wording of several summaries and lists changed. Read `--json` instead.
