Summary:
- **One command on the host for Docker servers:** the install script installs `/usr/local/bin/separe-server`. `sudo separe-server upgrade [--version vX.Y.Z]` runs the latest release's install script for the install, and every other `sudo separe-server <command>` runs in the container.
- **Roll back an upgrade with one command:** `sudo separe-server upgrade --rollback` (or the script's `--rollback`) restores the backup of the last upgrade with the previous image.
- Server admin › Updates, Health, `GET /v1/instance/updates`, `get_instance_status { part: "updates" }`, `separe-server doctor` and the script's end screen show `sudo separe-server upgrade --version vX.Y.Z`.

### Added

- **The host command** (TES-775): on a server, every install and upgrade by the install script writes `/usr/local/bin/separe-server` (root, mode 755). Docs: [The host command](../docs/self-hosting/install-script.md#the-host-command).
  - `upgrade` takes `--version`, `--rollback`, `--dry-run`, `--yes`, `--json` and `--build-timeout`. It downloads `install.sh` from separe.dev, checks it against the published `install.sh.sha256` and runs it with `--dir` of the install. It keeps no copy of the script, so every upgrade runs the newest upgrade steps. A mirror in `SEPARE_INSTALL_REPO` carries over.
  - Every other command runs as `docker compose exec separe separe-server …` in the install folder, with its arguments and exit code, and a TTY only in a terminal.
  - It never replaces a `separe-server` it did not write, such as the npm package's, in `/usr/local/bin` or elsewhere on root's `PATH`, nor the command of another install on the same server. Such a server keeps the `curl` line, and the script says why.
  - `--uninstall` and `--purge` remove it. A failed new install removes the one it wrote. There is none on a computer (`--local`).
- **`--rollback` in the install script:** it reads the result file of the last upgrade, stops Separe, restores its server backup archive (or volume archive) with `<image>:previous`, starts the previous image and checks `/healthz`. It asks first (without a terminal it needs `--yes`), undoes only the last upgrade, and can run again after a failure. The result file's `action` is `rollback`. Docs: [Roll back an upgrade](../docs/self-hosting/install-script.md#roll-back-an-upgrade).
- **`SEPARE_HOST_COMMAND`** in `.env`: the script writes it when it installs the host command and removes it when it cannot. The server reads it in a container of an install by the script. Docs: [Configuration](../docs/reference/configuration.md#server).
- **`install.hostCommand`** in `GET /v1/instance/updates` and `get_instance_status { part: "updates" }`.

### Changed

- **The upgrade command** shown by Server admin › Updates, `GET /v1/instance/updates`, `get_instance_status { part: "updates" }`, doctor's `version` check (and Server admin › Health) and `separe-server upgrade` in the container is `sudo separe-server upgrade --version vX.Y.Z` and `sudo separe-server doctor` when the server has the host command. One function builds these lines. The script's end screen shows the same commands, the rollback command included.
- **Server admin › Health** lists the upgrade steps of the `version` check as commands to copy.
- **`separe-server upgrade` in the container** of an install by the script says to upgrade on the host, and `--rollback` there answers `upgrade_not_npm` with the host's rollback command.

### Fixed

- The `curl` upgrade line for an install by the script now carries `--dir` when the folder is known, so an install outside `/opt/separe` or `~/separe` is upgraded in its own folder.
