# Site address and first-run setup

The address of the server (its domain) and the first-run setup after the install script. Instance admins only, toolset `instance`. Guides: [Site address](../../../docs/self-hosting/site-address.md), [Install script](../../../docs/self-hosting/install-script.md), [The Studio setup wizard](../../../docs/self-hosting/install-and-configure.md#the-studio-setup-wizard). References: [`get_instance_status`](../../../docs/reference/mcp-tools/instance.md#site-address-and-setup), [HTTP: Site address](../../../docs/reference/http-api/operations.md#site-address).

## Where setup stands

- `get_instance_status { part: "setup" }` returns `setup.checklist`: what is left, from the server's real state. Items: `site_address`, `email`, `project` (the first one) and `backups`, each with `done`, a one-line `detail` and the `tools` to use.
- `get_instance_status { part: "health" }` runs the health checks of `separe doctor`, without outbound calls. Report failures first, then warnings, each with its `hint`, `why` it matters, the Studio `screen` that fixes it ("Server admin › Email") and its `commands`. Each check has an `area` (configuration, security, database, storage, email, ai, network, backups, version).
  - The `memory` check (`checks: ["memory"]`) compares the heap the datasets need with the server's heap limit. On a warning or a failure, give the person `details.setting` (`NODE_OPTIONS=--max-old-space-size=<MB>`) for the server's environment and a restart. No tool sets it, and the server never raises its heap itself ([Heap size and large datasets](../../../docs/self-hosting/performance-and-caching.md#heap-size-and-large-datasets)).
- Do the open items in this order. Nothing is marked by hand: an item is done when the server is set up.
  - `site_address`: see below.
  - `email`: Studio only (Server admin › Email): give the user the link ([email](email.md#server-email-instance-admins)).
  - `project`: `create_project`.
  - `backups`: `update_settings` with `scope: "instance"`, section `backups` and a `frequency`.
- Search engines: the administration (Studio, APIs, MCP, sign-in) is always `noindex` and disallowed in `robots.txt`; images, thumbnails and share cards may be indexed, public files are `noindex`, and all of them stay crawlable for link previews. `get_settings { scope: "instance", section: "searchEngines" }`; `update_settings` with `value: { hideMedia: true }` keeps the media out of image search too ([Search engines](../../../docs/self-hosting/security.md#search-engines)).
- `active` and `steps` describe the Studio's first-run wizard. It only asks for the site address (step `site`). Close an open wizard only when the user says so:

  ```json
  { "steps": { "site": "skipped" }, "completed": true }
  ```

  Send it with `call_api` `PATCH /v1/instance/setup`.

## Give the server its domain

1. `get_instance_status { part: "site_address" }`. When `site_address.source` is `env`, the address is locked by `SEPARE_PUBLIC_URL`: tell the user `lockHint` (a host change) and stop.
2. Ask for the domain. Tell the user to create an `A` record with the server's IPv4 address (`serverIps`), and an `AAAA` record only for its own IPv6 address. No Cloudflare proxy until the certificate exists.
3. `call_api` `PUT /v1/instance/site-address` with `body: { url }` and `dryRun: true`. Tell the user in plain words:
   - `checks.ok`, or the `cause` and `hint` when it failed (`no_dns`, `wrong_a`, `stale_aaaa`, `cloudflare`, `firewall`, `refused`, `other_server`, `unreachable`). Do not change anything while the check fails; DNS takes minutes, so offer to check again.
   - `affects`: everyone signs in again, OAuth-connected agents (yourself, if you use OAuth) connect again, the MCP URL changes to `<new>/mcp`, and any CORS origins, webhooks or settings listed there.
4. With the user's agreement, the same call with `confirm: true` (and `graceDays` in the body if they want another redirect period than 30 days). It gets the certificate first (up to 90 seconds) and only then switches.
5. Errors: `422 site_address_unreachable` (`details.cause`), `502 site_address_certificate_failed` (Caddy's log on the host says why; Let's Encrypt allows 5 certificates per name a week, so do not retry in a loop), `409 site_address_locked`.
6. Afterwards: your own MCP connection may need the new URL. Tell the user to update `SEPARE_URL` in their websites and to run `separe agents mcp --url <new address>` for coding agents.

`skipChecks` and `skipCertificate` are only for a proxy of the user's own in front of Separe. Never use them to get past a failed check. When `checks.tlsByProxy` is true (Coolify, Dokploy: port 80 redirected to HTTPS and the token came back there), the proxy holds the certificate: pass `skipCertificate: true` with the change.

You need no password for the site address, the base domain and the reach probe through `call_api`: your token belongs to an instance admin, and `confirm: true` is the go-ahead. The Studio asks a person for the password instead. `403 reauth_required` comes only from Studio sessions; if a user's own script gets it, it must send `currentPassword` (and `code` with two-factor authentication).

## Check from outside

The check of the site address change runs from the server itself, so it cannot see a cloud firewall (security group) in front of an address that sits on the server's own interface. `call_api` `POST /v1/instance/site-address/check-outside` (body `{ url? }`) asks a probe on the internet to fetch the one-time check token over IPv4 and IPv6. Guide: [Check from outside](../../../docs/self-hosting/site-address.md#check-from-outside).

- **Only when the user asks for it**, or agrees when you suggest it, for example after a certificate failed or a check passed but the site does not load. The probe learns the host name and, by resolving it, the server's IP address. Say so before the first call.
- `url` is optional: the current site address by default, or a new domain before you change the site address.
- Report `message`, then for each row of `results` the family, `title` and `hint`. `ok: null` means not tested: no record of that family (fine when the server has no public IPv6 address), the probe has no IPv6 of its own (`probe_no_ipv6`: never tell the user to change the `AAAA` record for it), or the probe's limit for that address (`rate_limited`: try later). `error: "timeout"` is almost always a cloud firewall: the user opens TCP 80 and 443 in the provider's console.
- Errors: `409 reach_probe_off` (Check from outside is off: `get_instance_status { part: "site_address" }` shows `reachProbe`), `422 reach_probe_local` (a local or private address), `429 reach_probe_rate_limited` (wait; never retry in a loop), `502 reach_probe_unavailable` or `reach_probe_refused` (the probe is down or the URL is wrong).
- `call_api` `PUT /v1/instance/site-address/reach-probe` with `body: { url }` changes the probe with `confirm: true`: `"default"` (`https://separe.dev/api/reach/`), `""` or `"off"`, or the `/v1/reach-probe` URL of another Separe server that is a probe. Change it only when the user names the probe.
- This server as a probe for others: `call_api` `PUT /v1/instance/site-address/serve-probe` with `body: { enabled }`. It always waits for a person's approval (a public endpoint of this server). Turn it on only when the user wants this server to be someone's probe: it then answers anyone, with no credentials. While it is off, `POST /v1/reach-probe` here answers `404 probe_not_served`.

## Project hosts

With a base domain such as `api.example.com`, each project's API also answers at `https://<projectId>.api.example.com/v1/…`, like Sanity's `<projectId>.api.sanity.io`. Guide: [Project hosts](../../../docs/self-hosting/project-hosts.md).

1. `get_instance_status { part: "site_address" }`: `site_address.projectHosts.domain` is the current base domain (`null` = off). `projectHosts.source` is `stored` or `none`.
2. Tell the user to create one wildcard `A` record, `*.<domain>`, with the server's IPv4 address (`serverIps`).
3. `call_api` `PUT /v1/instance/site-address/base-domain` with `body: { baseDomain }` and `dryRun: true`. Report `check` (`ok`, `message`, `hint`) and `warnings`. A missing record does not block the change, but say that project hosts work only once it exists.
4. With the user's agreement, the same call with `confirm: true`. `baseDomain: null` turns project hosts off: websites that use them stop working, so ask first.
5. Websites then use `createClient({ apiHost: 'https://<domain>', useProjectHostname: true, projectId, dataset })`. `get_project_context` returns the project's `api.projectHost`.

Project hosts serve only the project API and its public media, with tokens or anonymously. The Studio, MCP and sign-in stay on the site address. Caddy gets a certificate per project host on demand.

## Email, project and backups

- **Email:** the [email](email.md) reference, "Server email". The test result names the cause in `details.cause`: `port_blocked` (suggest port 2525 or an HTTP API provider such as Resend or Postmark), `auth_failed` (an app password for Gmail, SMTP AUTH for Microsoft 365), `tls`, `host_not_found`, `connection_refused`.
- **Project:** `create_project`. On the host: `npx separe-server project create "<name>" --json` (in Docker, inside the container with `docker compose exec`); it prints the project id and the next steps.
- **Backups:** the [backups-and-storage](backups-and-storage.md) reference: a target (test it), a nightly schedule (`cron: "0 3 * * *"`, 03:00 UTC), and a first run with `call_api POST /v1/projects/:pid/backup/schedules/:id/run`.

## On the host

The install script and the CLI are host operations: tell the user the command, never run it unasked.

- Upgrade a Docker server installed by the script: `sudo separe-server upgrade --version v<x>` (`--dry-run`, `--rollback` undoes the last upgrade with its backup). This host command runs the script of the latest release for the install; every other `sudo separe-server <command>` runs in the container. `get_instance_status { part: "updates" }` gives the exact line in `install.steps` (`install.hostCommand` null: the server has no host command yet, so the steps use the `curl` line below). See [The host command](../../../docs/self-hosting/install-script.md#the-host-command).
- Install, upgrade without the host command, uninstall: `curl -fsSL https://separe.dev/install.sh | sudo bash` (`--domain`, `--yes`, `--json`, `--rollback`, `--uninstall`, `--purge`). On a server whose own web server (Caddy, nginx) holds ports 80 and 443: `--behind-proxy --domain <name>`; Separe then runs on `127.0.0.1:<port>` and the script prints the Caddy and nginx block for that web server (`proxyConfig` in the result; 2 GB bodies, nginx read timeout 1 h). It never changes that web server or the firewall: `--firewall` (and `--email` on a new install) is refused for such an install (exit 2). With `--yes` it ends with `"https": "pending"` (exit 0) until the web server passes the domain; `--require-https` makes that exit 1. The result of the last run is `/var/log/separe-install.json`.
- On the user's own computer (macOS, WSL 2, Linux without root): `curl -fsSL https://separe.dev/install.sh | bash`, without `sudo` (`--local` forces it, `--port`, `--json`, `--dry-run`). Separe runs on `http://localhost:<port>` in `~/separe` with the Docker that is installed; no Caddy, HTTPS or firewall. The result says `"mode": "local"` and is in `~/.local/state/separe/install.json`. Without Docker, suggest the npm path of [Run locally](../../../docs/self-hosting/local.md#with-npm).
- The address from the server's shell: `separe-server instance` shows it, `separe-server instance address check|set <address>` checks or changes it (in Docker, inside the `separe` container; see [Site address](../../../docs/self-hosting/site-address.md#change-it-from-the-command-line)). Project hosts: `separe-server instance base-domain <domain | off> --dry-run`.
