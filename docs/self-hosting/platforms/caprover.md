---
updated: 2026-12-08
---

# CapRover

This guide runs Separe as an app in [CapRover](https://caprover.com), a self-hosted platform on your own server. CapRover builds the image from the repository's `Dockerfile`, runs it as a Docker Swarm service, and its nginx gets the Let's Encrypt certificate.

Other platforms and the steps they share: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Create the app](#1-create-the-app)
- [2. Persistent directory](#2-persistent-directory)
- [3. Environment and port](#3-environment-and-port)
- [4. Deploy the release](#4-deploy-the-release)
- [5. Domain and HTTPS](#5-domain-and-https)
- [6. First start](#6-first-start)
- [Updates](#updates)
- [Backups](#backups)
- [Postgres and S3](#postgres-and-s3)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one app with **Has Persistent Data**, a persistent directory at `/data`, **Container HTTP Port** `4400`, and one instance.
- **Version:** any current CapRover. Before 1.15.0 it builds with Docker's legacy builder, which builds the `Dockerfile` too.
- **Storage:** Docker volumes on the server. CapRover stops the old container before it starts the new one when an app has a volume, so deploys never overlap.
- **Database and media:** SQLite and media on the volume. A Postgres one-click app works too.
- **Health check:** the image's own `HEALTHCHECK` on `/healthz`. CapRover has no health check setting, and uses the image's.
- **Cost:** CapRover is free and open source. You pay for the server.

## What you need

- **A server with CapRover.** Install it as [CapRover's docs](https://caprover.com/docs/get-started) describe, on Ubuntu 24.04 with ports 80, 443 and 3000 open, and a wildcard DNS record such as `*.apps.example.com` for the server:

  ```bash
  curl -fsSL https://get.caprover.com -o caprover-install.sh
  sudo bash caprover-install.sh
  ```

  Then open `http://<server-ip>:3000`, sign in with the default password `captain42`, change it, and set the root domain.

- **Size:** 2 vCPUs and 4 GB. The image build needs more memory than running Separe. A 2 GB server works with 2 GB of swap ([Prepare the server](../providers/common-steps.md#prepare-the-server)).
- **A domain** for Separe, such as `cms.example.com`, with an `A` record for the server's address ([DNS records](../providers/common-steps.md#dns-records)).
- **The release tag** to deploy, `v<version>`. The latest one is at the top of the [changelog](../../../CHANGELOG.md).

## 1. Create the app

1. Open **Apps**, and choose **Create App**.
2. Name it `separe`.
3. Tick **Has Persistent Data**. CapRover allows volumes only on apps created with it, and it cannot be turned on later.
4. Create the app.

## 2. Persistent directory

1. Open the app, then **App Configs**.
2. Under **Persistent Directories**, choose **Add Persistent Directory**:
   - **Path in App:** `/data`
   - **Label:** `separe-data`
3. Choose **Save & Restart**.

A label makes CapRover create a Docker named volume. A new named volume takes the owner of `/data` from the image (uid `1000`). With **Set specific host path**, Separe gives the host directory to uid `1000` on the first start.

## 3. Environment and port

1. Still in **App Configs**, under **Environment Variables**, choose **Bulk Edit**, and paste the [shared set](README.md#environment-variables):

   ```bash
   SEPARE_PUBLIC_URL=https://cms.example.com
   SEPARE_SECRET_KEY=<the generated key>
   SEPARE_TRUSTED_PROXIES=private
   ```

2. Keep **Instance Count** at `1`.
3. Choose **Save & Restart**.
4. Open **HTTP Settings**, set **Container HTTP Port** to `4400`, and save.

CapRover's nginx publishes ports 80 and 443 on the host, so it sees the visitor's address. It reaches Separe over its Docker network, on a private `10.` address, and appends the visitor to `X-Forwarded-For`. So `private` is right.

CapRover passes every variable to the build as a build argument too. Do not add variables named like the `Dockerfile`'s `ARG`s, such as `NODE_IMAGE`.

## 4. Deploy the release

The **Deployment** tab offers several methods. Two fit a public repository at a release tag.

**Upload the release tarball** (method 2, nothing to install):

1. Download the release's source archive:

   ```bash
   curl -fsSLO https://github.com/separecms/separe/archive/refs/tags/v<version>.tar.gz
   ```

2. On the **Deployment** tab, under **Method 2: Tarball**, upload `v<version>.tar.gz`.

The repository has no `captain-definition` file. CapRover then builds the `Dockerfile` at the root of the archive.

**From the repository** (method 3, redeploys with a webhook):

1. Under **Method 3: Deploy from Github/Bitbucket/Gitlab**, fill in:
   - **Repository:** `github.com/separecms/separe`
   - **Branch:** the release tag, `v<version>`. CapRover clones with `git clone -b`, which takes a tag.
   - **Username** and **Password:** CapRover asks for them even for a public repository. Use your GitHub user name and a fine-grained personal access token with read access to public repositories only.
2. Save, and choose **Force Build**.

Follow the build log on the same tab. The first build takes a few minutes on 2 vCPUs.

## 5. Domain and HTTPS

1. Open **HTTP Settings**.
2. Under **Connect New Domain**, enter `cms.example.com`, and connect it.
3. Choose **Enable HTTPS**. CapRover gets the certificate from Let's Encrypt.
4. Turn on **Force HTTPS by redirecting all HTTP traffic to HTTPS**, and save.

## 6. First start

1. Open the app's logs on the **Deployment** tab, and read the setup token right away.
2. Follow [First start](README.md#first-start).
3. Run the doctor in the container, on the server:

   ```bash
   sudo docker exec -it "$(sudo docker ps -q -f name=srv-captain--separe)" \
     separe-server doctor
   ```

## Updates

Follow [Updates](README.md#updates). On CapRover:

1. Back up ([Backups](#backups)).
2. Deploy the new tag: upload its tarball, or set **Branch** to the new tag and choose **Force Build**.

CapRover stops the old container, then starts the new one. The site answers `502` for a few seconds.

**Version History** on the **Deployment** tab can revert to an older build. It does not restore data, so use it only between builds of the same version.

## Backups

CapRover's **Create Backup** saves CapRover's own configuration. It does not include app volumes.

- **Separe's server backups and project snapshots** to an off-server target ([Backups](README.md#backups)). CapRover starts the container again when it exits, so `SEPARE_SUPERVISED=docker` lets the Studio restore a server backup.
- **A copy of the volume,** with the app stopped, works as in [Deployment: Backing up the volume](../deployment.md#backing-up-the-volume). The volume is named after its label, `separe-data`.

## Postgres and S3

1. Install Postgres from **Apps › One-Click Apps/Databases**. Its internal host name is `srv-captain--<app name>`.
2. Add the URL to Separe's environment, before the first start:

   ```bash
   SEPARE_DATABASE_URL=postgres://<user>:<password>@srv-captain--<postgres app name>:5432/<database>
   ```

3. For media in S3-compatible storage, set `SEPARE_S3_URL` before the first upload ([S3-compatible media storage](../storage.md#s3-compatible-media-storage)).

Keep the `/data` volume for the image cache and analytics.

## Limits

- **One instance.** CapRover allows more instances of an app with persistent data, with a warning. Keep it at `1` ([One instance](README.md#one-instance)).
- **Resource limits** have no field. Set them in **Service Update Override**, as Docker service YAML ([CapRover: Service Update Override](https://caprover.com/docs/applications/advanced)).
- **Uploads:** CapRover's nginx accepts bodies up to 500 MB per app, above Separe's default upload limits.

## Troubleshooting

- **"Missing required Github/BitBucket/Gitlab field".** Method 3 needs a user name and a token, even for a public repository. Upload the tarball instead.
- **"Cannot set volumes for a non-persistent container".** The app was created without **Has Persistent Data**. Create it again with the box ticked.
- **`502 Bad Gateway`.** **Container HTTP Port** is not `4400`, or the container is still starting.
- **Links or media URLs show `http://localhost:4400`.** `SEPARE_PUBLIC_URL` is missing. Add it, and choose **Save & Restart**.

## Sources

CapRover's documentation for the steps on this page:

- [Getting started](https://caprover.com/docs/get-started)
- [Deployment methods](https://caprover.com/docs/deployments)
- [Persistent apps](https://caprover.com/docs/data-persistence)
- [Domains and HTTPS](https://caprover.com/docs/domains)
- [Scaling: instances, update order and health checks](https://caprover.com/docs/scaling)
- [Service Update Override](https://caprover.com/docs/applications/advanced)
- [Backups](https://caprover.com/docs/data-persistence/backup-data)
- [Release notes: BuildKit by default in 1.15.0](https://github.com/caprover/caprover/issues/1582)
