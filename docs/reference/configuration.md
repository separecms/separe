---
updated: 2026-12-31
---

# Configuration reference

Every option the server reads, with its default. Use it when you deploy a server or change how a project behaves. To set up a server step by step, read [Install and configure](../self-hosting/install-and-configure.md).

Separe is configured in two places:

- environment variables, for the server process;
- project settings, stored per project and changed in the Studio or over the API.

**On this page**

- [Environment variables](#environment-variables)
- [Project settings](#project-settings)
- [Data directory layout](#data-directory-layout)
- [Next.js example variables](#nextjs-example-variables)

## Environment variables

The environment holds what the server needs before it can read its database:

- where it listens and where the data is;
- secrets and the first sign-in;
- limits that protect the process;
- network facts of the host, such as the reverse proxy.

Everything else is a setting, changed in the Studio, over the API or by an agent. See [Settings that are not variables](#settings-that-are-not-variables).

A working server needs few variables. The address of the server is a setting ([Site address](../self-hosting/site-address.md)), so usually only `SEPARE_TRUSTED_PROXIES` for the reverse proxy is needed in production. `separe init` and the install script write the `.env` file for you.

The server reads every variable through one table, `ENV` in `src/config.ts`. The list below is generated from it. Check a server's variables with:

```bash
npx separe-server doctor
```

It names variables it does not know, with the closest known name.

> [!TIP]
> Set the site address, and `SEPARE_MEDIA_URL` if media goes through a CDN host, before you upload anything. See [When to set SEPARE_PUBLIC_URL](#when-to-set-separe_public_url).

<a id="server-variables"></a>

<!-- env-table:start (generated from src/config.ts by scripts/env-reference.mjs; do not edit) -->

### Server

- **`SEPARE_PORT`**: The port the server listens on. Number. Default: `4400`.
- **`PORT`**: The port, as platforms such as Railway, Render or Heroku set it. `SEPARE_PORT` wins. The Docker image sets neither, so a platform's `PORT` works. Number. Not a Separe variable: the platform or another tool sets it.
- **`SEPARE_HOST`**: The interface to listen on. Text. Default: `0.0.0.0`.
- **`SEPARE_PUBLIC_URL`**: The address people and websites reach the server at, without a trailing slash. Set, it wins over the site address setting and locks it in the Studio (409 `site_address_locked`); the first start with a public value also stores it as the setting. Unset or empty: the site address saved in Server admin › Site address, else localhost on the port. Text. See [When to set `SEPARE_PUBLIC_URL`](#when-to-set-separe_public_url).
- **`SEPARE_DATA_DIR`**: Where the databases, media, caches and the secret key file live, relative to the working directory. Text. Default: `data`. See [Data directory layout](#data-directory-layout).
- **`SEPARE_CONFIG`**: Path of the plugin config file. Unset: `separe.config.{ts,mts,mjs,js,json}` in the working directory. Text. See [Plugins](../extending/plugins.md).
- **`SEPARE_RUN_AS`**: The user (uid:gid, or uid for the same group) a server started as root switches to, before any other server code runs. When the data directory belongs to another user (a volume a platform mounts as root), the server first gives it and everything in it to this user and sets its mode to 0700, without following symbolic links. A server that cannot switch (no SETUID and SETGID capabilities) stops with the fix: it never runs on as root. The Docker image sets 1000:1000 (node). Unset, or a server not started as root: nothing changes. Text. See [Deployment: Docker](../self-hosting/deployment.md#docker).
- **`SEPARE_SUPERVISED`**: Whether a supervisor starts the server again when it exits, so a restore from the Studio can restart it. `docker-compose.yml` sets docker and the systemd unit of `separe init` sets systemd; any value but 0 means yes. 0: the Studio restores on the next start. Unset: a systemd service is asked for its `Restart=` setting (on-failure and always count); a container or a terminal counts as none. Text. See [Restore from the Studio](../self-hosting/server-backups.md#restore-from-the-studio).
- **`SEPARE_INSTALLER`**: How the install script installed this server. The script writes local for an install on a computer; Server admin › Updates and separe-server doctor then show the upgrade command of that install. Text.
- **`SEPARE_INSTALL_DIR`**: The folder on the host that the install script installed this server in. The script writes it into .env, because a container does not see the host's folders; Server admin › Updates, GET /v1/instance/updates and separe-server doctor then show the upgrade command with the real folder. Unset: they show a placeholder instead. Read only in a container that the script installed. Text.
- **`SEPARE_HOST_COMMAND`**: The command the install script installed on the host for this server (separe-server in /usr/local/bin): sudo separe-server upgrade upgrades the install, and every other command runs in the container. The script writes it into .env on a server install and removes it when it cannot install the command; Server admin › Updates, GET /v1/instance/updates and separe-server doctor then show sudo separe-server upgrade --version vX.Y.Z instead of the curl command. Read only in a container that the script installed. Text.
- **`SEPARE_UPDATER_SOCKET`**: The Unix socket of the opt-in updater (TES-775). docker-compose.updater.yml mounts its folder into the server's container read-only; change it only for an updater outside Docker. Used only with `SEPARE_UPDATER_SECRET`. Text. Default: `/run/separe-updater/updater.sock`.
- **`INVOCATION_ID`**: Set by systemd for a service; used to detect that systemd restarts the server. Text. Not a Separe variable: the platform or another tool sets it.
- **`SEPARE_UPDATE_CHECK`**: The daily check for a new Separe version: at most one anonymous request a day to the npm registry, with no instance id and no telemetry. 0 turns it off (no request leaves the server), and Server admin › Updates, `get_instance_status` (part updates) and `separe doctor` say so. `1` or `0`. Default: `1`. See [Learning about new releases](../self-hosting/deployment.md#learning-about-new-releases).
- **`SEPARE_UPDATE_URL`**: Where the update check reads releases from: a document in the npm registry's shape (dist-tags, versions, deprecated), such as a mirror or a test server. Default: `https://registry.npmjs.org/@separecms%2fserver`. Such a source may add releases with `tag_name` and body (the GitHub releases shape) for the notes; GitHub is asked only for the default source. Text.

### Storage

- **`SEPARE_DATABASE_URL`**: A `postgres://` URL: run on Postgres. It needs the pg driver (`npm i pg`; the Docker image has it). Connection options, the Postgres timeouts (`statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`) and `pipeline=0` are parameters of the URL. Unset: SQLite in the data directory. Secret. See [Storage: Postgres](../self-hosting/storage.md#postgres).
- **`SEPARE_DATABASE_CA`**: The PEM text of the CA certificate that signed the Postgres server certificate (for platforms without a disk to keep it on), for the content and the analytics. It turns on verified TLS and replaces `sslrootcert` in the URL. Several certificates in a row, or one line with a backslash-n for each line break, work too. A value without a certificate stops the server with `database_ca_invalid`. Text. See [Storage: TLS](../self-hosting/storage.md#tls).
- **`SQLITE_TMPDIR`**: Where SQLite writes its temporary files, such as the copy a full VACUUM makes. Unset: TMPDIR, then /var/tmp, /usr/tmp, /tmp. Database maintenance checks the free space there. Text. Not a Separe variable: the platform or another tool sets it.
- **`TMPDIR`**: The temporary folder of the system. SQLite uses it when SQLITE_TMPDIR is unset. Text. Not a Separe variable: the platform or another tool sets it.
- **`SEPARE_DATABASE_SCHEMA`**: The Postgres schema of the tables (default public), created if missing. The connection's `search_path` is always pinned to it. A * becomes a random suffix (test isolation). Text.
- **`SEPARE_ANALYTICS_DATABASE_URL`**: Where the analytics are kept. Unset: SQLite (analytics.db in the data directory), also when the content is on Postgres. main: the Postgres of the content, in a schema of its own. A `postgres://` URL: another Postgres database, with the same URL parameters as `SEPARE_DATABASE_URL`. Any other value stops the server with `analytics_database_url_invalid`. separe-server analytics setup sets it and copies the numbers. Secret.
- **`SEPARE_ANALYTICS_DATABASE_SCHEMA`**: The Postgres schema of the analytics tables, created if missing. Nothing else may be in it, and each instance needs its own. A * becomes a random suffix (test isolation). Text. Default: `separe_analytics`.
- **`SEPARE_S3_URL`**: Media in S3-compatible storage: `s3://KEY:SECRET@host/bucket?region=…`. Unset: files in the data directory. Secret. See [Storage: the URL format](../self-hosting/storage.md#the-url-format).
- **`AWS_ACCESS_KEY_ID`**: The S3 access key when `SEPARE_S3_URL` carries no credentials. Text. Not a Separe variable: the platform or another tool sets it.
- **`AWS_SECRET_ACCESS_KEY`**: The S3 secret when `SEPARE_S3_URL` carries no credentials. Secret. Not a Separe variable: the platform or another tool sets it.
- **`SEPARE_MEDIA_URL`**: The origin of a media host or CDN (`https://cdn.example.com`), scheme and host only: a path stops the server with `media_url_invalid`. Asset URLs, preview images and `llms.txt` are built on it. Its host answers only image, file and thumbnail URLs: no Studio, API, MCP, credentials or cookies. Text. See [Media CDN](../self-hosting/performance-and-caching.md#media-cdn).
- **`SEPARE_MEDIA_HOSTS`**: Further host names that serve only media, such as the origin name a CDN pulls from when it sends its origin's host name. They pass the `SEPARE_ALLOWED_HOSTS` check. List, separated by commas or spaces.
- **`SEPARE_IMAGE_CACHE_MB`**: Disk space for transformed images, in megabytes. Beyond it, the least recently used transforms are deleted down to 90% of the cap, and regenerated on the next request. Number. Default: `2048`.
- **`SEPARE_GEOIP_DB`**: Path of a country database in MaxMind format (.mmdb: DB-IP Lite Country, GeoLite2 Country), read into memory on first use. Firewall country rules on the CMS layer need it (`firewall_geoip_unavailable` without it). Client details and the location in the details of account emails use it when no trusted proxy sent a geo header. Unset: countries come only from that header. Text. See [Firewall](../self-hosting/firewall.md).

### Secrets and bootstrap

- **`SEPARE_SECRET_KEY`**: The key that seals stored secrets (two-factor secrets, webhook signing secrets, backup-target, email, AI, automation and plugin credentials) and signs form tokens and private media URLs. Set it in production and never change it: data sealed with another key cannot be read. Unset: generated once into `secret.key` in the data directory (32 random bytes, mode 0600). Secret. See [The secret key](../self-hosting/install-and-configure.md#the-secret-key).
- **`SEPARE_SETUP_TOKEN`**: The token the first-run setup page asks for, for scripted installs. Used only while the instance has no users, and never printed. A weak value stops the server with `setup_token_weak` on a public address, and is a warning on localhost. Unset: generated and printed once in the server log. Secret. See [The setup token](../self-hosting/install-and-configure.md#the-setup-token).
- **`SEPARE_UPDATER_SECRET`**: The shared secret of the server and the opt-in updater (TES-775): the server sends it with every request on the updater socket, and the updater refuses any request without it. install.sh --with updater writes 64 random hex characters into .env (Docker installs); at least 32 characters. Set: Server admin › Updates offers Update to x.y.z, and doctor checks that the updater answers. Unset: no updater; Updates shows the upgrade command (docs/self-hosting/updater.md). Secret.
- **`SEPARE_METRICS_TOKEN`**: The bearer token of `GET /v1/instance/metrics`, for Prometheus scrapers. Unset: only instance admins read metrics. Secret.

### Network and security

- **`SEPARE_TRUSTED_PROXIES`**: The reverse proxies whose `X-Forwarded-*` headers are trusted: IP addresses, CIDR ranges, loopback, private, or a platform (fly, digitalocean) whose client address header is read too. Unset: no forwarded header counts. Set: they count only from a listed peer, and the client is the right-most hop that is not a listed proxy. List, separated by commas or spaces. See [Trusted proxies](../self-hosting/security.md#trusted-proxies).
- **`SEPARE_ALLOWED_HOSTS`**: Further host names the server answers on, next to loopback names, the site address, the media hosts and the project hosts. Setting it turns on the Host check (403 `host_not_allowed`). List, separated by commas or spaces. See [Project hosts](../self-hosting/project-hosts.md).
- **`SEPARE_SERVER_IPS`**: The public IP addresses of this server (the installer sets them). Server admin › Site address checks DNS records against them. List, separated by commas or spaces. See [Docker](#docker).
- **`SEPARE_IP_CERTIFICATE`**: The IP addresses the bundled Caddy holds a certificate for (the installer sets them). List, separated by commas or spaces. See [Docker](#docker).
- **`SEPARE_ACME_CA`**: The ACME directory of the bundled Caddy. With a staging directory, Server admin › Site address says the certificates are for testing. Text. See [Docker](#docker).
- **`COMPOSE_PROFILES`**: The Docker Compose profiles in use; tls tells Server admin › Site address that the bundled Caddy serves HTTPS. List, separated by commas or spaces. Not a Separe variable: the platform or another tool sets it.
- **`SEPARE_ALLOW_PRIVATE_NETWORK`**: 1 lets outbound requests reach private, loopback and link-local addresses: webhooks, CDN purges and preview checks, backup targets, automation requests, SMTP relays (never link-local ones), firewall list mirrors and URL imports. It turns off the SSRF guard for them, so use it only for addresses you control. 0 forbids them on a loopback site address too. Unset: allowed only on a loopback site address, except URL imports. `1` or `0`. See [Outbound requests](../self-hosting/security.md#outbound-requests-ssrf).
- **`SEPARE_STUDIO_CSP`**: Replaces the Content-Security-Policy of the Studio, for example when a Studio plugin calls an external API from the browser. off sends none. Text.
- **`SEPARE_OAUTH_DCR`**: Dynamic client registration for MCP clients and `separe login` that sign in with OAuth. 0 turns it off; `separe login` then needs a token. `1` or `0`. Default: `1`.
- **`SEPARE_FIREWALL_SHARED`**: sqlite shares firewall counters and bans between several server processes on one data directory. Text. Default: `memory`. See [Firewall](../self-hosting/firewall.md).
- **`SEPARE_FIREWALL_LISTS_URL`**: Where the firewall downloads its bot, crawler and network lists from (a mirror for servers without access to GitHub). Text. See [Firewall](../self-hosting/firewall.md).

### Limits

- **`SEPARE_MAX_BODY_MB`**: The largest request body other than uploads and archive imports (JSON, CSV), in megabytes. Larger bodies get 413 `payload_too_large`, also without a Content-Length. Number. Default: `32`.
- **`SEPARE_MAX_IMAGE_MB`**: The largest image upload, in megabytes. Larger uploads get 413 `too_large`. Number. Default: `25`.
- **`SEPARE_MAX_FILE_MB`**: The largest file upload and URL import, in megabytes. Larger ones get 413 `too_large`. Number. Default: `200`.
- **`SEPARE_MAX_IMPORT_MB`**: The largest import archive, in megabytes. Larger ones get 413 `too_large`. Number. Default: `2048`.
- **`SEPARE_MAX_EXPANDED_MB`**: The most an archive or a snapshot object may expand to while it is read, in megabytes. It protects against gzip bombs. Number. Default: `16384`.
- **`SEPARE_QUERY_BUDGET`**: The work one GROQ query may do (expressions evaluated plus documents scanned or produced) before it fails with 422 `query_too_expensive`. 0 is unlimited. Number. Default: `20000000`.
- **`SEPARE_QUERY_MAX_RESULT_MB`**: The largest query result (its estimated JSON size), in megabytes. Number. Default: `256`.
- **`SEPARE_QUERY_CACHE_MAX_MB`**: Memory for cached query results, in megabytes, counted as twice the serialized size of each result. 0 turns the query cache off for every project; a project turns its own off in `settings.cache`. Number. Default: `64`. See [The query result cache](../self-hosting/performance-and-caching.md#the-query-result-cache).
- **`SEPARE_LIVE_MAX_CONNECTIONS`**: The most open live connections (listen, live events) at once. Anonymous readers share at most 90% of them. Number. Default: `2000`.
- **`SEPARE_LIVE_MAX_PER_CLIENT`**: The most open live connections of one client: a token, a user, or an anonymous address (IPv6 by /64). Waiting MCP `wait_for_changes` calls and open MCP subscriptions count too. Beyond it, 429 `too_many_connections`. Number. Default: `20`.

### Backups

- **`SEPARE_BACKUP_DIR`**: Where server backups are written (archives go to its server folder). Unset: backups in the data directory. It is on the server's disk, so add an off-server target too. Text. See [Server backups: targets](../self-hosting/server-backups.md#targets).
- **`SEPARE_BACKUP_ROOTS`**: Absolute directories a local backup target may write to (separated by commas or colons). Project admins may use the folder of their project below a root; instance admins any folder below a root. Unset: only instance admins add local targets. The data directory is never allowed. List, separated by commas or spaces. See [Backup targets](backup-targets.md).
- **`SEPARE_BACKUP_PASSPHRASE`**: The passphrase that encrypts server backups, and decrypts them in `separe-server backup server verify` and restore. It overrides the one saved in Server admin › Backups. Keep a copy apart from the server: a restore needs it. Secret. See [Encryption and the secret key](../self-hosting/server-backups.md#encryption-and-the-secret-key).
- **`SEPARE_TARGET_ENV_ALLOW`**: The variables a backup target may read with `env:NAME` (a trailing * matches a prefix, such as `AWS_*`). Unset: every variable but Separe's own keys, secrets, tokens and passwords, which are never readable. List, separated by commas or spaces.

<!-- env-table:end -->

### When to set SEPARE_PUBLIC_URL

The server's address is a setting: **Server admin › Site address**, the setup wizard, `separe-server instance address set` or `PUT /v1/instance/site-address` (agents: `call_api`) ([Site address](../self-hosting/site-address.md)). `SEPARE_PUBLIC_URL` pins it in the environment instead. Choose by who owns the domain and the certificate:

- **The install script, or Docker with the bundled Caddy:** leave it unset. Separe gets the certificate itself, and you set the domain in the wizard or in Server admin › Site address.
- **A hosting platform that owns the domain and the certificate** (Coolify, Dokploy, Fly.io, Render, Railway, …): set it to the `https://` address you gave the platform. The wizard then shows the address as locked. To move, change the domain on the platform and the variable, and deploy again.
- **Your own reverse proxy** (nginx, Caddy, a load balancer): either works. `separe init` writes it to `.env` when you give it a domain. Remove it to manage the address in the Studio instead.
- **On your computer:** `http://localhost:<port>`. `separe init` writes it with the port it picked. A local value is never stored as the setting.

Set the address before the first upload, because asset documents store absolute URLs ([Changing the public or media URL](#changing-the-public-or-media-url)).

What the address does, set either way:

- It is the base of asset `url` fields (unless `SEPARE_MEDIA_URL` is set), invite and reset links, OAuth metadata and the MCP connect snippet.
- When it is `https://`, the session cookie is `Secure`, and the server sends `Strict-Transport-Security` for one year.
- A loopback address (`localhost`, `127.0.0.1`) turns on local defaults: outbound requests may reach private addresses, and email goes to the dev inbox until a transport is set.

While `SEPARE_PUBLIC_URL` is set, it wins over the setting, and changes in the Studio are refused with `409 site_address_locked`. The first start with a public value stores it as the setting, so removing the variable later keeps the address and unlocks it ([Locked by SEPARE_PUBLIC_URL](../self-hosting/site-address.md#locked-by-separe_public_url)).

### Changing the public or media URL

Asset documents store an absolute `url`, computed at upload time. A change of the site address in Server admin › Site address rewrites them by itself. When `SEPARE_PUBLIC_URL` or `SEPARE_MEDIA_URL` changes in `.env`, recompute the stored URLs:

```bash
npx separe-server api POST media/rewrite-urls
```

Over HTTP it is `POST /v1/projects/:projectId/media/rewrite-urls` (MCP `call_api`). The old URLs keep working on the CMS address.

The SDK image builder uses `baseUrl`, the client's `mediaUrl` or the asset's `url`, else `apiHost`.

### Settings that are not variables

The server reads no variable for these. They are set in the Studio, over the API or with the MCP tools.

- **Email transport and sender**: Server admin › Email (`PATCH /v1/instance/email` in a Studio session; Studio only for agents). See [Email](../self-hosting/email.md).
- **Organization email transports**: whether organizations may send through their own transport. Server admin › Email › Organizations (`PATCH /v1/instance/email` with `{ "organizations": false }`, section `email`). See [Email: organizations](../self-hosting/email.md#turning-organization-email-off).
- **The address search of map fields**: the public OpenStreetMap Nominatim, another Nominatim-compatible search, or off. Server admin › Site address › Address search (`PATCH /v1/instance/geocode`, section `geocode`). A self-hosted geocoder on a private address works only with `SEPARE_ALLOW_PRIVATE_NETWORK=1`. See [Maps: address search](../guides/maps.md#address-search).
- **Search engines**: whether images, thumbnails and share cards may be indexed (default: yes). The administration is never indexed and public files are always `noindex`. Server admin › Site address › Search engines (`PATCH /v1/instance/search-engines`, section `searchEngines`). See [Security: Search engines](../self-hosting/security.md#search-engines).
- **The LLM (provider, model, keys, prices)**: Server admin › AI (`PATCH /v1/instance/ai`, section `ai`). See [AI](../guides/ai.md).
- **Session lifetimes**: Server admin › Sign-in methods › Sessions (`PATCH /v1/instance/sessions`, section `sessions`).
- **Client details** (areas, IP mode, retention; the cap of every organization and project): Server admin › Client details (`PATCH /v1/instance/client-details`, section `clientDetails`). See [Client details](../guides/client-details.md).
- **Modules and plugins**: Server admin › Modules & plugins (`PATCH /v1/instance/modules`, `PATCH /v1/instance/plugins`), then the organization and the project. On the server itself: `separe-server instance on|off <module>`. See [Modules](../self-hosting/modules.md).
- **The base domain of project hosts**: Server admin › Site address (`separe-server instance base-domain`, `PUT /v1/instance/site-address/base-domain`). See [Project hosts](../self-hosting/project-hosts.md).
- **The probe of Check from outside**: Server admin › Site address › Check from outside (`PUT /v1/instance/site-address/reach-probe`). Default `https://separe.dev/api/reach/`, empty turns it off. See [Site address: Check from outside](../self-hosting/site-address.md#check-from-outside).
- **HTTP caching and the query cache of a project**: `settings.cache` of the project (`maxAge`, `sMaxAge`, `staleWhileRevalidate`, `query`, `ttl`). See [Performance and caching](../self-hosting/performance-and-caching.md).
- **The Meta token for Instagram and Facebook embeds**: Settings › Media › Embeds and maps of a project, or the default for every project in Server admin › Site address › Social embeds (`PATCH /v1/instance/embed/settings`).
- **Rate limits of tokens**: the limit of each token, set when it is created or edited.

Fixed values, not variables or settings:

- Invitations and agent approval requests are valid for 7 days.
- A connection created through OAuth gets 120 requests per minute unless it has its own limit. A token without a limit is unlimited.
- AI actions: 30 per minute per person or credential. AI assistant messages: 20 per minute per person.
- Live streams are pinged every 25 seconds.
- Signed URLs of private assets in API responses are valid for one hour.
- 20 safety snapshots are kept per project and target.
- `Strict-Transport-Security` is sent for one year when the site address is https.
- Account emails stay in the email log for 30 days.

### Plugins

Two first-party plugins have a switch for demos and tests. The plugin reads it, not the server.

- **`SEPARE_AI_ASSETS_MOCK`**: the [AI Assets](../extending/ai-assets.md#testing-and-demos-the-mock-provider) `mock` provider makes deterministic images, with no network and no cost.
- **`SEPARE_SEO_INSIGHTS_MOCK`**: the [SEO insights](../guides/seo-insights.md#demos-and-tests-without-google) key `mock` answers with made-up, stable search data for the project's own pages.

### Command line

These are read by the CLI, not by the server process.

- **`SEPARE_ENV_FILE`**: the file the CLI reads before a command starts. A path, or `none` to read no file. Variables already in the environment win.
  - `separe-server` reads `./.env`, for every command except `init`.
  - The `separe` client CLI reads `./.env.local` and then `./.env`.
  - This variable replaces both with one file.

  See [The .env file](../self-hosting/install-and-configure.md#the-env-file).
- **`SEPARE_CLIENT_ONLY`**: by default, the `separe` command of the `separe` package hands every command to `separe-server` where `@separecms/server` is installed. With `1`, it runs its own client commands ([CLI: running the CLI](cli.md#running-the-cli)).
- **`SEPARE_URL`**: the default `--url` for:
  - the website commands: `separe schema`, `deploy`, `pull`, `typegen`, `graphql`, `documents`, `media`, `cors`, `api` and `doctor --url`;
  - the data commands of the client CLI: `dataset`, `backup`, `migration rename-field`, and `demo website`;
  - the server of `separe login`, `logout`, `whoami` and `agents`.

  `api.url` in `separe.config.*` comes first ([CLI: target order](cli.md#remote-and-local-targets)).
- **`SEPARE_PROJECT_ID`**: the default `--project` for the same commands, after `projectId` in `separe.config.*`.
- **`SEPARE_TOKEN`**: the token of the `separe` CLI and of websites. The server does not read it.
  - In the CLI, it is the default `--token` for remote commands: `schema`, `deploy`, `pull`, `media`, `documents`, `cors`, `api` and the data commands. It is also the fallback of `SEPARE_READ_TOKEN`.
  - The CLI tries it after the variable named by `api.tokenEnv` in `separe.config.*`, and before a stored `separe login` ([CLI: target order](cli.md#remote-and-local-targets)).
- **`SEPARE_READ_TOKEN`**: the default `--token` for remote `separe typegen`, `graphql schema`, `pull routes`, `pull firewall` and `doctor --url`. Tried before `SEPARE_TOKEN`.
- **`SEPARE_DATASET`**: the default `--dataset` (`production`) for `separe documents`, `media`, `deploy` and `doctor --url`.
- **`SEPARE_CONFIG_DIR`**: where `separe login` keeps `credentials.json`, with mode `0600` in a `0700` folder. The default is `$XDG_CONFIG_HOME/separe`, else `~/.config/separe`, and `%APPDATA%\separe` on Windows ([CLI: login](cli/login-and-agents.md#login)).
- **`SEPARE_MCP_URL`**: the MCP endpoint (default `http://localhost:4400/mcp`). Read by the Separe plugin for Claude Code, Cursor and Codex, not by the server ([Ecosystem: the plugin](../getting-started/ecosystem.md#the-separe-plugin)).

### Docker

These are read by Docker Compose (`docker-compose.yml`) and Caddy (`deploy/Caddyfile`). See [Deployment: Docker](../self-hosting/deployment.md#docker).

Inside the container, Compose fixes `SEPARE_HOST=0.0.0.0`, `SEPARE_PORT=4400` and `SEPARE_DATA_DIR=/data`, whatever `.env` says, and runs the container as `1000:1000`. It defaults `SEPARE_TRUSTED_PROXIES` to `private`: Caddy reaches Separe over the Compose network.

- **`SEPARE_HOST_PORT`**: the host port Compose publishes on `127.0.0.1` (default `4400`). In `docker-compose.yml`, also the one `separe init --with docker` writes. Read by Compose.
- **`SEPARE_IMAGE`**: the image the `separe` service runs and `docker compose build` tags (default `separe:local`). Set it to an image in your own registry (`<registry>/separe:<version>`) and start with `--no-build`. Or set it to an older tag to roll back. Read by Compose.
- **The `tls` profile** (Caddy) gets certificates on demand for the names Separe approves: the site address, the previous one during its redirect period, a new one during a change, and the media hosts. No host name is configured here ([Site address: How certificates work](../self-hosting/site-address.md#how-certificates-work)).
- **`SEPARE_ACME_EMAIL`**: for Let's Encrypt and ZeroSSL (Caddy's fallback CA) in the `tls` profile. Certificate problem notices go there. Unset, Caddy registers without an email. Read by Caddy.
- **`SEPARE_ACME_CA`**: Caddy's `acme_ca`, for test installs: `https://acme-staging-v02.api.letsencrypt.org/directory` (the install script's `--staging`). Browsers do not trust staging certificates. Separe reads it too, and then accepts a staging certificate when it changes the site address. Read by Caddy and Separe.
- **`SEPARE_IP_CERTIFICATE`**: an IPv4 address, such as `203.0.113.7`. Caddy gets a Let's Encrypt certificate for it with the 6-day `shortlived` profile and serves it to clients that send no name (`default_sni`), so `https://<ip>/admin/` works without a domain. The install script writes it when you install without a domain. Read by Caddy and Separe. With [`docker-compose.host-tls.yml`](../self-hosting/deployment.md#ipv6-ip-certificates-host-networking) (Linux) it lists the IPv4 and the IPv6 address, such as `"203.0.113.7, [2001:db8::7]"`, and each gets its own certificate without `default_sni`. Without the overlay it takes one IPv4 address.
- **`SEPARE_SERVER_IPS`**: the server's public addresses, IPv6 in brackets, such as `"203.0.113.7 [2001:db8::7]"`. The site address check compares DNS records with them and names a wrong `A` or a stale `AAAA` record. The install script writes it. Read by Separe.
- **`SEPARE_POSTGRES_PASSWORD`**: for `--profile storage`, or `separe init --with postgres,docker`, which generates it and keeps it when `--force` rewrites `.env`. Required with the `storage` profile: there is no default, and Postgres refuses to start without it. Read by Compose.
- **`SEPARE_S3_ROOT_PASSWORD`**: for `--profile storage`. Required with that profile: there is no default, and the S3 server refuses to start without it. Read by Compose. Put the same value into `SEPARE_S3_URL`:

  ```bash
  SEPARE_S3_URL=s3+http://separe:<password>@s3:9000/separe?createBucket=1
  ```

### Tests and benchmarks

- **`SEPARE_BENCH_PG`**: a Postgres URL for `npm run bench` (same as `--pg`), `bench/statements.ts` and `bench/live-release.ts`. The scenarios run on Postgres. Each server run gets a fresh database copied from a template of the generated dataset. See [Performance: running the benchmarks](benchmarks.md#running-the-benchmarks).
- **`SEPARE_BENCH_DB_LATENCY_MS`**: adds this many milliseconds to every Postgres round trip, in the connection's worker thread. It measures how a managed database 0.5 to 2 ms away behaves against a local one. Never in production.
- **`SEPARE_TEST_EMAIL_API_URL`**: test only, for a local mock. Sends every API email provider's requests to this base URL. It covers the server and projects. Projects cannot choose an API endpoint themselves.

## Project settings

Every project has a settings object. Change it in the Studio under **Settings › General**, or over the API with the `admin` permission:

```bash
# Read
curl "$SEPARE/v1/projects/$PROJECT" -H "Authorization: Bearer $ADMIN_TOKEN"

# Change
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "history": { "days": 30 }, "preview": { "secret": null } } }'
```

Settings **deep-merge**, so send only the keys you change:

- Nested objects merge key by key. `{ "settings": { "cache": { "maxAge": 120 } } }` keeps `cache.staleWhileRevalidate`.
- An explicit `null` clears a key at any depth. `{ "settings": { "preview": { "secret": null } } }` removes the preview secret, and `{ "settings": { "cache": null } }` removes the cache settings.
- `defaultDataset` and `i18n` cannot be cleared (`400 bad_request`).
- Arrays replace. To change one language or site, send the whole `i18n.languages` or `sites` array.
- `i18n` is saved the way `PATCH /v1/projects/:id/i18n` saves it (the same checks; `"force": true` in the body confirms removing a language in use or a URL conflict). That route also has a dry run.
- `locales`, `defaultLocale` and `fallbacks` are not settings (`422 invalid_settings`): languages, the default and the fallback chains are `i18n.languages`, `i18n.defaultLanguage` and `i18n.fallbacks`.

### Setting the preview URL

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d @- <<JSON
{ "settings": { "preview": {
  "url": "https://www.example.com/api/draft-mode/enable?redirect={path}",
  "secret": "$(openssl rand -hex 32)"
} } }
JSON
```

Use a long random preview secret, and set the same value as `SEPARE_PREVIEW_SECRET` on the website. The secret also signs [live content](../guides/live-content.md#verified-revalidation) events, so the website's revalidation server action can check them.

### Settings keys

| Key | Type | Default |
|---|---|---|
| `sites` | array of sites | unset |
| `defaultDataset` | string | `"production"` |
| `preview` | `{ url?, secret?, origins? }` | unset |
| `cache` | object | unset |
| `exposeSchema` | boolean | `false` |
| `media` | object | see [Media settings](#media-settings) |
| `analytics` | object | unset |
| `firewall` | object | `{ mode: "off" }` |
| `timeZone` | string | unset |
| `activity` | object | unset |
| `map` | object | unset |
| `content` | `{ pinned? }` | unset |
| `members` | `{ showEmails? }` | unset |
| `dashboard` | `{ sections, updatedAt, updatedBy }` | unset |
| `history` | object | unset |
| `i18n` | object | always present (English only) |
| `redirects` | `{ auto?, autoStatus? }` | unset |
| `modules` | `{ [module]: boolean }` | unset |
| `plugins` | `{ [plugin]: { enabled?, options? } }` | unset |
| `schemaOwner` | `"code"` or `"live"` | `"code"` |
| `ai` | object | AI off |
| `forms` | object | unset |
| `clientDetails` | `{ forms?, security?, ip?, retentionDays? }` | unset |

- **`sites`**: websites served from this project's content, each `{ id, name, url, previewUrl?, i18n? }`. A site's `i18n` narrows the project's languages (`languages`, `defaultLanguage`) and overrides URL settings (`routing`, `frontPage`). Manage them with `PUT /v1/projects/:id/sites` or **Settings › Websites**. See [Multisite](../guides/multisite.md).
- **`defaultDataset`**: the dataset MCP tools, `llms.txt` and the Studio use when none is given. It cannot be deleted.
- **`preview`**: the site's draft-mode route.
  - The Studio's **Preview** menu and **Presentation** open `url`, with `{path}`, `{id}`, `{type}`, `{slug}`, `{lang}` and `{site}` filled in.
  - They POST a short-lived token signed with `secret`.
  - A site's own `previewUrl` takes precedence.
  - `origins`: more origins the Presentation tool may frame ([Visual editing: security](../guides/visual-editing.md#security)).
- **`cache`**: caching for this project. Invalid values return `400 invalid_cache_settings`. See [Performance and caching](../self-hosting/performance-and-caching.md#configuration).
  - `query`: boolean, the in-process result cache. Default `true`.
  - `ttl`: seconds, the longest life of a cached result. Default 300; a higher value is read as 300.
  - `maxAge`, `sMaxAge`, `staleWhileRevalidate`: seconds, the `Cache-Control` of public responses.
  - `purge`: CDN purge on publish, plus `scope: "dataset"` or `scope: "tags"`. Secret values must be `env:NAME` references. One of:

    ```json
    { "provider": "generic", "url": "…", "headers": { } }
    { "provider": "cloudflare", "zoneId": "…", "apiToken": "env:CF_TOKEN" }
    { "provider": "fastly", "serviceId": "…", "apiToken": "env:FASTLY_TOKEN" }
    ```

- **`exposeSchema`**: when `true`, `/p/:projectId/v1/llms.txt`, `/schema.json` and the [GraphQL schema](http-api/querying.md#graphql) are readable without a token. In the Studio: **Settings › API › Connections › Public API description**.
- **`media`**: media settings (**Settings › Media**). Invalid values return `400 invalid_media_settings`.
- **`analytics`**: [analytics](../self-hosting/analytics.md) settings. Invalid values return `400 invalid_analytics_settings`. `PATCH …/analytics/settings` merges single keys.
  - `enabled`: default `true`.
  - `sampleRate`: 0–1, the share of requests written to the request log. Default `1`.
  - `retentionDays`: the request log, 1–90. Default `7`.
  - `logParams`: store GROQ parameter values. Default `false`.
  - `logReads`: write reads (GET and GROQ queries) to the request log. Default `true`.
  - `logAgents`: write agents' requests (MCP) to the request log. Default `true`.
  - `retentionDays` and `logParams` stay within the instance's [logging limits](../guides/activity.md#limits) (`400 logging_limit_exceeded`).
  - Client IPs follow the project's [client details](../guides/client-details.md#the-ip-address) setting `ip`; `ip` here is refused.
  - `slowQueryMs`: default `200`.
  - `alerts`: up to 20 rules, 10 addresses and 5 webhooks ([Alerts](../self-hosting/analytics.md#alerts)):

    ```text
    { rules: [{ id, metric: error_rate | p95 | server_errors, threshold, windowMinutes?, minRequests?,
                cooldownMinutes?, group?, dataset?, label?, enabled? }],
      email: [addresses], webhooks: [webhook ids] }
    ```

- **`firewall`**: firewall and bot protection: `mode` (`off`, `monitor` or `enforce`), `presets`, `rules` and `autoBan`. See [Firewall](../self-hosting/firewall.md).
  - Readable only with `firewall:write` or `analytics:read`.
  - Validated like `PATCH /v1/projects/:id/firewall`, including the self-lockout check.
  - Stored apart from the other settings, so long rule sets never slow down requests. Not part of project exports or deploys.
- **`timeZone`**: the project's IANA time zone, such as `Europe/Bratislava`. The Studio sets it to the browser's time zone when it creates a project, and `separe init` sets it too. It is the display default for dates and schedules. Invalid names return `400 invalid_time_zone`.
- **House rules for agents** are not a setting: they are [instructions](../guides/ai-instructions.md), which every AI surface and MCP agent gets. A `PATCH` with `settings.agentInstructions` answers `400 bad_request`, with a hint to `POST /v1/projects/:id/ai/instructions`.
- **`activity`**: [activity log](../guides/activity.md) retention. Invalid values return `400 invalid_activity_settings`.
  - `retentionDays`: days events stay in the database, 7–3650, default `90`. Older ones move to monthly archive files.
  - `archiveMonths`: months archive files are kept, default `60`. `0` keeps them forever.
  - `archiveEnabled`: default `true`. `false` deletes older events instead of archiving them.
  - `categories`: the categories recorded, default all (`null`). `security` and `access` are always recorded.
  - `agentReads`: record agents' MCP read calls as `mcp.read` events, default `false`.
  - Values above the instance's [logging limits](../guides/activity.md#limits) return `400 logging_limit_exceeded`.
  - Also `PATCH /v1/projects/:id/activity/settings`. The organization and instance settings are `PATCH /v1/organizations/:oid/activity/settings` and `PATCH /v1/instance/activity/settings` (with `ip` for instance events).
- **`map`**: the map style of map fields in the Studio (**Settings › Media › Embeds and maps**): `style`, `apiKey`, `attribution` and `origins`. `style` is a MapLibre style URL, where `{key}` is replaced with `apiKey`. Unset, maps use OpenFreeMap. Invalid values return `400 invalid_map_settings`. See [Maps](../guides/maps.md#change-the-map-style).
- **`content`**: `pinned` is a list of up to 10 document type names, shown at the top of Content for everyone, in that order ([Pinned types](../guides/structure.md#pinned-types)). A name the schema does not have is ignored. Invalid values return `400 invalid_content_settings`.
- **`members`**: `showEmails: true` shows the members' emails to every member signed in to the Studio (**Settings › Members › Member emails**). Unset, emails are for project admins and roles that may publish ([Who sees whom](../guides/access-control.md#a-projects-members)). Agents never get them, and only a person changes the setting: agents get `403 studio_only`. Invalid values return `400 invalid_member_settings`.
- **`clientDetails`**: what [client details](../guides/client-details.md) records for the project: `forms` and `security` (`false` turns an area off; the server turns it on), `ip` (`"truncated"`, `"hashed"` or `"none"`) and `retentionDays` (1–3650), within the server's cap. Changed only with `PATCH /v1/projects/:id/client-details` or **Settings › Client details** (`PATCH /v1/projects/:id` refuses it); invalid values return `400 invalid_client_details`.
- **`dashboard`**: the project dashboard a project admin arranged: `{ "sections": [{ "key", "title"?, "widgets": [{ "key", "widget", "width", "title"?, "settings"? }] }], "updatedAt", "updatedBy" }`. Unset, the project shows the built-in dashboard. It has its own routes (`PUT` and `DELETE /v1/dashboards/project/<project>/definition`); `PATCH /v1/projects/<project>` refuses it with a hint to them. A settings file, an archive or a snapshot carries it, checked for its shape. See [HTTP API › Dashboards](http-api/organizations.md#the-project-dashboards-definition) and [Dashboards](../guides/dashboards.md#arrange-the-project-dashboard).
- **`history`**: revision retention and history grouping. Invalid values return `400 invalid_history_settings`. See [History and restore](../guides/drafts-and-publishing.md#revision-retention).
  - `retention`, `days` and `keepLast` change only on **Settings › Data retention** or `PATCH /v1/projects/:id/retention` (`history`, `historyKeepLast`). `PATCH /v1/projects/:id` accepts the values in effect and refuses others with a hint.
  - `retention`: boolean, the daily clean-up. Default `true`.
  - `days`: keep every revision newer than this, 1–36500. Default `90`.
  - `keepLast`: always keep the newest N revisions per document. Default `50`.
  - `groupWindowMinutes`: the history grouping window, 0–1440. Default `10`. `0` turns grouping off.
- **`i18n`**: the only place a project's languages are stored, with its URL settings. Also `PATCH /v1/projects/:id/i18n` or **Settings › Languages & URLs**. See [Localization](../guides/localization.md#locales-and-fallbacks) and [URLs and routing](../guides/urls-and-routing.md).
  - `languages`: the project's languages, for localized fields and document-level translations. Each is `{ id, title, tag?, nativeName?, prefix?, dir?, flag?, enabled? }`; `id` and `title` are enough.
  - `defaultLanguage`: the language `required` rules apply to, and the last fallback of `separe::locale()`.
  - `fallbacks`: chains tried before the default language, for example `{ "cs": ["de"] }`. Used by `separe::locale()` and `separe::translation()`.
  - `routing`, `permalinks`, `frontPage`, `pathnames`: the URL strategy, the URL patterns of types, the front page and localized app routes.
- **`redirects`**: the redirect manager. Also `PATCH /v1/projects/:id/redirect-settings`. See [Redirect manager](../guides/urls-and-routing.md#redirect-manager).
  - `auto: true` adds a managed redirect when a published URL changes. Default off.
  - `autoStatus`: `301` or `308`. Default `308`.
- **`modules`**: `false` turns an [optional module](../self-hosting/modules.md#turn-modules-on-or-off) that the instance and organization enable off for this project. `true` or `null` turns it back on.
- **`plugins`**: per-project plugin switches and options, validated like the plugin's settings pages (`PUT /v1/projects/:id/plugins/:name/settings/:page`). Secret options are stored apart and never returned. See [Plugins](../extending/plugins.md#3-enable-and-configure-it-per-project).
- **`schemaOwner`**: who owns the schema and the Structure. Read only here: `PATCH` answers `400 bad_request`. Change it with `PUT /v1/projects/:id/schema/owner` (`separe api PUT schema/owner`), `separe schema deploy --takeover` or MCP `set_schema_owner`. See [Owner: code or live](../guides/content-modeling/deploying.md#owner-code-or-live).
- **`ai`**: AI governance for the project. Read only here: `PATCH` answers `400 bad_request`. Change it with `PATCH /v1/projects/:id/ai` (MCP `update_settings`, section `ai`). See [Server AI: Projects](../guides/ai/projects.md#projects). Its keys:
  - `enabled`;
  - `models`: model entries `{ provider, model, … }` or `null`;
  - `budget`: `{ limitUsd, period }`;
  - `roles`;
  - `knowledge`: `sources`;
  - `logRetentionDays`;
  - `privateMedia`.

  The assistant's name and switch are its [agent](../guides/ai-assistant.md#the-assistant-agent), how it answers is a [persona](../guides/ai-assistant.md#personas), and house rules and AI context are [instructions](../guides/ai-instructions.md).
- **`forms`**: operational settings per form type: notifications, origins, retention, captcha, statuses, rate limit and redirects. Read only here: `PATCH` answers `400 bad_request`. Change them with `PATCH /v1/projects/:id/forms/:type` (MCP `update_form`). See [Form settings](../guides/forms.md#form-settings).

### Media settings

`settings.media` is edited in **Settings › Media**, with `PATCH /v1/projects/:projectId` (deep merge, `null` clears a key) or with MCP `update_settings`, section `project`. Every key is optional. The defaults apply when it is unset. See [Images and media: Media settings](../guides/images-and-media.md#media-settings).

| Key | Type | Default |
|---|---|---|
| `media.delivery.optimize` | boolean | `true` |
| `media.delivery.maxDimension` | integer 256–8192 | `2560` |
| `media.delivery.quality` | integer 1–100 | `80` |
| `media.upload.resize` | boolean | `true` |
| `media.upload.maxDimension` | integer 1024–10000 | `4096` |
| `media.metadata` | `"strip"`, `"keepCredit"` or `"keep"` | `"strip"` |
| `media.creditFromMetadata` | boolean | `true` |
| `media.maxImageMb`, `media.maxFileMb` | integer (MB) | unset |
| `media.altText` | `"optional"`, `"warn"` or `"required"` | `"warn"` |
| `media.inlinePdf` | boolean | `false` |
| `media.presets` | object of named presets | `{}` |
| `media.transforms.mode` | `"any"` or `"presets"` | `"any"` |
| `media.transforms.widths` | 1–64 integers 1–5000 | the width ladder |
| `media.warm.enabled` | boolean | `true` |
| `media.warm.maxWidth` | integer 256–5000 | `3840` |
| `media.warm.qualities` | up to 4 integers 1–100 | `[]` |
| `media.warm.aspectRatios` | up to 4 `"W:H"` strings | `[]` |

- **`media.delivery.optimize`**: plain image URLs (no transform parameters) serve an optimized rendition: AVIF or WebP by `Accept`, capped, never enlarged. With `false`, they serve the stored file. `?original=1` always does.
- **`media.delivery.maxDimension`**: the long edge of that rendition, in pixels.
- **`media.delivery.quality`**: its quality.
- **`media.upload.resize`**: store raster uploads whose long edge is above `upload.maxDimension` downscaled.
  - The format stays the same. JPEG and WebP use quality 90, AVIF 70, and PNG stays lossless. Orientation is applied.
  - Smaller images, animations, GIF and SVG are stored untouched.
- **`media.upload.maxDimension`**: that limit, in pixels.
- **`media.metadata`**: what stays in uploaded originals. See [Photo metadata](../guides/images-and-media/other-files-and-privacy.md#photo-metadata).
  - `strip`: nothing private. GPS, serial numbers, names, XMP and IPTC are removed. Orientation and colour profile stay.
  - `keepCredit`: also the creator and copyright.
  - `keep`: the whole file, byte for byte.
- **`media.creditFromMetadata`**: fill an uploaded image's empty `creditLine`, `license` and `description` from its creator, credit, copyright and caption tags. Never alt text.
- **`media.maxImageMb`**, **`media.maxFileMb`**: the upload limits of this project, capped by `SEPARE_MAX_IMAGE_MB` and `SEPARE_MAX_FILE_MB`. Larger uploads get `413 too_large`, with a hint that names the setting.
- **`media.altText`**: what happens to images in documents without alt text. Alt text is the image's own, or inherited from the asset in the document's language with fallbacks, as `separe::imageAlt` resolves it.
  - `optional`: no issue.
  - `warn`: a validation warning.
  - `required`: an error that blocks publishing (validation code `alt_text_missing`).
  - An image whose schema `alt` is `required` always gets that error.
- **`media.inlinePdf`**: show PDFs inline when opened from other sites. When off, they download. The Studio always shows them.
- **`media.presets`**: named transforms that image URLs ask for with `?preset=<name>`. See [Named presets](../guides/images-and-media/images.md#named-presets).
  - Each value is image parameters as a query string, for example `"card": "w=800&h=450&fit=crop&auto=format"`. An object such as `{ "w": 800, "fit": "crop" }` is stored as that string.
  - Names use `a-z`, `0-9`, `-` and `_`, up to 40 characters. At most 50 presets.
  - `null` removes one preset (the settings deep-merge).
- **`media.transforms.mode`**: which parameters public requests may use.
  - `any`: every parameter.
  - `presets`: requests without `content:read` on the dataset may use only `preset`, plus `w`. That covers visitors, the media host and signed URLs. Other parameters are `403 image_presets_only`.
  - The Studio and tokens keep every parameter. The plain URL, `?original=1` and `?dl` work in both modes.
- **`media.transforms.widths`**: the widths a public preset URL may ask for with `w`, rounded up to the next one. The default is the [width ladder](../guides/images-and-media/delivery.md#the-width-ladder) (next/image's `deviceSizes` and `imageSizes`): 16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048 and 3840.
- **`media.warm.enabled`**: make the image sizes websites ask for when an image is uploaded or a document that uses it is published, in the background ([Sizes before the first visitor](../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)). `POST …/assets/:dataset/warm` works either way.
- **`media.warm.maxWidth`**: the widest ladder width made ahead, in pixels.
- **`media.warm.qualities`**: other `quality` values the site's images use besides 75 (for example Next.js `images.qualities`). Each adds the ladder again in that quality ([What your site adds](../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
- **`media.warm.aspectRatios`**: the shapes the site crops to with width, height and `fit('crop')`, as `"2:1"` (width:height of its URLs). Each adds the ladder in that shape, cut around the hotspot.

## Data directory layout

The server keeps everything under `SEPARE_DATA_DIR` (`./data` by default, `/data` in the Docker image).

- **`separe.db`** (with `-wal` and `-shm`): the main database. Users, projects, tokens, schema, documents, revisions and settings.
- **`analytics.db`** (with `-wal` and `-shm`): the request log, rollups and query statistics, unless they are [in Postgres](../self-hosting/analytics.md#keep-the-analytics-in-postgres).
- **`firewall-shared.db`** (with `-wal` and `-shm`): rate limits and bans shared by the server's processes.
- **`secret.key`**: the generated secret key, when `SEPARE_SECRET_KEY` is unset.
- **`blobs/<projectId>/images/<sha1>-<w>x<h>.<ext>`**: original images, content-addressed.
- **`blobs/<projectId>/files/<sha1>.<ext>`**: original files.
- **`blobs/<projectId>/thumbs/`**: PDF and video previews.
- **`blobs/private/<projectId>/<file>`**: private files (form uploads, private documents, comment attachments), served only through signed URLs.
- **`archive/activity/`**: activity events past their retention, one compressed file per scope and month.
- **`snapshots/<projectId>/`**: project snapshots on the built-in local target.
- **`backups/server/`**: server backups on the built-in disk target.
- **`upgrades/<time>-<from>-to-<to>/separe.db`**: the database copy `separe upgrade` made.
- **`upgrades/last.json`**: what `separe upgrade --rollback` needs.
- **`cache/images/<xx>/<sha256>.<fm>`**: transformed images.
- **`cache/blobs/<xx>/<sha256>.<ext>`**: with S3 media, recently used originals.
- **`cache/plugins/<plugin>/<projectId>/`**: plugin caches.
- **`cache/update-check.json`**: the last update check.

**What to back up:**

- **Always:** `separe.db` with its `-wal` and `-shm` files, and `blobs/`. Together they are the complete content of the instance. How: [Back up while the server runs](../self-hosting/deployment.md#back-up-while-the-server-runs).
- **Apart from the data:** `secret.key`. It encrypts stored credentials and 2FA secrets, and signs URLs. Better, set `SEPARE_SECRET_KEY` and delete the file ([The secret key](../self-hosting/install-and-configure.md#the-secret-key)).
- **Yours or a backup target's:** `archive/activity/` (the only copy apart from the project backup targets), `snapshots/` and `backups/server/` (copy them off the server, or use a remote target).
- **Optional:** `analytics.db`. Deleting it loses analytics only.
- **Never:** `firewall-shared.db`, `upgrades/` (delete old copies once an upgrade is good) and `cache/` (rebuilt on demand).

**Which files exist:**

- With `SEPARE_DATABASE_URL`, the database lives in Postgres and `separe.db` is not created.
- With `SEPARE_S3_URL`, the originals live in the bucket, under the same keys as `blobs/`. `cache/blobs/` is sized with `?cacheMb=` on the URL (default 1024 MB).
- `firewall-shared.db` exists only with `SEPARE_FIREWALL_SHARED=sqlite`. `secret.key` exists only without `SEPARE_SECRET_KEY`.
- `SEPARE_BACKUP_DIR` moves `backups/`. `SEPARE_IMAGE_CACHE_MB` caps `cache/images/`.
- A restore adds `pre-restore-<time>/` with the files it replaced, and `restore-pending.json` while a restore from the Studio waits for the restart ([Restore](../self-hosting/server-backups.md#restore)).
- With Postgres, S3 and `SEPARE_SECRET_KEY`, a fresh data directory is enough to run the instance: only analytics, the activity archive and the caches stay on the local disk.
- **Server admin › Database & storage** shows the size of each of these entries, the database files and every table ([Database statistics](../self-hosting/database.md)).

## Next.js example variables

The [Next.js example](../../examples/next-site) and the [Next.js guide](../guides/frameworks/nextjs.md) use these variables. They are read by your site, not by the Separe server.

| Variable | Used for |
|---|---|
| `SEPARE_URL` | `apiHost` of the client, e.g. `https://cms.example.com`. |
| `SEPARE_PROJECT_ID` | Project id. |
| `SEPARE_DATASET` | Dataset, usually `production`. |
| `SEPARE_READ_TOKEN` | Server-only token with `content:read`, used in draft mode. |
| `SEPARE_BROWSER_TOKEN` | Token with only `content:read` that `defineLive()` sends to the browser in draft mode. |
| `SEPARE_LIVE_TAG_PREFIX` | Cache tag prefix the `<SepareLive/>` server action accepts. |
| `SEPARE_LIVE_SECRET` | The project's preview secret, for the `<SepareLive/>` server action. |
| `SEPARE_FORMS_TOKEN` | Server-only **write-only** token that forwards form submissions. |
| `SEPARE_SCHEMA_TOKEN` | Token with `schema:write` for `schema diff` and `schema deploy`. Never commit it. |
| `SEPARE_WEBHOOK_SECRET` | Secret of the revalidation webhook. |
| `SEPARE_PREVIEW_SECRET` | Must match the project's `preview.secret`. |

- **`SEPARE_BROWSER_TOKEN`**: lets draft edits refresh the preview ([Live content](../guides/frameworks/nextjs.md#live-content)).
- **`SEPARE_LIVE_TAG_PREFIX`**: the default accepts tags of the form `separe:<projectId>…`. Set it when `defineLive({ tagPrefix })` uses another prefix.
- **`SEPARE_LIVE_SECRET`**: with it, the server action expires only cache tags proven by signed live events ([Live content](../guides/live-content.md#verified-revalidation)). It defaults to `SEPARE_PREVIEW_SECRET`. `off` turns the check off.
- **`SEPARE_FORMS_TOKEN`**: holds `content:create` for your form types. It can add submissions and never read them. The form snippets of Submissions, `create_form` and `POST /v1/projects/:id/forms` use it ([Forms](../guides/forms.md#two-ways-to-submit)).
- **`SEPARE_SCHEMA_TOKEN`**: the example's `separe.config.ts` names it in `api.tokenEnv`, so the schema commands read it instead of `SEPARE_TOKEN`, the CLI's default ([CLI: target order](cli.md#target-order)).
- **`SEPARE_WEBHOOK_SECRET`**: `separe/next/revalidate` reads it by default.
- **`SEPARE_PREVIEW_SECRET`**: draft mode checks tokens with it. The live server action uses it too, unless `SEPARE_LIVE_SECRET` is set.
