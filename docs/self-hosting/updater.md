---
updated: 2026-12-14
---

# Update from the Studio

Separe never updates itself. On a Docker server installed by the [install script](install-script.md), you can add the **updater**, an optional service that runs the upgrade for you. Then an instance admin updates the server from **Server admin › Updates**, and an agent can ask for an update that a person approves.

Without the updater, nothing changes: Updates shows the upgrade command, and you run it on the server ([Upgrade](install-script.md#upgrade)).

- **Who can use it:** Docker installs by the install script on a server, with the [host command](install-script.md#the-host-command).
- **Who cannot:** installs with `npx`, `npm` or plain Node, git checkouts, Docker setups you wrote yourself, and installs on your computer (`--local`). They keep the upgrade command, and Updates says so.
- **What it adds:** one more container that has rights over Docker on the host. The [threat model](#threat-model) explains what that means.

## Add the updater

Run this on the server:

```bash
sudo separe-server upgrade --with updater
```

It upgrades to the latest release, as a plain `upgrade` does, and also:

- writes `SEPARE_UPDATER_SECRET` into `.env` (64 random hex characters);
- adds `updater` to `COMPOSE_PROFILES` in `.env`;
- starts the `updater` service next to `separe`.

A new install can include it from the start:

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --with updater
```

Every later upgrade keeps the updater, because `.env` keeps the profile and the secret. Add `--dry-run` to see the changes first.

Check that it answers:

```bash
sudo separe-server doctor
```

The **Updater** check is `ok` with the updater's version. **Server admin › Health** shows the same check.

## Update from the Studio

1. Open **Server admin › Updates**.
2. Pick a version. The dialog shows its highlights, the breaking changes and the **Upgrade notes** of every release between your version and that one. Read them before you go on.
3. Select **Update to x.y.z** and confirm with your password (or your passkey or two-factor code).

The updater then works through these steps, and Updates shows each step in a log:

1. **Verify the release** against the official channel (see [What the updater checks](#what-the-updater-checks)). A release that fails a check stops here, and nothing changes.
2. **Check the server** with `separe-server doctor`. A check that fails already is not counted against the new version.
3. **Run the installer:** `separe-server upgrade --version v<x.y.z>`. The install script backs up the databases, keeps the previous image as `separe:previous`, builds the new image and starts it ([what an upgrade does](install-script.md#upgrade)).
4. **Confirm:** the new version answers `/healthz`, and `doctor` finds no new failure.
5. **Roll back** when step 3 fails after it switched over, or when step 4 fails: `separe-server upgrade --rollback` restores the backup and starts the previous image.

The server restarts during step 3. Editors see a notice that an update is running, and the Studio comes back on its own when the new version answers.

When the update finishes, the result goes to **Activity** (`instance.update_started` and `instance.update_finished`). Instance admins also get an email: updated, rolled back, stopped before anything changed, or failed. Each admin can turn that email off under **Account › Notifications** (**Server updates**).

The updater runs one update at a time and at most three a day. It never downgrades and never reinstalls the running version. To go back to an earlier version, roll back on the server:

```bash
sudo separe-server upgrade --rollback
```

## From an agent

An agent with an instance admin's credential uses the MCP tool `start_update`:

```json
{ "version": "0.201.0", "dryRun": true }
```

- **`dryRun: true`** asks the updater to check the release and returns the plan. Nothing changes, and no approval is needed.
- **Without `dryRun`**, the call always waits for a person's approval in **Server admin › Approvals**. This holds for every agent policy, including "runs every tool its role allows". After an instance admin approves it, the update runs as described above.

The agent follows the update with `get_instance_status { part: "updates" }`: `updater.job` has the phase, the outcome and the log.

Over HTTP, `POST /v1/instance/updates/start` is for a person signed in to the Studio. Agents get `people_only` and the hint to use `start_update`.

## What the updater checks

Before it runs anything, the updater checks the requested version against the official channel. These addresses are fixed in the updater's code. Neither the request nor the web process can change them.

1. **npm:** `@separecms/server@<version>` is published, stable, not deprecated, and not newer than the `latest` tag.
2. **npm provenance:** the attestation of the package names the repository `separecms/separe` and its publishing workflow `.github/workflows/publish-npm.yml`, and the tarball's SHA-512 is the package's integrity. npm verifies the Sigstore signature when the package is published. The updater checks that the attestation belongs to this release.
3. **The tag:** `v<version>` exists in `separecms/separe`. The installer builds the image from that tag.
4. **The installer:** `https://separe.dev/install.sh` matches its published `install.sh.sha256`. It must also be the same file as `scripts/install.sh` in the tag of the latest release on GitHub, so two independent places must agree.

The updater then passes that SHA-256 to the host command (`--installer-sha256`). If the installer changes between the check and the run, the host command refuses to run it.

## How it works

Three parts talk to each other:

- **The server** (`separe`) runs as user `1000:1000` with a read-only file system and no capabilities, as before. It cannot run Docker or write its own code.
- **The updater** (`updater`, the same image, `separe-server updater serve`) runs as root with the Docker socket. It reads only `SEPARE_UPDATER_SECRET` from `.env`, not the server's other secrets.
- **The host command** (`/usr/local/bin/separe-server upgrade`) does the upgrade itself. It is the same command you would run by hand.

They connect like this:

- **The socket.** The updater listens on `/run/separe-updater/updater.sock` (`SEPARE_UPDATER_SOCKET`). The socket is in the `updater-run` volume, which the server mounts read-only. The socket belongs to the server's user, with mode `0600`.
- **The secret.** Every request carries `SEPARE_UPDATER_SECRET` as a bearer token. The updater compares it in constant time and answers `401 updater_unauthorized` to anything else, before it reads the path.
- **Two requests only.** The updater answers `GET /v1/status` (its version, the running or last job with its log, and the history) and `POST /v1/update` with `{ "version", "dryRun", "requestedBy" }`. Any other path, method or field is refused. A body can be at most 4 KB.
- **The steps.** Each step (`doctor`, `upgrade`, `upgrade --rollback`) runs in a short-lived helper container `separe-update-<job>-<step>`, which enters the host's namespaces and runs the host command there. The installer replaces the updater's own container half way through. The helper keeps running, and the new updater picks the job up from its state (`/var/lib/separe-updater/job.json`, in the `updater-state` volume) and follows the step to the end.

## Threat model

The updater exists so that the web process never gets the right to change its own code.

**What the shared secret protects:** the updater's socket. Only a process that has the secret can ask for a status or an update. The secret lives in `.env` (mode `0600`, root's), and in the environments of the `separe` and `updater` containers.

**If someone takes over the web process,** they can read the secret, because the server needs it. With it, they can:

- read the updater's status and history;
- ask for an update to a **newer, published release of the official channel**. The updater checks every request itself, so this is the same update an admin could start. It is limited to three a day, and a failure rolls back.

They cannot:

- run any other command, pass arguments to the installer, or choose the installer, the image, the repository or the registry;
- downgrade, or reinstall the running version;
- install a version that is not published with provenance from `separecms/separe`;
- reach Docker or the host: the server's container has no Docker socket and no capabilities, and the socket folder is read-only for it.

**What the updater can do:** everything root can do on the host. It has the Docker socket and starts privileged helper containers. Treat it like the host command and the install script: it is code from the same release, and it runs only the host command. Leave it out if you do not want a long-running process with these rights. The upgrade command works the same without it.

**What the updater does not protect against:**

- someone with root on the host;
- a compromised release of the official channel itself, signed by its real publishing workflow. That is the same risk as `sudo separe-server upgrade`.

**For installs from a mirror** (`SEPARE_INSTALL_REPO`), the updater still checks against the official channel, while the host command builds from the mirror. Use the upgrade command for such installs.

## Remove the updater

On the server, in the install folder:

1. Remove `updater` from `COMPOSE_PROFILES` in `.env`.
2. Remove the `SEPARE_UPDATER_SECRET` line and the comment above it.
3. Stop the updater and restart Separe:

   ```bash
   cd /opt/separe
   sudo docker compose rm -sf updater
   sudo docker compose up -d
   sudo docker volume rm separe_updater-state
   ```

Updates then shows the upgrade command again.

## Troubleshooting

**Updates says the updater does not answer (`updater_unreachable`).** Check the container and its log:

```bash
cd /opt/separe
sudo docker compose ps updater
sudo docker compose logs --tail 50 updater
sudo docker compose up -d updater
```

**`updater_unauthorized`.** The server and the updater have different secrets. Both read `SEPARE_UPDATER_SECRET` from `.env`. Recreate both containers after you edit it:

```bash
sudo docker compose up -d --force-recreate separe updater
```

**`updater_misconfigured`.** `SEPARE_UPDATER_SECRET` is shorter than 32 characters. `sudo separe-server upgrade --with updater` writes a new one only when the line is missing, so delete the line first.

**An update failed and the rollback did not finish (`rollback_failed`).** Roll back by hand, then check the server:

```bash
sudo separe-server upgrade --rollback
sudo separe-server doctor
```

The installer's log is `/var/log/separe-install.log`, and its result is `/var/log/separe-install.json`.

**Read the updater from the server:**

```bash
sudo docker compose exec updater separe-server updater status
```

## Reference

- Routes: `GET /v1/instance/updates` (with `updater`), `GET /v1/instance/updates/notes`, `POST /v1/instance/updates/start` and `GET /v1/instance/updates/notice`, in [Operations](../reference/http-api/operations.md#instance-updates).
- MCP: [`start_update`](../reference/mcp-tools/instance.md#start_update).
- CLI: [`separe-server updater`](../reference/cli/server.md#updater) and the host command's `--with updater` and `--installer-sha256`.
- Variables: `SEPARE_UPDATER_SECRET` and `SEPARE_UPDATER_SOCKET` in [Configuration](../reference/configuration.md).
- Error codes: `updater_not_installed`, `updater_unreachable`, `updater_unauthorized`, `updater_misconfigured`, `update_not_newer`, `update_unknown_version`, `update_in_progress`, `update_rate_limited`, `release_not_found`, `release_unverified`, `channel_unreachable`, `server_unreachable` in [Updater error codes](../reference/http-api/error-codes/operations.md#updater-error-codes).
