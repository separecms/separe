---
updated: 2026-12-24
---

# Deployment

Run a Separe instance in production: the environment, a process manager, a reverse proxy with TLS, persistent storage, CDN caching, backups and upgrades. Read it before you put Separe on a public server.

Other pages:

- **One command on a fresh server:** the [Install script](install-script.md) sets up Docker, Separe and Caddy with HTTPS on Ubuntu or Debian (on another Linux, with the Docker installed there), and upgrades them when you run it again. On your own computer it runs Separe on `http://localhost` ([On your computer](install-script.md#on-your-computer)).
- **One command next to your web server:** on a server whose Caddy or nginx already serves other sites, the install script with `--behind-proxy` runs Separe on `127.0.0.1` and prints the block for that web server ([On a server that already runs a web server](install-script.md#on-a-server-that-already-runs-a-web-server)).
- **Step-by-step guides per provider:** [Server providers](providers/README.md) walks through Hetzner Cloud, DigitalOcean, Vultr, Akamai Cloud (Linode), AWS Lightsail, OVHcloud and Scaleway. They go from creating the server to email, backups to their object storage and upgrades.
- **On a hosting platform:** [Hosting platforms](platforms/README.md) compares Coolify, Dokploy, Easypanel, CapRover, Fly.io, Render, Railway and DigitalOcean App Platform, and has a guide for each. They build the image (or run one you build) and put their own proxy with TLS in front.
- **Running locally:** [Run Separe locally](local.md) covers npm and Docker Desktop on your computer, and moving the content to a server afterwards.

**On this page**

- [Architecture of a deployment](#architecture-of-a-deployment)
- [Server requirements](#server-requirements)
- [Install and build](#install-and-build)
- [Environment](#environment)
- [Run as a service](#run-as-a-service)
- [Reverse proxy and TLS](#reverse-proxy-and-tls)
- [CDN in front of the API](#cdn-in-front-of-the-api)
- [Persistence and backups](#persistence-and-backups)
- [Postgres and S3](#postgres-and-s3)
- [First start](#first-start)
- [Upgrading](#upgrading)
- [Docker](#docker)
- [Scaling](#scaling)
- [Production checklist](#production-checklist)

## Architecture of a deployment

```mermaid
flowchart LR
  B[Browsers / editors] -->|HTTPS| P[Reverse proxy<br/>Caddy or nginx]
  S[Website<br/>Next.js] -->|HTTPS| C[CDN, optional]
  C --> P
  A[AI agents<br/>MCP clients] -->|HTTPS /mcp| P
  P -->|HTTP 127.0.0.1:4400| T[Separe<br/>Node 24]
  T --> D[(data directory<br/>separe.db, blobs, cache)]
  T -->|signed webhooks| S
```

One Node process serves the Studio (`/admin`), the APIs (`/v1`, `/p`), the asset CDN (`/images`, `/files`) and MCP (`/mcp`), on one port.

## Server requirements

- Linux (or macOS) with **Node.js 24+**.
- 512 MB RAM is enough to start; about 1 GB is comfortable. The content of every dataset is held in memory, and image transforms use `sharp` ([Capacity guidance](performance-and-caching.md#capacity-guidance)).
- A persistent disk for `SEPARE_DATA_DIR`.
- Outbound HTTPS, if you use webhooks, URL imports or AI actions.

## Install and build

Create the server directory and configure it in one step:

```bash
npm create separe /opt/separe -- --server --public-url https://cms.example.com --with systemd,caddy
cd /opt/separe
```

`npm create separe` installs `@separecms/server` into `/opt/separe` and runs [`separe-server init`](install-and-configure.md#separe-init). init writes `.env`, and with `--with systemd,caddy`, a systemd unit and a Caddyfile like the ones below.

The package contains the server compiled to JavaScript and the built Studio, so nothing is built on the server.

Without the wizard, install the package in the directory and write the environment by hand ([Environment](#environment)):

```bash
npm install @separecms/server
```

To use [Share images](../guides/share-images.md), add its renderer next to the server:

```bash
npm install satori@0.67.1
```

**A checkout of the repository** runs as well. It is meant for contributors. In the unit below, use `src/cli.ts serve` in place of `node_modules/@separecms/server/src/cli.js serve`.

```bash
git clone https://github.com/separecms/separe.git /opt/separe
cd /opt/separe
npm ci --omit=dev
npm --prefix plugins/seo install   # the Share images renderer
npm run build:admin
```

## Environment

```bash
# /etc/separe.env
SEPARE_PORT=4400
SEPARE_HOST=127.0.0.1                     # only the reverse proxy talks to Node
SEPARE_PUBLIC_URL=https://cms.example.com # set before the first upload
SEPARE_DATA_DIR=/var/lib/separe
SEPARE_TRUSTED_PROXIES=loopback          # trust X-Forwarded-* from the proxy on this machine
SEPARE_SECRET_KEY=…                       # keep it stable
# Optional
# SEPARE_MAX_IMAGE_MB=25
# SEPARE_MAX_FILE_MB=200
# SEPARE_SETUP_TOKEN=…                    # scripted installs only
# SEPARE_CONFIG=/etc/separe/separe.config.mjs   # plugins; see Plugins
```

Generate the secret key and the setup token as in [Manual setup](install-and-configure.md#manual-setup). Keep the file readable only by root:

```bash
chmod 600 /etc/separe.env
```

**The secret key.** `SEPARE_SECRET_KEY` encrypts secrets at rest and signs URLs. The secrets are two-factor secrets, webhook signing secrets, and backup-target, email, automation and plugin credentials ([The secret key](install-and-configure.md#the-secret-key)).

- Without it, the server generates `secret.key` in the data directory on the first start. A backup of the data directory then holds the key next to the data. Set the variable in production instead.
- Generate it once and never change it. Secrets sealed with an old key can no longer be read.

All variables: [Configuration reference](../reference/configuration.md).

## Run as a service

<a id="systemd"></a>

1. Write a systemd unit:

   ```ini
   # /etc/systemd/system/separe.service
   [Unit]
   Description=Separe CMS
   After=network.target

   [Service]
   Type=simple
   User=separe
   WorkingDirectory=/opt/separe
   EnvironmentFile=/etc/separe.env
   # Restart=on-failure starts Separe again after a restore from the Studio exits with code 75.
   Environment=SEPARE_SUPERVISED=systemd
   ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning node_modules/@separecms/server/src/cli.js serve
   Restart=on-failure
   NoNewPrivileges=true
   ProtectSystem=strict
   ReadWritePaths=/var/lib/separe

   [Install]
   WantedBy=multi-user.target
   ```

2. Create the user and the data directory, and start the service:

   ```bash
   sudo useradd --system --home /var/lib/separe separe
   sudo install -d -o separe -g separe /var/lib/separe
   sudo systemctl enable --now separe
   ```

3. Follow the log. The first-run setup token appears here.

   ```bash
   journalctl -u separe -f
   ```

The server shuts down cleanly on `SIGTERM`. Use `GET /healthz` (`{"ok":true,…}`) for health checks.

## Reverse proxy and TLS

The blocks below are for Separe installed by hand on the server. For Separe in Docker behind the web server of the server, the install script prints the same blocks for your domain and port: [Install script: On a server that already runs a web server](install-script.md#on-a-server-that-already-runs-a-web-server).

### Caddy

Caddy obtains and renews certificates automatically, redirects HTTP to HTTPS, and offers TLS 1.2 and 1.3 only. The Docker setup uses the same configuration, `deploy/Caddyfile` ([HTTPS with Caddy](#https-with-caddy)).

```caddy
cms.example.com {
  encode zstd gzip
  request_body {
    max_size 256MB
  }
  reverse_proxy 127.0.0.1:4400 {
    flush_interval -1
  }
}
```

### nginx

```nginx
server {
  listen 80;
  server_name cms.example.com;
  return 301 https://$host$request_uri;
}

server {
  listen 443 ssl;
  http2 on;
  server_name cms.example.com;
  ssl_certificate     /etc/letsencrypt/live/cms.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/cms.example.com/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;

  client_max_body_size 256m;          # SEPARE_MAX_FILE_MB plus headroom

  location / {
    proxy_pass http://127.0.0.1:4400;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;   # overwrite, do not append
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;              # live events (Server-Sent Events) pass at once
    proxy_read_timeout 1h;            # long requests (up to 300 s) and open streams
  }
}
```

### What the proxy needs

- **`X-Forwarded-For`.** Set the proxy to **overwrite** it with the real client address (nginx: `$remote_addr`; Caddy does it by default), or to append it (`$proxy_add_x_forwarded_for`). Separe uses the right-most entry for login throttling, rate limits and the audit log.
- **Body size.** Allow request bodies at least as large as your upload limits. Separe refuses other bodies above `SEPARE_MAX_BODY_MB` (default 32 MB) itself, also chunked ones. So the proxy limit only needs to cover uploads and archive imports: 256 MB covers uploads up to `SEPARE_MAX_FILE_MB` (default 200), and archive imports go up to `SEPARE_MAX_IMPORT_MB` (default 2048). The blocks the install script prints with `--behind-proxy` allow 2 GB.
- **Read timeout.** Some requests take long: MCP tools, synchronous imports and AI transcription take up to 300 seconds. Keep the proxy's read timeout well above that; one hour (nginx: `proxy_read_timeout 1h`) also keeps the live streams open. Caddy has no read timeout by default.
- **Request headers.** Separe accepts up to 64 KB. Node's default is 16 KB, and a larger request gets HTTP 431. Proxies keep their own limit (nginx `large_client_header_buffers`, 4 × 8 KB by default). That is enough, unless other apps on the same domain set large cookies.
- **The site address** must be the `https://` URL that clients use: set it in the setup wizard, or pin it with `SEPARE_PUBLIC_URL` ([When to set SEPARE_PUBLIC_URL](../reference/configuration.md#when-to-set-separe_public_url)).
- **Live streams.** [Live content](../guides/live-content.md) streams (`/p/*/v1/data/live/*`) are long-lived Server-Sent Events responses.
  - Separe sends `X-Accel-Buffering: no` and `Cache-Control: no-transform`. So nginx passes events through unbuffered, and Caddy does not compress them.
  - Keep `proxy_read_timeout` above the ping interval of 25 seconds (the one hour above does).
  - On a CDN, set the path to bypass caching.
- **Project hosts**: with a base domain, the proxy also serves `*.<base domain>` and passes the `Host` header on. See [Project hosts](project-hosts.md#certificates).
- **No `Strict-Transport-Security` header in the proxy.** Separe sends one (`max-age=31536000`) when the site address is `https://`, and two headers are ambiguous.

## CDN in front of the API

Anonymous published queries and document reads are cacheable. By default they have `Cache-Control: public, max-age=60, s-maxage=60, stale-while-revalidate=600`, strong ETags, and `Cache-Tag` and `Surrogate-Key` headers. Asset URLs are immutable (`max-age=31536000, immutable`). So a CDN in front of `cms.example.com` can serve most website traffic.

1. **Cache the API** (`GET /p/*/v1/data/query/*` and `/p/*/v1/data/doc/*`) according to the origin's `Cache-Control`.
2. **Bypass the cache** for requests with an `Authorization` or `Cookie` header. Separe marks those responses `private, no-store`, and sends `Vary: Authorization, Cookie`.
3. **Cache `/images/*` and `/files/*` for a year.** Include the `Accept` header in the cache key for plain image URLs and `auto=format` URLs. Plain image URLs are served as AVIF or WebP by [optimized delivery](performance-and-caching.md#image-delivery-without-a-cdn), and Separe sends `Vary: Accept`. Files of private datasets are served only with signed URLs and `Cache-Control: private`.
4. **Set the lifetimes** per project in `settings.cache` (`maxAge`, `sMaxAge`, `staleWhileRevalidate`).
5. **Let Separe purge the CDN on publish** with `settings.cache.purge`: Cloudflare, Fastly or a generic webhook.

[Performance and caching](performance-and-caching.md#cdn-setup) has the full setup, with Cloudflare and Fastly examples and measured capacity numbers.

For Next.js sites, Next's own data cache plus webhook revalidation usually makes a CDN in front of the query API unnecessary.

**Media on its own host.** Like Sanity's `cdn.sanity.io`, Separe can put asset URLs on a separate host. See [Media CDN](performance-and-caching.md#media-cdn).

1. Set `SEPARE_MEDIA_URL=https://cdn.example.com`.
2. Point a pull CDN (Cloudflare, Bunny, CloudFront) at the server for that host.
3. Add the host to the reverse proxy next to the CMS host. If the CDN uses an origin name of its own, add that name instead, and list it in `SEPARE_MEDIA_HOSTS`.
4. Rewrite the URLs of assets uploaded before:

   ```bash
   npx separe api POST media/rewrite-urls
   ```

That host serves only `/images/`, `/files/` and `/thumbs/`, never the Studio or the API, and sets no cookies.

## Country database

Separe can name the country of a client address. It uses the country in:

- country rules of the [firewall](firewall.md#geoip) (the CMS layer reads only the database),
- the **Location** row of [account emails](../reference/emails.md#details),
- [client details](../guides/client-details.md).

The country comes from a trusted proxy's geo header first (Cloudflare `cf-ipcountry`, Vercel `x-vercel-ip-country`, CloudFront `cloudfront-viewer-country`, `x-country-code`; [`SEPARE_TRUSTED_PROXIES`](security.md#trusted-proxies) must trust the proxy). Without one, Separe looks the address up in a local database, `SEPARE_GEOIP_DB`. Without either, no country is shown.

`SEPARE_GEOIP_DB` takes a country (or city) database in MaxMind format (`.mmdb`):

- **DB-IP Lite Country** (free, no account, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). A new file comes out every month.
- **MaxMind GeoLite2 Country** (free, with a MaxMind account) or GeoIP2 Country or City.

Separe reads the file once at start. It makes no network calls and never downloads or updates the file: you replace it.

### Add DB-IP Lite with Docker Compose

1. Download this month's file on the server and unpack it (replace `YYYY-MM`, for example `2026-12`):

   ```bash
   curl -fLO https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz
   gunzip dbip-country-lite-YYYY-MM.mmdb.gz
   ```

2. Copy it into the data volume:

   ```bash
   docker compose exec -T separe mkdir -p /data/geoip
   docker cp dbip-country-lite-YYYY-MM.mmdb \
     "$(docker compose ps -q separe)":/data/geoip/dbip-country-lite.mmdb
   ```

3. Add the path to `.env`:

   ```bash
   SEPARE_GEOIP_DB=/data/geoip/dbip-country-lite.mmdb
   ```

4. Restart Separe:

   ```bash
   docker compose up -d separe
   ```

5. Check it. The `geoip` line names the database and its age:

   ```bash
   docker compose exec separe separe-server doctor --only geoip
   ```

The file is about 8 MB. It lives in the `separe-data` volume, so server backups and volume backups include it.

**Every month:** repeat steps 1 and 2 with the new file, then step 4. Doctor warns when the file is more than two months old.

**Without Docker:** put the file anywhere the server can read, set `SEPARE_GEOIP_DB` to its path in the environment file, and restart the service.

### Attribution

DB-IP Lite is licensed under CC BY 4.0: where you show its data to the public, credit it with a link to [db-ip.com](https://db-ip.com), for example "IP geolocation by DB-IP".

Separe shows countries only to signed-in people: the Studio, account emails, the API and agents. It does not add the credit anywhere. If your website or a public page shows countries that come from Separe (a visitor map, a public analytics page), add the credit there. GeoLite2 has its own license terms; read them before you use it.

## Persistence and backups

Everything lives in `SEPARE_DATA_DIR`. Put it on a persistent disk. The complete layout, with what to back up: [Data directory layout](../reference/configuration.md#data-directory-layout).

On SQLite with local media, `separe.db` (with `-wal` and `-shm`) and `blobs/` are the content. Keep `secret.key` apart, or set `SEPARE_SECRET_KEY`.

### Back up while the server runs

The simplest way is [server backups](server-backups.md): choose a frequency in **Server admin › Backups › Settings**. It copies every database, the media, the settings and (encrypted) the secret key on a schedule, to the server disk and off-server targets, and restores from the Studio.

By hand, take a consistent copy of the database, and copy the blobs:

```bash
sqlite3 /var/lib/separe/separe.db ".backup '/backups/separe-$(date +%F).db'"
rsync -a /var/lib/separe/blobs/ /backups/blobs/
```

Blobs are immutable and named by hash, so incremental copies (rsync, restic, object storage sync) are cheap.

To restore, stop the server, put `separe.db` and `blobs/` back, and start it.

### Snapshots on top

A copy of `separe.db` and `blobs/` is the complete backup: users, tokens, revision history and all projects. Add [snapshots](backups-and-migration.md#3-snapshots) for off-site, per-project content backups.

- They hold the documents, assets, schema and settings of one project. They do not hold users, tokens or history.
- They are incremental, and run on a schedule with retention.
- They can be stored on remote targets: S3-compatible storage, SFTP (such as a Hetzner Storage Box), FTP/FTPS, rclone remotes (such as WebDAV, SMB or Azure Blob), or another Separe instance.

See [Backups and migration](backups-and-migration.md) and [Backup targets](../reference/backup-targets.md).

## Postgres and S3

SQLite and local files are the defaults. To keep the data in a managed Postgres database, and the media in an S3-compatible bucket (AWS S3, Cloudflare R2, Hetzner Object Storage, MinIO):

1. Set both URLs:

   ```bash
   SEPARE_DATABASE_URL=postgres://separe:…@db.internal:5432/separe
   SEPARE_S3_URL=s3://ACCESS_KEY:SECRET@fsn1.your-objectstorage.com/separe-media
   ```

2. For a source install, add the driver. The Docker image has it.

   ```bash
   npm i pg
   ```

3. Move an existing instance with `separe-server instance move` ([Moving an existing instance](storage.md#moving-an-existing-instance)).

[Storage](storage.md) covers the settings, the providers, the migration, what stays on the local disk, and backups.

**With Docker**, you do not need a managed service: the `storage` profile starts Postgres 17 and an S3-compatible server next to Separe ([Postgres and S3 in Compose](#postgres-and-s3-in-compose)).

**Backups.** With Postgres, back up the database with your provider or `pg_dump`, instead of copying `separe.db`. With S3, turn on bucket versioning instead of copying `blobs/`.

**Security in short** (details in [Storage: hardening](storage.md#hardening-postgres-and-s3)):

- A dedicated Postgres role that owns only Separe's schema (no superuser), with `SEPARE_DATABASE_SCHEMA` set.
- `sslmode=verify-full` in the URL when the database is not on the same private network. The database port is reachable only from the server.
- A private bucket, and a key limited to that bucket (get, put, delete, list), over `https://`, with versioning on.
- The Postgres timeouts (`statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` on `SEPARE_DATABASE_URL`) keep their defaults, or get lower.

## First start

1. Start the service, and read the one-time setup token right away. Until the first admin exists, anyone who has the token can create one. The token is in the log, or in `.env` when [`separe init`](install-and-configure.md#separe-init) wrote it.

   ```bash
   journalctl -u separe            # Docker: docker compose logs separe
   ```

2. Check the setup ([Doctor checks](install-and-configure.md#doctor-checks)):

   ```bash
   npx separe-server doctor
   ```

3. Open `https://cms.example.com/admin/`, enter the token, and create the first admin and project.
4. Connect the website under **Settings › Websites**: its CORS origin, the draft preview URL and a read token. Then add the revalidation webhook under **Settings › API › Webhooks**. See the [Next.js guide](../guides/frameworks/nextjs.md#checklist-for-production).
5. Configure email in **Server admin › Email** (or copy invite links by hand), and invite editors under **Settings › Members**. See [Email](email.md#server-email) and [Access control](../guides/access-control.md).

## Upgrading

Upgrade one release line at a time, and read the changelog span first.

- **Before 1.0, a new minor** (0.30 → 0.31) adds features and may change behaviour. A change that needs something from you is listed under **Breaking** in the changelog, and the release's detailed notes start with **Upgrade notes**: what to change and in which order. Read them before you upgrade.
- **Patches** (0.31.0 → 0.31.1) only fix.
- **Your data stays.** Every release upgrades the database of the release before it ([Database migrations](#database-migrations)).
- **Database migrations run automatically** when the new version starts, each in its own transaction. They are not reversible, so every upgrade starts with a backup.
- **Websites update the client** to the same minor version. `npx separe doctor` warns when the two differ.

  ```bash
  npm install separe@<version>
  ```

### Database migrations

A release changes the schema with migrations: numbered SQL files that the server applies when it starts. They are append-only, so a database made by one release upgrades to every later one, and keeps its content, users, tokens and settings. Each release is tested on that: a database of the previous release, filled with the demo, is upgraded and compared with a fresh install, on SQLite and on Postgres.

**Before the upgrade, see what will run.** The command is read-only and works while the server runs:

```bash
npx separe-server database status
```

It lists the migrations the database has applied, and the ones the new version will apply on its next start. Run it with the new version: the running one knows only its own migrations, so it always says "Up to date".

In Docker, the new version is the new image. `docker compose exec` runs the old one, so build the new image first and run the command in a one-off container of it, next to the running server:

```bash
docker compose build separe
docker compose run --rm --no-deps separe database status
```

The one-off container opens the database read-only and migrates nothing. Do this between steps 3 and 4 of [Upgrading and rolling back](#upgrading-and-rolling-back), after you tagged the running image as `separe:previous`. The [install script](install-script.md#upgrade) builds and starts the new version in one run, so there this check is for after the upgrade, with its [host command](install-script.md#the-host-command):

```bash
sudo separe-server database status
```

After an upgrade across a squash, it says "Up to date: the baseline of <version>", and the server's log has one line that it stamped the database of the earlier release to that baseline.

**Back up first.** Migrations cannot be undone.

- [`separe-server upgrade`](#upgrade-an-npm-install) and the [install script](install-script.md#upgrade) back up the databases before they change anything, and stop when the backup fails.
- A git checkout or a Docker install upgraded by hand needs its own backup: see [Upgrade a git checkout](#upgrade-a-git-checkout) and [Upgrading and rolling back](#upgrading-and-rolling-back).

**On the first start of the new version:**

- The server applies each pending migration in its own transaction, then starts.
- When a migration fails, it is rolled back, and the server does not start. The log shows `migration_failed`, the migration and a hint. The migrations before it stay applied. Fix the cause, such as disk space or permissions, and start again. Or restore the backup and run the previous version.
- When the database records migrations this version does not know, the server does not start either (`database_schema_unknown`). The database was made by a newer release, so upgrade instead of downgrading.
- Several processes on one database (a second server during a deploy, a CLI command) wait for each other, also on a new database or a new Postgres schema. A migration never runs twice.
- `analytics.db` and `firewall-shared.db` are upgraded the same way when the server first opens them. Their rows are kept. So are [analytics in Postgres](analytics.md#keep-the-analytics-in-postgres); the server does not wait for that database.

**After the start**, check the result:

```bash
npx separe-server doctor --only migrations
```

What the `migrations` check says:

- **Warning before the restart**: "Restart the server to apply N migration(s)", with their names. The new files are on disk, and the server applies them when it starts. Server admin › Health shows the same warning while the old process still runs, and Server admin › Database & storage names the pending files.
- **Failure** only when the server would refuse the database: it records migrations this version does not know (a newer release made it), or its schema does not match the baseline or the squash record (`database_schema_unknown`).
- **A migration that fails at start** stops the server. It shows in the log (`migration_failed`), not in Health.

**A database not made by a release is refused:** the server does not start (`database_schema_unknown`) and changes nothing. `separe-server database status` and `doctor` report it before you start.

**A database older than 0.140.0** is refused the same way. Start Separe 0.250.0 on it once, then upgrade to this version.

**Postgres versions:** Separe needs Postgres 14 or newer ([Storage](storage.md)). The schema checks were compared on Postgres 14, 15, 16, 17 and 18 and give the same result on each. Objects of extensions, such as `pg_trgm` in the `public` schema, are not part of the comparison.

A release may fold the migrations into a new baseline (a squash). Upgrades keep working across one: the server recognizes a database made before it, applies what it lacks, and records the new baseline, with no data lost. When its schema matches nothing the release knows, the server refuses to start and changes nothing.

### Learning about new releases

The server checks for new releases at most once a day (once an hour while it runs a version newer than the last answer knows, as right after an upgrade):

- **Studio:** instance admins see a quiet dot on **Server admin**. **Server admin › Updates** lists the newer versions with their highlights, a security flag, the release notes link, and the exact steps for this installation (npm, git checkout or Docker). For an [install script](install-script.md#upgrade) install on a server, that is `sudo separe-server upgrade --version v<version>` with its [host command](install-script.md#the-host-command), or the script's `curl` line while the command is missing. **Check now** checks again, at most once a minute. Editors never see it.
- **Agents and scripts:** [`GET /v1/instance/updates`](../reference/http-api/operations.md#instance-updates) (`?refresh=1` checks now) and the MCP tool [`get_instance_status { part: "updates" }`](../reference/mcp-tools/instance.md#instance-status), for instance admins only.
- **`separe-server doctor`:** the `version` check warns when a newer release exists, and names the command.
- **Update from the Studio:** a Docker server install by the install script can add the [updater](updater.md). Instance admins then select **Update to x.y.z** in Server admin › Updates. Agents cannot start an update. Installs with npm, git or your own Docker setup keep the command.
- **Email:** when a newer release has security fixes, every instance admin gets one email about it, once per release ([Security release](../reference/emails.md#security-release); each admin can turn it off in Account › Notifications, kind `server.security`).
- **Off:** `SEPARE_UPDATE_CHECK=0` turns the check off, with no request at all. `SEPARE_UPDATE_URL` points it at another source with the registry's document shape, such as a mirror or a test server ([Configuration](../reference/configuration.md#server)).

What the check sends:

- One anonymous `GET` to the npm registry for `@separecms/server` (its versions, dist-tags and deprecations), with a five-second timeout.
- The request carries no instance id, no version, no cookies and no other data. Nothing is reported anywhere (no telemetry).
- Only when a newer version exists does the server also read the GitHub releases of `separecms/separe`, for the release notes. These give the highlights, and whether the span has **Security** entries.

The result is cached in memory and in `<SEPARE_DATA_DIR>/cache/update-check.json`. The check runs:

- when an instance admin opens the Studio;
- when an agent reads `get_instance_status { part: "updates" }`;
- in `separe-server doctor`;
- from the server's hourly notices job, which reads the cached result and asks the registry only when it is older than a day.

So a server makes at most one request a day. `SEPARE_UPDATE_CHECK=0` turns the check and the security email off.

When the registry answers `404`, the check reports "no update source" quietly (status `unavailable`), never as an error.

### Upgrade an npm install

1. Look at the plan: the changelog span, the backup, the install and the migrations. It changes nothing.

   ```bash
   cd /opt/separe
   npx separe-server upgrade --dry-run
   ```

2. Upgrade. It asks first. Pass `--yes` in scripts.

   ```bash
   npx separe-server upgrade
   ```

3. Restart the server, and check it:

   ```bash
   sudo systemctl restart separe
   npx separe-server doctor
   ```

   Or let the upgrade restart the unit:

   ```bash
   npx separe-server upgrade --yes --restart separe
   ```

Run it as a user who may write the install directory and the data directory (with the unit above: `sudo`). It needs the server's environment. The `.env` in the directory is read automatically. With `/etc/separe.env`, load it first:

```bash
set -a; . /etc/separe.env; set +a
```

[`separe-server upgrade`](../reference/cli/server.md#upgrade) finds the install directory, the one with `node_modules/@separecms/server` (`--dir` sets another). It takes the latest version from the update check (`--to <version>` picks one). Then it:

1. prints the changelog span between the installed and the new version, with its highlights and the **Security** entries;
2. backs up the databases with a [server backup](server-backups.md) archive (**Before upgrade** in Server admin › Backups), on the backup targets and encrypted when encryption is on, with a copy on this machine for the rollback. When the archive fails, it is a copy in `<SEPARE_DATA_DIR>/upgrades/<time>-<from>-to-<to>/`: on SQLite an online copy of `separe.db`, checked with `PRAGMA quick_check`; on Postgres `pg_dump --format=custom`, which needs the PostgreSQL client tools. When the backup fails, it stops and changes nothing;
3. runs `npm install --save-exact @separecms/server@<version>` in the install directory;
4. verifies that the new version is installed and loads (`separe-server --version`), and says what its next start does with the database (see [What the migrations line says](#what-the-migrations-line-says));
5. tells you to restart the server, or restarts a systemd unit with `--restart <unit>` (only when you ask).

Media blobs are not copied, because they are immutable and an upgrade does not touch them. `--json` prints the plan and the result for agents.

`--to` also takes the path of a package tarball. A `separe-<version>.tgz` next to it is installed with it, because the server depends on it. The changelog and the migrations then come from the tarball itself, so `--dry-run` shows them before anything is installed.

```bash
npx separe-server upgrade --to ./separe-server-<version>.tgz
```

#### What the migrations line says

The plan and the result end with one line about the database. It comes from the same status as `separe-server database status`, against the new version's migration files:

- **Runs N migrations:** the next start applies them, and names them.
- **Stamps the database to the squashed baseline of a version:** the new version folded its migrations into a new baseline ([squash](#database-migrations)). The next start records that baseline, after it runs any squashed migration the database still lacks, with no data lost. The line names those, and then the migrations after the squash.
- **No migrations to run:** the database is up to date for the new version.
- **Will refuse to start on it (`database_schema_unknown`):** the database records migrations the new version does not know, or its schema does not match the squash record. Do not start the new version on it. Roll back, then run `separe-server database status` for the details:

  ```bash
  npx separe-server upgrade --rollback --yes
  ```

Without a tarball, the plan cannot read the new version's files before it installs them. The result after the install has the line.

`--json` has the same facts:

- `plan.database` carries `state` (`current`, `pending`, `unknown`, `empty`, or `null` when not known yet), `pending`, `stamps` and `unknown`.
- `result.migrations` carries `state`, `stamps`, `unknown` and the line as `summary`. The pending names are in `result.pending`.

The full shape is in the [CLI reference](../reference/cli/server.md#upgrade).

### Roll back an npm install

```bash
sudo systemctl stop separe
npx separe-server upgrade --rollback --dry-run
npx separe-server upgrade --rollback --yes
sudo systemctl start separe
```

`--rollback` undoes the last upgrade recorded in `<SEPARE_DATA_DIR>/upgrades/last.json`. It puts the pre-upgrade backup back, and reinstalls the previous version. When that version is not on npm, `--to` gives a tarball.

- **It is destructive.** Every change made since the upgrade (content, users, tokens, settings) is lost. The database it replaces is kept next to the backup.
- It refuses while a server answers on `SEPARE_PORT`.
- A server backup archive is restored with the server's own restore, Postgres included. The replaced files are kept in `<data>/pre-restore-<time>/`. An encrypted archive needs the passphrase: the stored one, `SEPARE_BACKUP_PASSPHRASE` or `--passphrase-file`.
- A `pg_dump` copy (the module was off) is not restored by the command: it prints the `pg_restore` command to run.
- Starting an old version on a database that newer migrations changed is not supported. So restore before you start.

### Upgrade a git checkout

```bash
cd /opt/separe
# Back up first (Postgres: pg_dump)
sqlite3 /var/lib/separe/separe.db ".backup '/var/lib/separe/separe.db.before-<version>'"
git fetch --tags
git checkout v<version>
npm ci --omit=dev
npm run build:admin
sudo systemctl restart separe
```

`separe-server upgrade` does not modify a checkout. It prints these steps with your paths and version.

Docker installs follow [Upgrading and rolling back](#upgrading-and-rolling-back). The command prints those steps too.

### Why the Studio does not upgrade the server

The Studio shows what is new and the commands, but it never installs anything.

Updating from the web would mean that the server process can rewrite its own code and dependencies. Any flaw that lets a request reach that path (a stolen admin session, a CSRF or SSRF bug, a malicious plugin) would become code execution with the server's rights. And a failed install would leave the site down, with no one at a terminal.

So the code stays read-only for the running server:

- the systemd unit above makes `/opt/separe` read-only for the service with `ProtectSystem=strict`;
- the Docker image runs with a read-only root filesystem.

Upgrades are a host operation: `separe-server upgrade`, run by a person or an agent with shell access, with a backup and a rollback.

## Docker

The repository ships a multi-stage `Dockerfile`, a `docker-compose.yml`, a Caddy configuration (`deploy/Caddyfile`) and an `.env.example`.

No image is published to a registry. Build it from a checkout of the repository, with one of:

```bash
docker compose build             # or pass --build to docker compose up
docker build -t separe .
```

The build compiles and packs the npm packages with `scripts/pack.mjs`, and installs `@separecms/server` from them. So the image runs exactly what `npm install @separecms/server` gives.

To run the image on a hosting platform instead of your own Docker host, read [Hosting platforms](platforms/README.md).

You need **Docker Engine 28 or newer** and **Docker Compose 2.24 or newer**. Older engines could let hosts on the same network segment reach ports published on `127.0.0.1`.

The image:

- is based on `node:24.22.2-bookworm-slim` (Debian, glibc), pinned to an exact release. To pin a digest as well, build with `--build-arg NODE_IMAGE=node:<tag>@sha256:<digest>`;
- installs `sharp` with the prebuilt libvips for its platform (amd64 or arm64). The build fails if `sharp` cannot load;
- contains only `/app/node_modules`:
  - `@separecms/server`: the server as JavaScript, the built Studio, the docs, the agent skills, and the first-party and example plugins;
  - `separe`, their production dependencies, the Postgres driver `pg` and the share card renderer `satori` ([Share images](../guides/share-images.md#install-the-renderer));
  - no repository sources, no dev dependencies, no build tools, and no npm, npx, corepack or yarn;
- builds with any builder: BuildKit, Docker's legacy builder and kaniko. It uses no `RUN --mount` and no `# syntax=` line, so platforms that build the `Dockerfile` themselves can build it;
- runs the server as the unprivileged `node` user (uid 1000). `/data` belongs to it with mode `0700`, and everything else belongs to root;
- starts as root, and switches to `node` before any other code runs (`SEPARE_RUN_AS=1000:1000`). When `/data` belongs to someone else, such as a volume a platform mounts as `root`, it first gives `/data` and everything in it to `node`. Commands run with `docker exec` as root switch too;
- starts as `node` right away with `--user 1000:1000`. Then it needs no capabilities, and `/data` must already belong to uid 1000. Compose does this;
- works with a read-only root filesystem. The font cache is built into the image, and writes go to `/data` and `/tmp`;
- sets `SEPARE_HOST=0.0.0.0` and `SEPARE_DATA_DIR=/data`;
- listens on `PORT` when a platform sets it, else on `4400`. `SEPARE_PORT` beats `PORT`, which beats `4400`. `EXPOSE` says `4400`;
- declares no volume. Mount one at `/data`: Compose mounts `separe-data`, and each platform guide attaches its own. Without one, the data lives in the container's writable layer and is gone with the container;
- has a `HEALTHCHECK` on `GET /healthz`, and shuts down cleanly on `SIGTERM` (`docker stop`);
- uses the server CLI as its entrypoint (`node /app/node_modules/@separecms/server/src/cli.js`). The default command is `serve`. Any other command (`demo`, `dataset export`, `backup create`, `users create`, …) can be passed instead. Inside a running container, `separe-server` (and `separe`, which hands over to it) are on the `PATH`.

The build context is an allowlist (`.dockerignore`). `data/`, `.env` files, `.git`, tests and anything else not needed never reach the Docker daemon. `scripts/check-docker-context.mjs` checks the image, Compose and Caddy settings described here on every change.

### Docker Compose

1. Get the repository at its latest release, and the example `.env`. Set the address before the first upload, in the setup wizard or in `.env` ([When to set SEPARE_PUBLIC_URL](../reference/configuration.md#when-to-set-separe_public_url)).

   ```bash
   git clone https://github.com/separecms/separe.git /opt/separe     # or any directory
   cd /opt/separe
   git checkout "$(git tag --sort=-v:refname | head -1)"
   cp .env.example .env
   chmod 600 .env
   ```

2. Add a secret key. In production, keep a copy of this value apart from the backups.

   ```bash
   echo "SEPARE_SECRET_KEY=$(openssl rand -base64 32)" >> .env
   ```

3. Build from source and start. The server listens on `127.0.0.1:4400`.

   ```bash
   docker compose up -d --build
   docker compose ps                 # separe "healthy"
   ```

4. Read the first-run setup token:

   ```bash
   docker compose logs separe
   ```

On a public server, set the variables from [HTTPS with Caddy](#https-with-caddy) in `.env` before the first start. Then start with the `tls` profile instead, so the setup token and the first admin are created on the `https://` address:

```bash
docker compose --profile tls up -d --build
```

**The volume.** Content, users and uploads live in the named volume `separe-data`. It is mounted at `/data`, and `docker volume ls` calls it `separe_separe-data`. [Data directory layout](../reference/configuration.md#data-directory-layout) has its layout. `docker compose down` keeps the volumes. `docker compose down -v` deletes them, with all content and the certificates.

**The secret key.** Without `SEPARE_SECRET_KEY`, the server generates `/data/secret.key` inside the volume on the first start, and says so in the log. A backup of the volume then holds the key next to the data it protects ([Environment](#environment)). For production, set it in `.env` before the first start, as above.

To move a generated key into `.env` later:

1. Copy it into `.env`:

   ```bash
   echo "SEPARE_SECRET_KEY=$(docker compose exec -T separe cat /data/secret.key)" >> .env
   ```

2. Recreate the container. The variable wins over the file.

   ```bash
   docker compose up -d
   ```

3. Delete the file:

   ```bash
   docker compose exec separe rm /data/secret.key
   ```

**Your own registry.** To run an image you pushed to your own registry instead of building, set `SEPARE_IMAGE=<registry>/separe:<version>` in `.env`. Pin a version tag rather than `latest`. Start without building:

```bash
docker compose up -d --no-build
```

### First start in Docker

1. Read the one-time setup token right away. Until the first admin exists, anyone who has the token can become the administrator.

   ```bash
   docker compose logs separe
   ```

   The log shows `First run: open https://cms.example.com/admin/ and enter this one-time setup token`. Every start prints a new token until the first admin exists, and only the newest one works. With `SEPARE_SETUP_TOKEN` in `.env`, nothing is printed ([The setup token](install-and-configure.md#the-setup-token)).
2. Open `SEPARE_PUBLIC_URL/admin/`, enter the token, and create the first admin and project.
3. Check the setup ([Doctor checks](install-and-configure.md#doctor-checks)), or open **Server admin › Health** in the Studio:

   ```bash
   docker compose exec separe separe-server doctor
   ```

4. Configure email in **Server admin › Email** and, for AI features, the LLM in **[Server admin › AI](../guides/ai.md)**. No restart is needed.
5. Continue with [First start](#first-start), step 4.

### HTTPS with Caddy

The `tls` profile starts [Caddy](https://caddyserver.com) in front of Separe, with `deploy/Caddyfile`. Caddy gets certificates from Let's Encrypt (ZeroSSL as fallback) on demand, renews them automatically, redirects HTTP to HTTPS, and offers TLS 1.2 and 1.3 only.

The [install script](install-script.md) does all of this for you. The steps below are for a Compose setup by hand.

1. Point the domain's DNS `A` (and `AAAA`) record at the server.
2. Open ports 80 and 443 (TCP, plus 443/UDP for HTTP/3). Let's Encrypt checks the domain over port 80 or 443 from the internet. With `ufw`, keep SSH open before you turn it on:

   ```bash
   ufw allow OpenSSH
   ufw allow 80/tcp
   ufw allow 443
   ufw enable
   ```

   Docker publishes Caddy's ports itself, past `ufw`. Separe's own port stays on `127.0.0.1`.
3. Optionally, set an email for certificate notices in `.env`:

   ```bash
   SEPARE_ACME_EMAIL=you@example.com
   ```

4. Start both:

   ```bash
   docker compose --profile tls up -d --build
   docker compose logs separe       # the setup token
   ```

   Pass `--profile tls` to every later `docker compose` command that should include Caddy (`up`, `down`, `logs`, `pull`). Or set `COMPOSE_PROFILES=tls` in `.env`.
5. Set the site address. It checks the domain, then Caddy gets the certificate:

   ```bash
   docker compose exec separe separe-server instance address set cms.example.com
   ```

   The first-run wizard in the Studio has the same step. See [Site address](site-address.md).
6. Check it. The first command answers `200` with `strict-transport-security: max-age=31536000`. The second answers `308` with a `location: https://…`.

   ```bash
   curl -I https://cms.example.com/healthz
   curl -I http://cms.example.com/
   ```

What the setup does for you:

- **Proxy trust.** Compose sets `SEPARE_TRUSTED_PROXIES=private` by default. Separe's port is published on `127.0.0.1` only, and on the Compose network only Caddy reaches it, so Caddy's `X-Forwarded-*` headers are believed and nobody else's.
  - Set `SEPARE_TRUSTED_PROXIES=` (empty) in `.env` only if you publish the port beyond loopback without a proxy (not recommended).
  - With a CDN or load balancer in front of Caddy, configure Caddy's `trusted_proxies` and add the CDN's ranges: `SEPARE_TRUSTED_PROXIES=private,<CDN ranges>`. See [Trusted proxies](security.md#trusted-proxies).
- **One HSTS header.** Separe sends `Strict-Transport-Security: max-age=31536000` itself when the site address is `https://`. Caddy adds none. The session cookie is `Secure`, and the Studio has its Content-Security-Policy and `X-Frame-Options: DENY` ([Security headers](security.md#security-headers)).
- **Streams.** Live content (Server-Sent Events) and MCP responses pass through unbuffered and uncompressed (`flush_interval -1`).
- **Uploads.** Caddy accepts request bodies up to 256 MB. That is enough for `SEPARE_MAX_FILE_MB` (200) with multipart overhead, and Separe enforces its own limits. For archive imports above 256 MB, raise `max_size` in `deploy/Caddyfile`, or import on the server with `separe dataset import`.
- **Certificates on demand.** At the first HTTPS request for a name, Caddy asks Separe (`/internal/tls/ask`) whether the name is one of its addresses. So a new site address needs no Caddyfile edit and no restart ([Site address: How certificates work](site-address.md#how-certificates-work)).
- **Certificates on a volume.** Certificates and the ACME account live in the `caddy-data` volume. So restarts and upgrades do not request new ones, which matters because Let's Encrypt rate-limits repeated requests. Keep that volume. This command deletes it, with the data volume:

  ```bash
  docker compose down -v
  ```

- **Media host.** A [media host](performance-and-caching.md#media-cdn) (`SEPARE_MEDIA_URL`) gets its certificate on demand too. Point its DNS at the server; nothing else to configure.

`https://localhost` uses Caddy's own local certificate authority, which browsers do not trust. It is for trying the profile on your computer only.

Without the profile, put your own reverse proxy in front of `127.0.0.1:4400`, as described in [Reverse proxy and TLS](#reverse-proxy-and-tls).

### IPv6 IP certificates (host networking)

Without a domain, Caddy holds a Let's Encrypt certificate for the server's IP address (`SEPARE_IP_CERTIFICATE`). Browsers send no name (SNI) for an IP address, and behind Docker's network Caddy sees the container's address, not the one the client used. So `https://[<ipv6>]/` gets the IPv4 certificate, and the browser warns.

`docker-compose.host-tls.yml` fixes that on Linux. It puts Caddy on the host's network, where Caddy sees the address a client connected to and serves each address its own certificate:

- `network_mode: host`, with no published ports;
- `cap_add: [NET_BIND_SERVICE]`, to bind ports 80 and 443 on the host (every other capability stays dropped);
- Separe at `127.0.0.1:<SEPARE_HOST_PORT>`, its loopback port, for the proxy and the certificate check;
- every address in `SEPARE_IP_CERTIFICATE` as a site of its own, and no `default_sni`;
- Caddy's admin API on a socket inside the container, not on the host's `localhost:2019`.

The [install script](install-script.md#ipv6) uses it by itself for a new install without a domain when the server has a public IPv6 address and its IPv4 address on a network interface. To turn it on by hand, add two lines to `.env`, with your addresses:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml
SEPARE_IP_CERTIFICATE="203.0.113.7, [2001:db8::7]"
```

Then start again:

```bash
cd /opt/separe
sudo docker compose up -d
```

`COMPOSE_FILE` in `.env` makes every `docker compose` command in the directory include the overlay, so `logs`, `exec` and `down` keep working.

Check both addresses from another machine:

```bash
curl -I https://203.0.113.7/healthz
curl -I "https://[2001:db8::7]/healthz"
```

> [!WARNING]
> **Linux with Docker Engine only.** Docker Desktop on macOS and Windows, and WSL, run containers in a VM: the host's network there is the VM's, and Caddy would not be reachable. Rootless Docker's host network is a user namespace's, where ports 80 and 443 need more than `NET_BIND_SERVICE`. Keep the default there.

What conflicts with it:

- **`docker-compose.override.yml`.** With `COMPOSE_FILE` set, Compose reads your override file only when it is in the list. Add it at the end: `COMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml:docker-compose.override.yml`.
- **Other `ports` for Caddy.** Caddy publishes no ports here: it listens on the host's ports 80 and 443. An override that maps Caddy to other ports, such as the 8080 and 8443 of the macOS test setup, does not apply. Any other program on ports 80 or 443 keeps Caddy from starting.
- **The host's firewall.** Docker's published ports bypass `ufw`; Caddy on the host's network does not. Allow `80/tcp`, `443/tcp` and `443/udp`. The install script does it when `ufw` is on.
- **A 1:1 NAT** (AWS, Google Cloud, Azure, Oracle Cloud). There the public IPv4 address is not on the server's interface: Caddy sees a private address and cannot pick the IPv4 certificate. Keep the default, which uses `default_sni`.
- **`SEPARE_HOST_PORT`** becomes part of Caddy's configuration text (`UPSTREAM`), so it must be a plain port number. Compose refuses other values for the published port, and the install script refuses anything but digits.
- **One IPv4 address without the overlay.** Without it, `SEPARE_IP_CERTIFICATE` takes one IPv4 address: `default_sni` accepts one name. When you remove the overlay, remove the IPv6 address from that line too.

Once the server has a domain, the overlay is no longer needed: certificates for names work through SNI either way. You can keep it.

### Hardening in Compose

`docker-compose.yml` runs every service with the least it needs:

- **`cap_drop: [ALL]`** (all services): no Linux capabilities.
  - Postgres gets back only `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID` and `SETUID`, which its entrypoint needs to switch to the `postgres` user.
  - Caddy binds 80 and 443 without `NET_BIND_SERVICE`, because Docker allows low ports in containers. On the host's network ([IPv6 IP certificates](#ipv6-ip-certificates-host-networking)) it gets `NET_BIND_SERVICE` back, and nothing else.
- **`security_opt: no-new-privileges:true`** (all): no process can gain privileges. setuid binaries do not work.
- **`read_only: true` with a `/tmp` tmpfs** (separe, caddy): the image cannot be changed at runtime. Writes go to the volumes and `/tmp` only.
- **`init: true`** (separe): a tiny init process reaps child processes. Separe still gets `SIGTERM` directly.
- **Ports** (all): Separe (`127.0.0.1:4400`) and Mailpit (`127.0.0.1:8025`) listen on loopback only. Postgres and S3 are not published. Only Caddy listens on 80 and 443.
- **Pinned images** (all): `caddy:2.11.9`, `postgres:17.11`, `rustfs/rustfs:1.0.5`, `axllent/mailpit:v1.33.1`. Update them on purpose.
- **`restart: unless-stopped`** (all): services come back after a crash or a reboot. With `SEPARE_SUPERVISED=docker` (set for separe), a [restore from the Studio](server-backups.md#restore-from-the-studio) uses it to restart the server.
- **Log rotation** (all): `json-file` logs, 5 files of 10 MB per container.
- **Fixed container settings** (separe): `SEPARE_HOST`, `SEPARE_PORT` and `SEPARE_DATA_DIR` cannot be changed by `.env`. So a `.env` written for a source install still works.
- **`user: "1000:1000"`** (separe): Separe starts as the `node` user, so it needs no capabilities. The `separe-data` volume takes `node` as its owner from the image.

Resource limits are commented out in the file (`mem_limit`, `cpus`, `pids_limit`). About 1 GB of memory is comfortable for Separe with image transforms ([Server requirements](#server-requirements)).

### Postgres and S3 in Compose

The `storage` profile adds Postgres 17 and an S3-compatible server, on the internal network.

1. Set `SEPARE_POSTGRES_PASSWORD`, `SEPARE_S3_ROOT_PASSWORD`, `SEPARE_DATABASE_URL` and `SEPARE_S3_URL` in `.env`, as shown in [Storage: Docker Compose](storage.md#docker-compose-with-postgres-and-s3).
2. Start. Add `--profile tls` for Caddy.

   ```bash
   docker compose --profile storage up -d
   ```

3. Back up Postgres with:

   ```bash
   docker compose exec -T postgres pg_dump -U separe separe > separe-$(date +%F).sql
   ```

### Plain `docker run`

```bash
docker build -t separe .
docker volume create separe-data
printf 'SEPARE_SECRET_KEY=%s\n' "$(openssl rand -base64 32)" > separe.env
chmod 600 separe.env
docker run -d --name separe --restart unless-stopped --init --user 1000:1000 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -p 127.0.0.1:4400:4400 -v separe-data:/data --env-file separe.env \
  -e SEPARE_PUBLIC_URL=https://cms.example.com -e SEPARE_TRUSTED_PROXIES=private \
  separe
docker logs separe             # setup token
```

- Keep `separe.env`, because it holds the secret key. The next container must get the same key.
- Always mount a volume at `/data`. The image declares none, so without `-v` the data lives in the container and is lost with it.
- `--user 1000:1000` goes with `--cap-drop ALL`: without capabilities, a container that starts as root cannot switch to `node`. Then it stops with the fix.
- A bind mount instead of a named volume (`-v /srv/separe:/data`) must belong to uid 1000 when you pass `--user 1000:1000`:

  ```bash
  chown 1000:1000 /srv/separe
  ```

  Without `--user` and `--cap-drop ALL`, the container gives the directory to uid 1000 when it starts.

### CLI commands in a container

Commands that write content or settings can run next to the server. Examples: `dataset import`, `backup restore`, `migration run`, `separe-server api`, `demo`, `users create`. The server keeps content in memory and reloads what another process changed before its next read ([Storage](storage.md#performance-and-sizing)).

```bash
# Restore one document from a snapshot
docker compose exec separe separe-server backup restore <backup-id> \
  --project <id> --ids siteSettings --yes

# Export a dataset into the volume
docker compose exec separe separe-server dataset export --project <id> --out /data/export.tar.gz

# The demo project (prints the admin login and tokens)
docker compose run --rm separe demo

# A first admin without the setup page
docker compose run --rm separe users create --email you@example.com --password '…' --admin
```

### Plugins

The image includes the built-in plugins and the first-party plugins (`/app/node_modules/@separecms/server/plugins`). Load the demo config, which adds [SEO insights](../guides/seo-insights.md), with:

```bash
SEPARE_CONFIG=/app/node_modules/@separecms/server/plugins/separe.config.mjs
```

For your own plugins, mount a directory under `/app`, and point `SEPARE_CONFIG` at its config file. For example, with `docker run`:

```bash
docker run … \
  -v ./my-plugins:/app/my-plugins:ro \
  -e SEPARE_CONFIG=/app/my-plugins/separe.config.mjs \
  … separe
```

- Plugins that need npm packages must bring their dependencies. Bundle them, or mount a directory with its own `node_modules`. The image has no npm.
- `separe/schema` resolves for any file under `/app`, because the `separe` package is installed in `/app/node_modules`. A config or plugin mounted outside `/app` (for example at `/plugins`) cannot import it. Mount it under `/app`, or write plain objects. See [Importing `separe/schema`](../extending/plugins/write-a-plugin.md#importing-separeschema).
- **Server admin › Modules & plugins** shows each plugin's load errors, and the switch that turns an installed plugin on or off for the server.

### rclone for backup targets

The image includes [rclone](https://rclone.org) 1.75.2: the SFTP and FTP/FTPS [backup targets](../reference/backup-targets.md) work without setup. The Dockerfile downloads the official release for the platform and checks its SHA-256; `separe-server doctor` shows the version (check `rclone`).

- **Updating rclone**: set `PINNED_RCLONE_VERSION` and the two checksums (`PINNED_RCLONE_SHA256_AMD64`, `PINNED_RCLONE_SHA256_ARM64`) in the `Dockerfile` from the release's `SHA256SUMS` file, and `RCLONE_IMAGE_VERSION` in `src/dataops/targets/rclone.ts`. Then rebuild and check:

  ```bash
  docker run --rm --entrypoint rclone separe:local version
  ```

- **`rclone (advanced)` targets** use a remote you configure with `rclone config`. The root filesystem is read-only, so keep the configuration in the `separe-data` volume or a mounted file, and point rclone at it in `.env`. The server passes its environment to these targets:

  ```bash
  RCLONE_CONFIG=/data/rclone.conf
  ```

### Backing up the volume

The whole instance is the `separe-data` volume. With the `storage` profile, the Postgres and S3 volumes belong to it too.

For a consistent copy, stop the server for the few seconds the copy takes, and stream the volume out through the Separe image itself:

```bash
docker compose stop separe
docker compose run --rm --no-deps -T --entrypoint tar separe \
  czf - -C /data . > separe-data-$(date +%F).tar.gz
docker compose start separe
```

To restore into the volume (it replaces everything in it):

```bash
docker compose stop separe
docker compose run --rm --no-deps -T --entrypoint sh separe \
  -c 'find /data -mindepth 1 -delete && tar xzf - -C /data' < separe-data-2026-11-11.tar.gz
docker compose start separe
```

- The archive contains `secret.key` when `SEPARE_SECRET_KEY` is not set. Store it encrypted, or move the key into `.env` (see [The secret key](#docker-compose)) and keep `.env` apart.
- Without stopping the server, use [snapshots](backups-and-migration.md#3-snapshots) instead: per project, on a schedule, to remote targets.
- The `caddy-data` volume holds only certificates and the ACME account. Caddy gets new ones if it is lost.

### Upgrading and rolling back

Migrations run on start and cannot be undone. So an upgrade starts with a backup, and keeps the old image. Read the [changelog](../../CHANGELOG.md) before upgrading.

A server installed by the [install script](install-script.md) does all of this with its host command: `sudo separe-server upgrade`, and `sudo separe-server upgrade --rollback` to go back ([The host command](install-script.md#the-host-command)). The steps below are for a Compose setup by hand.

1. Keep the running image:

   ```bash
   docker tag separe:local separe:previous
   ```

2. Back up the volume:

   ```bash
   docker compose stop separe
   docker compose run --rm --no-deps -T --entrypoint tar separe \
     czf - -C /data . > separe-data-before-upgrade.tar.gz
   ```

3. Get the new version, a release tag:

   ```bash
   git fetch --tags
   git checkout v<version>
   ```

4. Rebuild and recreate. Migrations run on start.

   ```bash
   docker compose --profile tls up -d --build
   docker compose logs -f separe
   docker compose exec separe separe-server doctor
   ```

**To roll back**, restore the backup into the volume ([as above](#backing-up-the-volume)), and start the old image. Starting an old image on a database that newer migrations changed is not supported.

```bash
SEPARE_IMAGE=separe:previous docker compose --profile tls up -d --no-build
```

**With an image from your registry**, change `SEPARE_IMAGE` to the new tag, and run:

```bash
docker compose pull
docker compose up -d
```

Update the pinned Caddy, Postgres and RustFS versions in `docker-compose.yml` deliberately. Postgres needs a dump and restore for a new major version.

## Scaling

Separe is a **single-instance** server: run one server process per database.

- Each process keeps its own in-memory mirror of the content, query cache, live event hub, webhook worker and rate limiters.
- Presence (who has a document open) is in the database, so it is shared. People on different processes see each other with the next heartbeat (15 seconds) instead of at once ([Collaboration](../guides/collaboration.md)).
- The mirror follows content writes by another process, and the admin read cache follows the rest. Leases keep scheduled work from running twice. Together they make a CLI command, or a short overlap during a restart, safe. See [Storage](storage.md).

One small VPS serves many sites. Put a CDN in front for traffic spikes. [Performance and caching](performance-and-caching.md#capacity-guidance) has measured numbers and sizing advice. [Known limits](known-limits.md) has every limit on one page.

[Postgres and S3](#postgres-and-s3) move the data and media off the server's disk. That makes replacing or rebuilding the server simple, but it is still one process.

## Production checklist

- [ ] Node 24+ with `@separecms/server` installed. Or Docker Engine 28+ and Compose 2.24+, with the repository's `docker-compose.yml`.
- [ ] The site address is the final `https://` URL.
- [ ] `SEPARE_SECRET_KEY` is set to a long random value, stored safely apart from the data backups, and never changed. No `secret.key` is left in the data directory.
- [ ] The first admin was created right after the first start. `SEPARE_SETUP_TOKEN`, if used, was a random value.
- [ ] Node listens on `127.0.0.1` (Docker: the port is published on `127.0.0.1`). Only the proxy is public, on 80 and 443.
- [ ] The proxy overwrites `X-Forwarded-For`, and `SEPARE_TRUSTED_PROXIES` lists it (`private`, the Compose default).
- [ ] `curl -I https://<host>/healthz` shows one `strict-transport-security` header, and `http://` redirects to `https://`.
- [ ] Upload size limits match between the proxy and Separe. `SEPARE_MAX_BODY_MB` (default 32) fits your largest JSON requests.
- [ ] With Postgres: a dedicated non-superuser role, its own schema (`SEPARE_DATABASE_SCHEMA`), and TLS (`sslmode=verify-full`) unless on a private network. With S3: a private bucket and a bucket-scoped key. See [Storage: hardening](storage.md#hardening-postgres-and-s3).
- [ ] `SEPARE_DATA_DIR` is on a persistent disk (Docker: the `separe-data` volume), with backups of `separe.db` and `blobs/` that you have restored once. Docker: the `caddy-data` volume is kept.
- [ ] CORS origins list only your sites.
- [ ] Tokens are narrow and named per consumer. The demo's tokens are not used.
- [ ] `npx separe-server doctor` passes. For a large archive, its `memory` check is ok, or the server's environment sets the `NODE_OPTIONS` it names ([Heap size and large datasets](performance-and-caching.md#heap-size-and-large-datasets)).
- [ ] A health check on `/healthz` (built into the Docker image). Metrics on `/v1/instance/metrics` with `SEPARE_METRICS_TOKEN`, if you scrape them.
- [ ] Read [Security](security.md).
