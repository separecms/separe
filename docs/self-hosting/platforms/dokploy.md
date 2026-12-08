---
updated: 2026-12-08
---

# Dokploy

This guide runs Separe as an application in [Dokploy](https://dokploy.com), a self-hosted platform on your own server. Dokploy builds the image from the repository's `Dockerfile` and runs it as a Docker Swarm service. Its Traefik proxy gets the Let's Encrypt certificate, and a volume keeps the data.

For a plain server without a platform, use the [Install script](../install-script.md) or a [server provider guide](../providers/README.md) instead. Other platforms: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Create the application](#1-create-the-application)
- [2. Environment](#2-environment)
- [3. Volume](#3-volume)
- [4. One container at a time](#4-one-container-at-a-time)
- [5. Domain](#5-domain)
- [6. Deploy and sign in](#6-deploy-and-sign-in)
- [Upgrades](#upgrades)
- [Backups](#backups)
- [Postgres and S3](#postgres-and-s3)
- [Project hosts](#project-hosts)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one Dokploy application with the **Git** provider and the **Dockerfile** build type, container port `4400`, one volume at `/data` and three environment variables. No Docker Compose file and no Caddy.
- **TLS:** Dokploy's Traefik ends TLS and gets the certificate. It replaces `X-Forwarded-For` with the client's address and reaches Separe over a Docker network, so Separe trusts proxies on private addresses: `SEPARE_TRUSTED_PROXIES=private`.
- **Address:** `SEPARE_PUBLIC_URL` is the domain you give the application in Dokploy. Dokploy owns the domain and the certificate, so the address is pinned in the environment ([why](#why-separe_public_url)).
- **Updates:** the Swarm update order `stop-first`. Separe runs one process per database, and Dokploy's default, `start-first`, would run two for a few seconds ([why](#4-one-container-at-a-time)).
- **Health check:** the image's own `HEALTHCHECK` on `/healthz`. Leave Dokploy's **Health Check** field empty: the image has no `curl` or `wget`.

## What you need

- **A server with Dokploy.** Install it as [Dokploy's docs](https://docs.dokploy.com/docs/core/installation) describe. Ports 80, 443 and 3000 must be free.

  ```bash
  curl -sSL https://dokploy.com/install.sh | sudo sh
  ```

  Then open `http://<server-ip>:3000` and create the admin account. The installer turns the server into a single-node Docker Swarm.

- **Size:** 2 vCPUs and 4 GB. The image build needs more memory than running Separe, which uses about 80 MB. A 2 GB server works with 2 GB of swap ([Prepare the server](../providers/common-steps.md#prepare-the-server)).
- **A domain** such as `cms.example.com`, with an `A` record for the server's IPv4 address. See [DNS records](../providers/common-steps.md#dns-records).
- **Ports 80 and 443 open** in the provider's firewall. Port 3000 is the Dokploy dashboard. Once the dashboard has a domain of its own, close it with **Settings › Web Server › Server › Disable Port 3000**.
- **The release tag** to deploy, `v<version>`. The latest one is at the top of the [changelog](../../../CHANGELOG.md).

No Separe image is published to a registry. Dokploy clones `https://github.com/separecms/separe.git` and builds the `Dockerfile`.

## 1. Create the application

1. In Dokploy, open **Projects** and create a project, for example `separe`.
2. In the project, choose **Create Service**, then **Application**. Name it `separe`.
3. On the application's **General** tab, under **Provider**, choose **Git** and fill in:
   - **Repository URL:** `https://github.com/separecms/separe.git`
   - **Branch:** the release tag, `v<version>`
   - **Build Path:** `/`

   Save. Use the `https://` URL. Dokploy treats any other Git URL as SSH and asks for a key. Dokploy clones with `git clone --branch`, which takes a tag.

   With the **GitHub** provider instead, leave **Trigger Type** at **On Push**. **On Tag** redeploys the configured branch whenever a tag is pushed. It does not check out that tag.

4. Under **Build Type**, choose **Dockerfile** and fill in:
   - **Docker File:** `Dockerfile`
   - **Docker Context Path:** `.`

   Save. Do not deploy yet.

## 2. Environment

1. Generate the secret key on your computer and keep a copy in your password manager:

   ```bash
   openssl rand -base64 32
   ```

2. Open the **Environment** tab and paste these lines into the environment variables:

   ```bash
   SEPARE_PUBLIC_URL=https://cms.example.com
   SEPARE_TRUSTED_PROXIES=private
   SEPARE_SECRET_KEY=<the generated key>
   ```

3. Leave the build-time arguments empty, and save.

What each one does: [Environment variables](README.md#environment-variables). `private` is the right value here: Traefik reaches Separe from a private Docker address, and replaces any `X-Forwarded-For` a client sends with the address that connected to it.

Optional: `SEPARE_SUPERVISED=docker` lets a [restore from the Studio](../server-backups.md#restore-from-the-studio) restart the container itself. Dokploy starts the container again when it exits. Without the variable, the Studio restores on the next start: restart the application in Dokploy after the restore asks for it.

Do not set `SEPARE_HOST`, `SEPARE_PORT` or `SEPARE_DATA_DIR`. The image sets the address and the data directory (`0.0.0.0`, `/data`), and Separe listens on `4400`. All variables: [Configuration](../../reference/configuration.md).

### Why SEPARE_PUBLIC_URL

Dokploy owns the domain and the certificate, so the address is pinned where the domain is set ([When to set SEPARE_PUBLIC_URL](../../reference/configuration.md#when-to-set-separe_public_url)):

- The setup token in the log already shows the `https://` address, and the first admin is created there.
- The wizard's **Site address** step shows the address as locked. Choose **Finish setup**.
- To move to another domain, change it on the **Domains** tab and in `SEPARE_PUBLIC_URL`, and redeploy.

Without the variable, set the domain in the wizard's **Site address** step before the first upload. Traefik answers port 80 with a redirect to HTTPS: the check follows it, and **Skip the certificate** is turned on for you, because Dokploy holds the certificate ([Behind a proxy that redirects to HTTPS](../site-address.md#behind-a-proxy-that-redirects-to-https)).

## 3. Volume

1. Open the **Advanced** tab. Under **Volumes**, add a volume.
2. Choose **Volume Mount** and fill in:
   - **Volume Name:** `separe-data`
   - **Mount Path:** `/data`
3. Save.

Everything lives in `/data`: the database, uploaded media, the image cache and, without `SEPARE_SECRET_KEY`, the secret key ([Persistence and backups](../deployment.md#persistence-and-backups)). Without this volume, every deploy starts with an empty instance.

Dokploy uses the volume name as you enter it, without a prefix. Two applications with the same volume name share one volume. Give each Separe instance its own name, such as `separe-acme-data`.

A new volume takes the owner of `/data` from the image (the `node` user, uid 1000). A **Bind Mount** on a host path does not, so Separe gives the directory to uid 1000 on the first start.

## 4. One container at a time

1. On the **Advanced** tab, open **Cluster Settings**, then **Swarm Settings**.
2. In **Update Config**, set:
   - **Parallelism:** `1`
   - **Order:** **Stop First**
   - **Failure Action:** `rollback`
3. Save. Leave **Health Check** empty, so Swarm uses the image's check.

Older Dokploy versions show a JSON editor here instead of a form. Enter the same values there:

```json
{ "Parallelism": 1, "Order": "stop-first", "FailureAction": "rollback" }
```

Dokploy's default order is `start-first`. Swarm then starts the new container next to the old one and stops the old one once the new one is healthy. Both serve requests from the same database for a few seconds.

Separe is a [single-instance server](../deployment.md#scaling). Each process keeps its own in-memory copy of the content, so the two would serve each other stale content. With `stop-first`, a deploy answers `502` for about 5 seconds instead.

## 5. Domain

1. Open the **Domains** tab and add a domain:
   - **Host:** `cms.example.com`
   - **Path:** `/`
   - **Container Port:** `4400`
   - **HTTPS:** on
   - **Certificate Provider:** Let's Encrypt
2. Save.

With HTTPS on, Dokploy also redirects `http://` to `https://`.

Set an email for Let's Encrypt in **Settings › Web Server**, in the **Server Domain** card, under **Let's Encrypt Email**. Until it is set, Traefik uses a placeholder address, so expiry notices would go nowhere.

## 6. Deploy and sign in

1. On the **General** tab, choose **Deploy**. Follow the build on the **Deployments** tab.

   The first build takes about two minutes on 2 vCPUs.

2. Open the **Logs** tab and find the one-time setup token:

   ```text
   First run: open https://cms.example.com/admin/ and enter this one-time setup token:
   ```

3. Open `https://cms.example.com/admin/` right away, enter the token, and follow the setup wizard ([First start](README.md#first-start)). The site address step is locked: choose **Finish setup**.
4. Check the instance. On the **General** tab, open the terminal for the container, and run:

   ```bash
   separe-server doctor
   ```

A fresh instance reports no failures. **Network exposure** says `proxies trusted: private`. The warnings name what is still open, such as email and backups.

## Upgrades

1. Read the [changelog](../../../CHANGELOG.md) between your version and the new one.
2. Back up the volume ([Backups](#backups)). Migrations run on start and cannot be undone.
3. On the **General** tab, set **Branch** to the new tag, `v<version>`, and save.
4. Choose **Deploy**.

Dokploy clones the tag and rebuilds, and the volume keeps the data. The site answers `502` for a few seconds while the container restarts.

**Rolling back** means restoring the volume backup and deploying the old tag. An old image on a database that newer migrations changed is not supported.

**Deploying from CI.** The **Deployments** tab shows a webhook URL that redeploys the application. Point a Git host's webhook or a CI job at it ([Dokploy: Auto Deploy](https://docs.dokploy.com/docs/core/auto-deploy)). The API works too: `POST /api/application.deploy` with an API key in the `x-api-key` header.

## Backups

- **Separe's server backups and project snapshots** go to an off-server target ([Backups](README.md#backups)). Add `SEPARE_SUPERVISED=docker` to restore a server backup from the Studio ([2. Environment](#2-environment)).
- **Dokploy's volume backups** copy the whole volume to S3 with the container stopped: users, tokens, history and every project ([Dokploy: Volume Backups](https://docs.dokploy.com/docs/core/volume-backups)).

To set up the volume backup:

1. In Dokploy's settings, add an S3 destination under **S3 Destinations**, and choose **Test Connection**. Create the bucket first: the backup does not create it.
2. On the application's **Volume Backups** tab, add a backup of the `separe-data` volume to that destination, with a daily schedule, such as `0 3 * * *`.
3. Turn on **Turn off Container**, and keep the latest few copies.

Stopping Separe gives a consistent copy of the database. For a small instance, the backup takes under 20 seconds, and the site answers `502` meanwhile. Each backup is a `.tar` of the volume. **Restore Volume** restores one into a new volume name. It fails when that volume exists or is in use. Then mount the new volume at `/data`.

## Postgres and S3

SQLite in the volume is the default and enough for most sites. To keep the data in Postgres instead ([Storage](../storage.md)):

1. In the same project, choose **Create Service**, then **Database**, then **PostgreSQL**, and deploy it.
2. Copy its internal connection URL. It looks like this:

   ```text
   postgresql://separe:<password>@<database app name>:5432/separe
   ```

3. Add it to the application's environment, before the first start:

   ```bash
   SEPARE_DATABASE_URL=postgresql://separe:<password>@<database app name>:5432/separe
   ```

4. Deploy. `/healthz` then answers `"database":"postgres"`.

Keep the `/data` volume: analytics, the caches and, without `SEPARE_SECRET_KEY`, the secret key stay on it ([What stays on the local disk](../storage.md#what-stays-on-the-local-disk)).

For media in S3-compatible storage, set `SEPARE_S3_URL` before the first upload ([S3-compatible media storage](../storage.md#s3-compatible-media-storage)). Dokploy has templates for MinIO, Garage, RustFS and SeaweedFS, or use your provider's object storage.

## Project hosts

[Project hosts](../project-hosts.md) give each project's API its own address, such as `https://w9zcn2uw.api.example.com/v1`.

1. Create a wildcard DNS record, `*.api.example.com`, for the server's address.
2. In the Studio, open **Server admin › Site address**, and set the base domain under **Project hosts**.
3. In Dokploy, add each project host as another domain on the **Domains** tab, with the same settings as the site address: port `4400`, HTTPS on, Let's Encrypt.

Dokploy gets one certificate for each host. Add the host when you create a project.

For many projects, one wildcard certificate is simpler. Let's Encrypt issues those only through a DNS challenge. Add a DNS-challenge resolver to Dokploy's Traefik configuration, and choose it as the domain's custom certificate resolver ([Dokploy: Domains](https://docs.dokploy.com/docs/core/domains)).

## Limits

To cap memory and CPU, open **Advanced › Resources**. Dokploy takes raw numbers:

- **Memory Limit** in bytes, such as `1073741824` for 1 GB;
- **CPU Limit** in nano-CPUs, such as `2000000000` for 2 CPUs.

A value with a unit, such as `1g`, fails with a generic Swarm error.

Dokploy has no option for a read-only root filesystem. Separe runs as the unprivileged `node` user either way.

## Troubleshooting

- **"You are trying to clone a ssh repository without a ssh key".** The repository URL does not start with `https://`. Use `https://github.com/separecms/separe.git`.
- **The service stays at `0/1` and never becomes healthy.** A **Health Check** is set in **Swarm Settings** and uses `curl` or `wget`, which the image does not have. Clear the field. Swarm then uses the image's check on `/healthz`.
- **`502 Bad Gateway` or `404 page not found` from Traefik.** The domain's **Container Port** is not `4400`, or the container is still starting. Check the **Logs** tab for "Separe on http://localhost:4400".
- **Links, media URLs or the setup message show `http://localhost:4400`.** `SEPARE_PUBLIC_URL` is missing. Add it and redeploy, or set the address in the Studio ([Why SEPARE_PUBLIC_URL](#why-separe_public_url)).
- **A redirect loop (`ERR_TOO_MANY_REDIRECTS`).** A Cloudflare proxy in front uses SSL/TLS mode **Flexible**, and Dokploy redirects its HTTP request back to HTTPS. Use **Full (strict)**.
- **Content is gone after a deploy.** The volume is missing, or it is mounted at another path. **Advanced › Volumes** must show a volume at `/data`.
- **Two instances show each other's content.** They use the same volume name ([3. Volume](#3-volume)).
- **Edits disappear or reappear after a deploy.** The update order is `start-first`, so two containers ran at once. Set `stop-first` ([4. One container at a time](#4-one-container-at-a-time)).
- **Sign-in history and rate limits show `10.0.x.x`.** `SEPARE_TRUSTED_PROXIES` is missing. `separe-server doctor` warns about it.
- **The volume backup finishes, but nothing arrives in S3.** The bucket does not exist. Create it, and run the backup again.
- **"Rate limit exceeded" from Dokploy's API.** The API key was created with rate limiting on. Create one without it, or use the deploy webhook.

## Sources

Dokploy's documentation for the steps on this page:

- [Installation](https://docs.dokploy.com/docs/core/installation)
- [Applications](https://docs.dokploy.com/docs/core/applications) and [Build type](https://docs.dokploy.com/docs/core/applications/build-type)
- [Advanced: volumes, resources, Swarm settings](https://docs.dokploy.com/docs/core/applications/advanced)
- [Domains](https://docs.dokploy.com/docs/core/domains) and [Web server](https://docs.dokploy.com/docs/core/web-server)
- [Auto deploy](https://docs.dokploy.com/docs/core/auto-deploy)
- [Volume backups](https://docs.dokploy.com/docs/core/volume-backups)
