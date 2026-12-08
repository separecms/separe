---
updated: 2026-12-08
---

# Coolify

This guide runs Separe as an application in [Coolify](https://coolify.io) v4, a self-hosted platform on your own server. Coolify builds the image from the repository's `Dockerfile`, its Traefik proxy gets the Let's Encrypt certificate, and a volume keeps the data.

For a plain server without a platform, use the [Install script](../install-script.md) or a [server provider guide](../providers/README.md) instead. Other platforms: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Create the application](#1-create-the-application)
- [2. Environment variables](#2-environment-variables)
- [3. Persistent storage](#3-persistent-storage)
- [4. One container at a time](#4-one-container-at-a-time)
- [5. Deploy and sign in](#5-deploy-and-sign-in)
- [Upgrades](#upgrades)
- [Backups](#backups)
- [Postgres and S3](#postgres-and-s3)
- [Project hosts](#project-hosts)
- [Hardening and limits](#hardening-and-limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one Coolify application with the **Dockerfile** build pack, port `4400`, one volume at `/data` and three environment variables. No Docker Compose file and no Caddy.
- **TLS:** Coolify's Traefik ends TLS and gets the certificate. It replaces `X-Forwarded-For` with the client's address and reaches Separe over a Docker network, so Separe trusts proxies on private addresses: `SEPARE_TRUSTED_PROXIES=private`.
- **Address:** `SEPARE_PUBLIC_URL` is the domain you give the application in Coolify. Coolify owns the domain and the certificate, so the address is pinned in the environment ([why](#why-separe_public_url)).
- **Updates:** **Consistent name (no rolling updates)**. Separe runs one process per database, and a rolling update would run two for a few seconds ([why](#4-one-container-at-a-time)).
- **Health check:** the image's own `HEALTHCHECK` on `/healthz`. Leave Coolify's **Healthcheck** page off: the image has no `curl` or `wget`.

## What you need

- **A server with Coolify v4.** Install it as [Coolify's docs](https://coolify.io/docs/start-with-self-hosted) describe, as `root` or with `sudo`:

  ```bash
  curl -fsSL https://cdn.coollabs.io/coolify/install.sh | sudo bash
  ```

  Then open `http://<server-ip>:8000` and register right away. The first account becomes the admin.

- **Size:** 2 vCPUs and 4 GB. Coolify itself uses about 500 MB, Separe about 80 MB, and the image build needs more for a minute or two. A 2 GB server works with 2 GB of swap ([Prepare the server](../providers/common-steps.md#prepare-the-server)).
- **A domain** such as `cms.example.com`, with an `A` record for the server's IPv4 address (and `AAAA` for its IPv6 address, if it has one). See [DNS records](../providers/common-steps.md#dns-records).
- **Ports 80 and 443 open** in the provider's firewall. Port 8000 is the Coolify dashboard: close it once the dashboard has a domain of its own.
- **The release tag** to deploy, `v<version>`. The latest one is at the top of the [changelog](../../../CHANGELOG.md).

No Separe image is published to a registry. Coolify clones `https://github.com/separecms/separe.git` and builds the `Dockerfile`.

## 1. Create the application

1. In Coolify, open **Projects** and choose **+ Add**. Name the project, for example `separe`, and open its `production` environment.
2. Choose **+ New**, then **Public Repository**.
3. Fill in the repository:
   - **Repository URL:** `https://github.com/separecms/separe`. Choose **Check repository**.
   - **Branch:** `main`. Coolify checks a GitHub branch name here, so a tag fails. You set the tag in step 5.
   - **Build pack:** `Dockerfile`.
   - **Base Directory:** `/`.
   - **Dockerfile Location:** `/Dockerfile`.
   - **Ports Exposes:** `4400`.
4. Choose **Continue**. Coolify opens the application's **General** page. Do not deploy yet.
5. Open **Source**, set **Branch** to the release tag, `v<version>`, and save. Coolify clones with `git clone -b`, which takes a tag.
6. Open **Domains** and choose **Add domain**:
   - **Protocol:** `https`
   - **Domain:** `cms.example.com`
   - **Port:** `4400`
   - **Path:** empty

   Keep **Redirect HTTP to HTTPS** on. Coolify gets the certificate at the first deploy.

## 2. Environment variables

1. Generate the secret key on your computer and keep a copy in your password manager:

   ```bash
   openssl rand -base64 32
   ```

2. Open **Environment Variables** and add these three:

   ```bash
   SEPARE_PUBLIC_URL=https://cms.example.com
   SEPARE_TRUSTED_PROXIES=private
   SEPARE_SECRET_KEY=<the generated key>
   ```

3. For each variable, set the build option to **Not available during build**, and keep **Available in the container**. For `SEPARE_SECRET_KEY`, set the interpolation to **Literal (keep $ characters as-is)**.
4. Save.

What each one does: [Environment variables](README.md#environment-variables). `private` is the right value here: Traefik reaches Separe from a private Docker address, and replaces any `X-Forwarded-For` a client sends with the address that connected to it.

Optional: `SEPARE_SUPERVISED=docker` lets a [restore from the Studio](../server-backups.md#restore-from-the-studio) restart the container itself. Coolify starts the container again when it exits. Without the variable, the Studio restores on the next start: restart the application in Coolify after the restore asks for it.

Do not set `SEPARE_HOST`, `SEPARE_PORT` or `SEPARE_DATA_DIR`. The image sets the address and the data directory (`0.0.0.0`, `/data`), and Separe listens on `4400`. All variables: [Configuration](../../reference/configuration.md).

### Why SEPARE_PUBLIC_URL

Coolify owns the domain and the certificate, so the address is pinned where the domain is set ([When to set SEPARE_PUBLIC_URL](../../reference/configuration.md#when-to-set-separe_public_url)):

- The setup token in the log already shows the `https://` address, and the first admin is created there.
- The wizard's **Site address** step shows the address as locked. Choose **Finish setup**.
- To move to another domain, change it on Coolify's **Domains** page and in `SEPARE_PUBLIC_URL`, and redeploy.

Without the variable, set the domain in the wizard's **Site address** step before the first upload. Traefik answers port 80 with a redirect to HTTPS: the check follows it, and **Skip the certificate** is turned on for you, because Coolify holds the certificate ([Behind a proxy that redirects to HTTPS](../site-address.md#behind-a-proxy-that-redirects-to-https)).

## 3. Persistent storage

1. Open **Persistent Storage** and choose **Add**.
2. Choose **Volume Mount** and fill in:
   - **Name:** `separe-data`
   - **Destination Path:** `/data`
3. Save.

Everything lives in `/data`: the database, uploaded media, the image cache and, without `SEPARE_SECRET_KEY`, the secret key ([Persistence and backups](../deployment.md#persistence-and-backups)). Without this volume, every deploy starts with an empty instance.

Coolify names the Docker volume `<application uuid>-separe-data`. A new volume takes the owner of `/data` from the image (the `node` user, uid 1000). A **Directory Mount** on a host path does not, so Separe gives the directory to uid 1000 on the first start.

## 4. One container at a time

1. Open **Advanced**.
2. Under **Container**, set **Container naming** to **Consistent name (no rolling updates)**.

The **Container Name Prefix** field does not turn rolling updates off. Only **Consistent name** does.

Coolify's default is a rolling update. It starts the new container next to the old one, waits until it is healthy, and only then stops the old one. Both containers then serve requests from the same database for 20 seconds or more.

Separe is a [single-instance server](../deployment.md#scaling). Each process keeps its own in-memory copy of the content, so the two would serve each other stale content. With a consistent name, Coolify stops the old container first. A deploy then answers `503` for about 6 seconds.

## 5. Deploy and sign in

1. Choose **Deploy** at the top of the application. Follow the build under **Deployment Logs**.

   The first build takes about two minutes on 2 vCPUs. At the end the log says "Using the custom healthcheck from the Dockerfile" and "New container is healthy".

2. Open **Runtime Logs** and find the one-time setup token:

   ```text
   First run: open https://cms.example.com/admin/ and enter this one-time setup token:
   ```

3. Open `https://cms.example.com/admin/` right away, enter the token, and follow the setup wizard ([First start](README.md#first-start)). The site address step is locked: choose **Finish setup**.
4. Check the instance. Open **Terminal**, connect to the Separe container, and run:

   ```bash
   separe-server doctor
   ```

A fresh instance reports no failures. **Network exposure** says `proxies trusted: private`. The warnings name what is still open, such as email and backups.

## Upgrades

1. Read the [changelog](../../../CHANGELOG.md) between your version and the new one.
2. Back up the volume ([Backups](#backups)). Migrations run on start and cannot be undone.
3. Open **Source** and set **Branch** to the new tag, `v<version>`.
4. Choose **Deploy**.

Coolify rebuilds when the branch changes, and the volume keeps the data. The build takes about two minutes. The site answers `503` for a few seconds while the container restarts.

**Rolling back** means restoring the volume backup and deploying the old tag. An old image on a database that newer migrations changed is not supported. Coolify's **Rollback** page starts older images without restoring data, so use it only between builds of the same version.

**Deploying from CI.** **Webhooks** shows the **Deploy Webhook**, a URL that redeploys the application ([Coolify: Deploy webhooks](https://coolify.io/docs/core/automation/deploy-webhooks)).

1. Turn on **Settings › Advanced › API Access**.
2. In **Keys & Tokens › API Tokens**, create a token with `deploy` checked. Untick `read`, which is checked by default.
3. Call the URL with the token:

   ```bash
   curl -X POST -H "Authorization: Bearer $COOLIFY_TOKEN" \
     "https://coolify.example.com/api/v1/deploy?uuid=<application uuid>&force=false"
   ```

## Backups

- **Separe's server backups and project snapshots** go to an off-server target ([Backups](README.md#backups)). Add `SEPARE_SUPERVISED=docker` to restore a server backup from the Studio ([2. Environment variables](#2-environment-variables)).
- **Coolify's storage backups** copy the whole volume with the container stopped: users, tokens, history and every project ([Coolify: Volume backups](https://coolify.io/docs/core/persistent-storage/storage-mounts/backups)).

To set up the volume backup:

1. Open the application's **Backups** page, then **Storage backups**, and choose **Add**. Pick the `separe-data` volume.
2. Set the frequency to daily, and keep a few local copies.
3. Set **Archive behavior** to **Stop containers during archive**.
4. Optional: copy the archives off the server, to S3, SFTP, FTPS or WebDAV. Add the target in Coolify's **Storages** first.

Stopping Separe gives a consistent copy of the database. For a small instance, the backup takes about 5 seconds, and the site answers `503` meanwhile. The archive is a `tar.gz` of the volume under `/data/coolify/backups/volumes/` on the server.

Coolify has no restore button. To restore an archive into the volume, run this on the server, with the application stopped in Coolify:

```bash
docker run --rm \
  -v <application uuid>-separe-data:/data \
  -v /data/coolify/backups/volumes:/backups:ro \
  debian:stable-slim \
  sh -c 'find /data -mindepth 1 -delete && tar xzpf /backups/<path to the archive> -C /data'
```

Then start the application again.

> [!WARNING]
> Coolify's Docker cleanup can delete unused volumes. In **Servers › Docker Cleanup › Advanced cleanup**, keep **Unused volumes** at **Keep unused volumes** (the default), and keep the application deployed.

## Postgres and S3

SQLite in the volume is the default and enough for most sites. To keep the data in Postgres instead ([Storage](../storage.md)):

1. In the same environment, choose **+ New**, then **PostgreSQL**, and start it.
2. Copy its **Postgres URL (internal)**. It looks like this:

   ```text
   postgres://separe:<password>@<database uuid>:5432/separe
   ```

3. Add it to the application's environment variables, before the first start:

   ```bash
   SEPARE_DATABASE_URL=postgres://separe:<password>@<database uuid>:5432/separe
   ```

4. Deploy. `/healthz` then answers `"database":"postgres"`.

Keep the `/data` volume: analytics, the caches and, without `SEPARE_SECRET_KEY`, the secret key stay on it ([What stays on the local disk](../storage.md#what-stays-on-the-local-disk)).

For media in S3-compatible storage, set `SEPARE_S3_URL` before the first upload ([S3-compatible media storage](../storage.md#s3-compatible-media-storage)). Coolify has service templates for MinIO, Garage, RustFS and SeaweedFS, or use your provider's object storage.

## Project hosts

[Project hosts](../project-hosts.md) give each project's API its own address, such as `https://w9zcn2uw.api.example.com/v1`.

1. Create a wildcard DNS record, `*.api.example.com`, for the server's address.
2. In the Studio, open **Server admin › Site address**, and set the base domain under **Project hosts**.
3. In Coolify, open **Domains** and choose **Add domain** for each project host, such as `w9zcn2uw.api.example.com`, with protocol `https` and port `4400`. Then redeploy.

Coolify gets one certificate for each host. Add the host when you create a project.

For many projects, one wildcard certificate is simpler. Let's Encrypt issues those only through a DNS challenge. Set up a DNS-challenge resolver in Coolify's proxy, then add a router for `*.api.example.com` ([Coolify: wildcard certificates](https://coolify.io/docs/core/networking/proxy/traefik/wildcard-certs)).

## Hardening and limits

The repository's `docker-compose.yml` runs Separe with a read-only root filesystem and no Linux capabilities. To do the same in Coolify, put these flags in **General › Custom Docker Options** and redeploy:

```text
--init --read-only --tmpfs /tmp:size=256m --cap-drop=ALL --cap-add=SETUID --cap-add=SETGID --security-opt=no-new-privileges
```

The container starts as `root` and switches to the `node` user (`SEPARE_RUN_AS=1000:1000` in the image). `SETUID` and `SETGID` are what the switch needs, and the server process has no capabilities left after it. Without them, Separe stops at the start and names the fix. A **Directory Mount** owned by `root` needs `--cap-add=CHOWN` too, for the first start.

To cap memory and CPU, open **Resource Limits**. For example, a memory limit of `1g` suits a small site.

## Troubleshooting

- **The deploy fails at the health check, or the container is "unhealthy".** Coolify's own **Healthcheck** is on. It replaces the image's check, and runs `curl` or `wget`, which the image does not have. Turn it off, and redeploy. Coolify then uses the image's check on `/healthz`.
- **The application cannot be created with a tag as the branch.** Coolify checks the branch name with GitHub. Create it with `main`, then set the tag on the **Source** page ([1. Create the application](#1-create-the-application)).
- **`502 Bad Gateway` or Traefik's "no available server".** **Ports exposes** is not `4400`, or the container is still starting. Check **Runtime Logs** for "Separe on http://localhost:4400".
- **Links, media URLs or the setup message show `http://localhost:4400`.** `SEPARE_PUBLIC_URL` is missing. Add it, and redeploy. For media uploaded before, see [Site address](../site-address.md).
- **A redirect loop (`ERR_TOO_MANY_REDIRECTS`).** A Cloudflare proxy in front uses SSL/TLS mode **Flexible**, and Coolify redirects its HTTP request back to HTTPS. Use **Full (strict)**.
- **Content is gone after a deploy.** The volume is missing, or it is mounted at another path. **Persistent Storage** must show a volume at `/data`. If the old container still exists, copy its data out before you remove it.
- **Sign-in history and rate limits show `10.0.x.x`.** `SEPARE_TRUSTED_PROXIES` is missing. `separe-server doctor` warns about it.
- **Edits disappear or reappear after a deploy.** Rolling updates are on, so two containers ran at once. Set **Consistent name (no rolling updates)** ([4. One container at a time](#4-one-container-at-a-time)), and redeploy.
- **No setup token in the log.** The first admin already exists, or `SEPARE_SETUP_TOKEN` is set. The token is printed at every start until the first admin exists.
- **No certificate.** The `A` record does not point at the server, port 80 is closed, or Let's Encrypt's rate limit for the name is used up. The proxy's log in Coolify (**Servers**, the server, **Proxy**) says which.

## Sources

Coolify's documentation for the steps on this page:

- [Installation](https://coolify.io/docs/start-with-self-hosted)
- [Public repositories](https://coolify.io/docs/applications/sources/public-repositories) and [Dockerfile build pack](https://coolify.io/docs/applications/builds/dockerfile)
- [Environment variables](https://coolify.io/docs/applications/configuration/environment-variables)
- [Persistent storage](https://coolify.io/docs/applications/configuration/persistent-storage)
- [Domains](https://coolify.io/docs/core/networking/domains)
- [Health checks](https://coolify.io/docs/applications/configuration/health-checks) and [Rolling updates](https://coolify.io/docs/applications/deployments/rolling-updates)
- [Custom Docker options](https://coolify.io/docs/applications/builds/custom-docker-options)
- [Deploy webhooks](https://coolify.io/docs/core/automation/deploy-webhooks)
- [Volume backups](https://coolify.io/docs/core/persistent-storage/storage-mounts/backups) and [Docker cleanup](https://coolify.io/docs/core/infrastructure/servers/automated-docker-cleanup)
