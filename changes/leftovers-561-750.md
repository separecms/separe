Summary:
- **`separe preview-links`**: make, list, extend and revoke preview links from a terminal or a script.
- **Server admin › Updates** names the real install folder of a server installed by the install script (`SEPARE_INSTALL_DIR` in `.env`).

### Added

- **CLI:** `separe preview-links list | create | extend | revoke`, in both CLIs, remote (`--url --project --token`, a token with `preview:share`) or on this machine's data directory. `create` prints the link, its expiry and its id; `revoke --dry-run` shows what it would revoke; `--json` prints the server's answer. Docs: [Preview links › The CLI](../docs/guides/preview-links.md#the-cli), [CLI: preview-links](../docs/reference/cli/content.md#preview-links).
- **`SEPARE_INSTALL_DIR`**: the folder on the host of an install by the install script. The script writes it into `.env` on a new install, and an upgrade by the script adds it, or corrects it when the install moved. Server admin › Updates, `GET /v1/instance/updates` (`install.dir`) and `separe-server doctor` then show the upgrade command in that folder instead of `<your install folder>`.

### Changed

- **Server admin › Updates** of an install by the script describes the script's upgrade, says "On this computer" for an install on a computer, and explains the placeholder while the folder is unknown.
- **The activity log** writes the expiry of a new preview link as `2026-12-17 12:02 UTC` instead of an ISO time.

### Fixed

- **Dialogs at 375 px:** a wide row (the **Links** tab of **Share preview**, with a long label) no longer widens the dialog past the screen; long labels are cut with an ellipsis and show in full on hover.
- **Settings › Data › Promote** at 375 px: the two datasets stay on one line with the arrow between them.
