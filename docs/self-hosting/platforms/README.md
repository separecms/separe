---
updated: 2026-12-24
---

# Hosting platforms

Run Separe on a hosting platform instead of a server you manage yourself. Each platform builds the image from the repository's `Dockerfile`, or runs one you build, and puts its own proxy with HTTPS in front.

Prefer a plain server? Use the [Install script](../install-script.md), a [server provider guide](../providers/README.md) or [Deployment: Docker](../deployment.md#docker). Those pages are not repeated here.

**On this page**

- [Pick a platform](#pick-a-platform)
- [What every platform needs](#what-every-platform-needs)
- [Build the image yourself](#build-the-image-yourself)
- [Environment variables](#environment-variables)
  - [Check the client address](#check-the-client-address)
- [Without a persistent disk](#without-a-persistent-disk)
- [One instance](#one-instance)
- [First start](#first-start)
- [Updates](#updates)
- [Backups](#backups)
- [Other platforms](#other-platforms)

## Pick a platform

Self-hosted platforms run on a server you rent, and keep the data on its disk. Managed platforms run the container for you, and charge for a disk or need Postgres and S3.

- **Your own server, the least to learn:** [Coolify](coolify.md) or [Dokploy](dokploy.md). Both were run end to end.
- **Managed, with a disk:** [Fly.io](fly-io.md) or [Render](render.md).
- **Managed, built from a fork:** [Railway](railway.md), or [DigitalOcean App Platform](digitalocean-app-platform.md) with Postgres and Spaces.
- **A plain server, no platform:** the [Install script](../install-script.md), or [Deployment: Docker](../deployment.md#docker).

### Coolify

- **Guide:** [Coolify](coolify.md). Run end to end.
- **Persistent storage:** yes, Docker volumes on your server.
- **Database:** SQLite on the volume, or Coolify's Postgres.
- **Media:** the volume, or S3.
- **Free tier:** Coolify is free and open source. You pay for the server.

### Dokploy

- **Guide:** [Dokploy](dokploy.md). Run end to end.
- **Persistent storage:** yes, Docker volumes on your server.
- **Database:** SQLite on the volume, or Dokploy's Postgres.
- **Media:** the volume, or S3.
- **Free tier:** Dokploy is free and open source. You pay for the server.

### Easypanel

- **Guide:** [Easypanel](easypanel.md).
- **Persistent storage:** yes, directories on your server.
- **Database:** SQLite on the volume, or Easypanel's Postgres.
- **Media:** the volume, or S3.
- **Free tier:** the free license allows 3 projects per server. You pay for the server.

### CapRover

- **Guide:** [CapRover](caprover.md).
- **Persistent storage:** yes, Docker volumes on your server, for apps created with **Has Persistent Data**.
- **Database:** SQLite on the volume, or a Postgres one-click app.
- **Media:** the volume, or S3.
- **Free tier:** CapRover is free and open source. You pay for the server.

### Fly.io

- **Guide:** [Fly.io](fly-io.md).
- **Persistent storage:** yes, a volume per Machine, with daily snapshots.
- **Database:** SQLite on the volume, or Fly's Managed Postgres.
- **Media:** the volume, or Tigris object storage.
- **Free tier:** none for new organizations. About $8 a month for 1 GB and a 10 GB volume.

### Render

- **Guide:** [Render](render.md).
- **Persistent storage:** yes, on paid instance types only.
- **Database:** SQLite on the disk, or Render Postgres.
- **Media:** the disk, or S3 elsewhere. Render has no object storage.
- **Free tier:** not a fit. Free web services have no disk and sleep after 15 minutes. Free Postgres expires after 30 days.

### Railway

- **Guide:** [Railway](railway.md).
- **Persistent storage:** yes, one volume per service.
- **Database:** SQLite on the volume, or Railway Postgres.
- **Media:** the volume, or a Railway bucket.
- **Free tier:** not a fit: no custom domains, and services sleep. Hobby or Pro.

### DigitalOcean App Platform

- **Guide:** [DigitalOcean App Platform](digitalocean-app-platform.md).
- **Persistent storage:** no.
- **Database:** Managed PostgreSQL only.
- **Media:** Spaces only.
- **Free tier:** none for containers.

## What every platform needs

- **A build from Git.** No image is published to a registry. The platform clones `https://github.com/separecms/separe` and builds the `Dockerfile` at its root, or you build the image and push it to your own registry. Deploy a release tag, `v<version>`, where the platform allows it. The latest tag is at the top of the [changelog](../../../CHANGELOG.md).
- **Any builder.** The `Dockerfile` needs no BuildKit features. BuildKit, Docker's legacy builder and kaniko all build it.
- **Memory for the build.** The build compiles the Studio and the server. Plan on 2 GB or more for the build. Separe itself uses about 80 MB on a fresh instance.
- **The port.** Separe listens on the `PORT` variable that platforms such as Render, Railway and Heroku set, and on `4400` without it. `SEPARE_PORT` beats both. Point the platform's routing at that port.
- **A health check on `GET /healthz`.** It answers `200` with `{ok, database, version, maintenance}`. The image has its own `HEALTHCHECK`. It has no `curl` or `wget`, so a platform check that runs a command inside the container fails. Use an HTTP check.
- **Data that survives a deploy.** Either a persistent volume at `/data`, or Postgres plus S3-compatible storage ([Without a persistent disk](#without-a-persistent-disk)).
- **One instance** at all times ([One instance](#one-instance)).
- **Outbound HTTPS,** for webhooks, backup targets, URL imports and AI actions.

Separe runs as the unprivileged `node` user (uid `1000`), and `/data` belongs to it with mode `0700`. The container starts as `root` and switches to `node` before anything else runs. When `/data` belongs to someone else first, such as a volume the platform mounts as `root`, the container gives it to `node`. So no platform needs a `chown` or a root setting.

A platform that starts the container as uid `1000` itself must give it a volume that uid can write. Otherwise Separe stops with "`/data` is not writable by uid 1000" and the fix.

## Build the image yourself

Every platform here can build the `Dockerfile` itself. To deploy an image instead, build it on your computer or in CI, and push it to a registry the platform can pull from. You need Docker with Buildx.

1. Check out the release tag:

   ```bash
   git clone --branch v<version> --depth 1 https://github.com/separecms/separe.git
   cd separe
   ```

2. Sign in to the registry. For the GitHub Container Registry, use a personal access token (classic) with the `write:packages` scope:

   ```bash
   echo "$GITHUB_TOKEN" | docker login ghcr.io -u <your GitHub user> --password-stdin
   ```

3. Build for `linux/amd64`, and push:

   ```bash
   docker buildx build --platform linux/amd64 \
     -t ghcr.io/<your GitHub user>/separe:<version> --push .
   ```

A new package on the GitHub Container Registry is private. Make it public in the package's settings, or give the platform credentials for the registry. The image holds no secrets: they come from the environment at run time.

For the next release, repeat the steps with the new tag, and point the platform at the new image tag.

## Environment variables

Set these on every platform:

```bash
SEPARE_PUBLIC_URL=https://cms.example.com
SEPARE_SECRET_KEY=<the generated key>
SEPARE_TRUSTED_PROXIES=<the platform's proxy addresses>
```

1. Generate the secret key on your computer, and keep a copy in your password manager:

   ```bash
   openssl rand -base64 32
   ```

2. Add the three variables as runtime variables. Mark `SEPARE_SECRET_KEY` as a secret where the platform has that option.
3. Do not set `SEPARE_HOST` or `SEPARE_DATA_DIR`. The image sets them (`0.0.0.0`, `/data`). Leave `SEPARE_PORT` unset too: Separe listens on the platform's `PORT`, or on `4400`.

What they do:

- **`SEPARE_PUBLIC_URL`** is the `https://` address editors, websites and agents use. The platform owns the domain and the certificate, so pin the address here, before the first upload ([When to set SEPARE_PUBLIC_URL](../../reference/configuration.md#when-to-set-separe_public_url)).
- **`SEPARE_SECRET_KEY`** encrypts stored credentials and two-factor secrets, and signs URLs. Without it, Separe writes `/data/secret.key` next to the data it protects, and on a platform without a disk it would change at every deploy. Never change it later ([The secret key](../install-and-configure.md#the-secret-key)).
- **`SEPARE_TRUSTED_PROXIES`** lets rate limits, the firewall, the audit log and sign-in history see the visitor's address instead of the proxy's. Each guide gives the value for its platform: `fly` on Fly.io and `digitalocean` on App Platform also read the address from the header those platforms set. Without it, no forwarded header counts ([Trusted proxies](../security.md#trusted-proxies)).

With Postgres and S3, add two more ([Storage](../storage.md)):

```bash
SEPARE_DATABASE_URL=postgres://separe:<password>@<host>:5432/separe
SEPARE_S3_URL=s3://<access key>:<secret>@<endpoint host>/<bucket>
```

### Check the client address

The address a platform's proxy connects from is often not documented. Check that Separe sees your address, not the proxy's:

1. Sign in to the Studio.
2. Open **Account › Active sessions**. Your session shows the IP address Separe saw.
3. Compare it with your own public address.

If it shows a private address (`10.`, `172.`, `100.64.` or `fd…`) or a CDN's address, `SEPARE_TRUSTED_PROXIES` is missing that proxy. Add its address or range, and redeploy. `separe-server doctor` warns while `SEPARE_TRUSTED_PROXIES` is not set ([Trusted proxies](../security.md#trusted-proxies)).

### Optional variables

- **`SEPARE_SUPERVISED=docker`** lets a [restore from the Studio](../server-backups.md#restore-from-the-studio) restart the container itself. Set it only where the platform starts the container again when it exits, and keeps `/data` across that restart.
- **`SEPARE_MEDIA_URL`** puts media on a CDN host ([Media CDN](../performance-and-caching.md#media-cdn)).

All variables: [Configuration](../../reference/configuration.md).

## Without a persistent disk

Some platforms have no persistent disk, or only on paid plans. Their file system is reset at every deploy and restart. Then run Separe on Postgres and S3:

- **Postgres** holds users, projects, tokens, schema, documents, revisions and settings. Use the platform's managed Postgres or any Postgres 14 or newer. Give a new database the `C` collation where you can ([Collation](../storage.md#collation)).
- **S3-compatible storage** holds the uploaded media. Use the platform's object storage, or Cloudflare R2, AWS S3 or another provider ([Examples by provider](../storage.md#examples-by-provider)).
- **`SEPARE_SECRET_KEY`** must be set. Without it, each deploy generates a new key, and stored credentials stop opening.

Analytics can be in the same Postgres: set `SEPARE_ANALYTICS_DATABASE_URL=main` ([Keep the analytics in Postgres](../analytics.md#keep-the-analytics-in-postgres)).

Set the URLs before the first start. Moving an existing instance later works too ([Moving an existing instance](../storage.md#moving-an-existing-instance)).

Everything else in `/data` is lost at every deploy: analytics that are not in Postgres, the activity archive, the caches and server backups on the disk target. Add a remote backup target for snapshots and server backups ([Targets](../server-backups.md#targets)). The full layout: [Data directory layout](../../reference/configuration.md#data-directory-layout).

A restore from the Studio writes a marker into `/data` and restarts. Without a disk, that marker can be gone after the restart. Restore the database with the provider's tools instead.

## One instance

Separe is a [single-instance server](../deployment.md#scaling). Each process keeps its own in-memory copy of the content. Two processes on one database serve each other stale content.

- **Replicas:** keep exactly one. Turn autoscaling off.
- **Scale to zero:** turn it off. A sleeping instance misses scheduled publishing, backups and webhooks until the next request wakes it.
- **Deploys:** most platforms start the new container before they stop the old one. With a volume, most of them stop the old one first. Each guide says what its platform does. A short overlap is safe for the data, but edits made during it can show stale content until the old container stops. Avoid editing during a deploy.

## First start

1. Deploy, and open the platform's log for the container right away. Find the one-time setup token:

   ```text
   First run: open https://cms.example.com/admin/ and enter this one-time setup token:
   ```

2. Open `https://cms.example.com/admin/`, and enter the token. Until the first admin exists, anyone with the token can become the administrator. Every start prints a new token, and only the newest one works ([The setup token](../install-and-configure.md#the-setup-token)).
3. Follow the setup wizard: your account, then the site address. It is locked by `SEPARE_PUBLIC_URL`, so choose **Finish setup**. The dashboard's Getting started checklist then lists email, the first project and backups ([The Studio setup wizard](../install-and-configure.md#the-studio-setup-wizard)).
4. Check the instance in **Server admin › Health**, or run the doctor in the platform's shell or console:

   ```bash
   separe-server doctor
   ```

   A fresh instance reports no failures. The warnings name what is still open, such as email and backups ([Doctor checks](../install-and-configure.md#doctor-checks)).

5. Connect the website and agents ([Deployment: First start](../deployment.md#first-start), step 4).

## Updates

1. Read the [changelog](../../../CHANGELOG.md) between your version and the new one.
2. Back up first ([Backups](#backups)). Migrations run on start and cannot be undone.
3. Point the platform at the new tag, and deploy. Each guide says where.

Rolling back means restoring the backup and deploying the old tag. An old image on a database that newer migrations changed is not supported. A platform's **Rollback** button starts an older image without restoring data, so use it only between builds of the same version.

## Backups

Separe backs itself up. Add the platform's own backups on top where it has them.

- **Server backups** copy the whole instance while it runs: users, tokens, history, every project, media and, encrypted, the secret key. Set a schedule and an off-server target (S3, SFTP, FTP or rclone) in **Server admin › Backups › Settings** ([Server backups](../server-backups.md)).
- **Project snapshots** hold one project's content, assets, schema and settings, on a schedule, off the server ([Backups and migration](../backups-and-migration.md#3-snapshots)). Use them to undo a mistake in one project.
- **With Postgres and S3:** use the provider's database backups or point-in-time recovery, and turn on versioning on the bucket ([Storage: Backups](../storage.md#backups)).

## Other platforms

Separe needs a long-running process, and either a persistent disk or outbound connections to Postgres and S3.

### Not a fit

- **Vercel:** functions and its container runtime scale on demand and stop when idle. There is no long-running single process and no disk.
- **Netlify:** it does not run Docker images, and its server runtime stops when idle.
- **Cloudflare Workers and Containers:** Workers are not a container runtime. Containers have only an ephemeral disk, sleep when idle, and run behind a Worker.
- **AWS App Runner:** closed to new customers. AWS points to ECS instead.

### Possible, without a guide

These can run Separe, but have no guide yet. Follow [What every platform needs](#what-every-platform-needs) and the platform's docs:

- **Northflank:** a volume limits a service to one instance, and it stops the old container before it starts the new one. Its builder uses BuildKit.
- **Koyeb:** volumes are in preview, work only with one instance, and need a paid instance type.
- **Heroku:** the file system is ephemeral, so Postgres and S3 only. Separe listens on Heroku's `$PORT`.
- **Google Cloud Run:** Postgres and S3-compatible storage only. Its Cloud Storage volumes have no file locking, which SQLite needs. Pin one instance with CPU always allocated. A deploy can run two revisions at once.
- **Azure Container Apps:** Postgres and S3-compatible storage elsewhere only. Azure Files volumes are SMB, where SQLite runs into locking errors, and Azure Blob Storage has no S3 API.

The platforms' own documentation: [Vercel container runtime](https://vercel.com/docs/functions/runtimes/container), [Netlify Server](https://www.netlify.com/changelog/2026-11-10-netlify-server-early-access/), [Cloudflare Containers FAQ](https://developers.cloudflare.com/containers/faq/), [App Runner availability](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html), [Northflank volumes](https://northflank.com/docs/v1/application/databases-and-persistence/add-a-volume), [Koyeb volumes](https://www.koyeb.com/docs/reference/volumes), [Heroku container runtime](https://devcenter.heroku.com/articles/container-registry-and-runtime), [Cloud Run volume mounts](https://docs.cloud.google.com/run/docs/configuring/services/cloud-storage-volume-mounts), [Azure Container Apps storage](https://learn.microsoft.com/azure/container-apps/storage-mounts).
