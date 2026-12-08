---
updated: 2026-12-08
---

# Render

This guide runs Separe on [Render](https://render.com) as a Docker web service with a persistent disk at `/data`. Render builds the image from the repository's `Dockerfile` with BuildKit, and its load balancer ends TLS.

Other platforms and the steps they share: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Fork and pin the release](#1-fork-and-pin-the-release)
- [2. Create the web service](#2-create-the-web-service)
- [3. Disk, variables and health check](#3-disk-variables-and-health-check)
- [4. Deploy and sign in](#4-deploy-and-sign-in)
- [5. Domain and HTTPS](#5-domain-and-https)
- [Updates](#updates)
- [Backups](#backups)
- [Postgres and S3](#postgres-and-s3)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one web service with the **Docker** language, one instance, and a disk at `/data`.
- **Storage:** persistent disks, on paid instance types only. A service with a disk cannot scale to more instances, and Render stops the old instance before it starts the new one.
- **Database and media:** SQLite and media on the disk. Render Postgres works too, with media in an S3-compatible bucket elsewhere: Render has no object storage.
- **Health check:** an HTTP check on `/healthz`, set in the service settings.
- **Free tier:** not a fit. Free web services cannot have a disk, lose their file system when they spin down after 15 minutes without traffic, and free Postgres databases expire after 30 days.
- **Price:** the smallest paid instance (512 MB) and a 10 GB disk cost about $10 a month.

## What you need

- A Render account with a payment method.
- A GitHub account, for a fork of the repository ([why](#1-fork-and-pin-the-release)).
- A domain such as `cms.example.com`, where you can add a `CNAME` record.

## 1. Fork and pin the release

Render deploys branches, not tags. A service deploys right after you create it, so it must not start on `main`, which can hold unreleased migrations. Give it a branch that points at the release tag:

1. Fork `separecms/separe` on GitHub.
2. Create a `release` branch at the release tag in your fork. The latest tag is at the top of the [changelog](../../../CHANGELOG.md).

   ```bash
   git clone https://github.com/<you>/separe.git
   cd separe
   git fetch https://github.com/separecms/separe.git tag v<version>
   git push origin 'v<version>^{commit}:refs/heads/release'
   ```

With a fork, Render deploys every push to `release` by itself. Its **Public Git Repository** option needs no fork, but then it only deploys a branch, by hand.

## 2. Create the web service

1. In the Render dashboard, choose **New**, then **Web Service**.
2. Under **Git Provider**, connect GitHub and pick your fork.
3. Fill in:
   - **Name:** for example `separe`.
   - **Region:** the one closest to your editors, such as Frankfurt. It cannot be changed later.
   - **Branch:** `release`.
   - **Language:** `Docker`.
   - **Dockerfile Path:** `./Dockerfile`. Leave the Docker build context at the repository root.
4. Pick a paid instance type. 512 MB is enough to start. 2 GB leaves room for several projects.

Do not choose **Deploy** yet. Open **Advanced** first.

## 3. Disk, variables and health check

Under **Advanced**:

1. **Add disk:**
   - **Mount Path:** `/data`
   - **Size:** `10` GB. A disk can grow later, never shrink.
2. **Environment variables.** Add the [shared set](README.md#environment-variables):

   ```bash
   SEPARE_PUBLIC_URL=https://cms.example.com
   SEPARE_SECRET_KEY=<the generated key>
   SEPARE_TRUSTED_PROXIES=private
   ```

   - **The port.** Render sets `PORT` (`10000` by default) and sends traffic there. Separe listens on it. Do not set `SEPARE_PORT`.
   - **`SEPARE_TRUSTED_PROXIES=private`:** Render's proxy reaches the service from a private address. Render does not document it, so [check the client address](README.md#check-the-client-address) after the first sign-in. If it shows a Cloudflare address, add [Cloudflare's IP ranges](https://www.cloudflare.com/ips/) to the list.
   - Render passes every environment variable to the build as a build argument too. Do not add variables named like the `Dockerfile`'s `ARG`s, such as `NODE_IMAGE` or `TARGETARCH`.

3. **Health Check Path:** `/healthz`.
4. Choose **Deploy Web Service**.

## 4. Deploy and sign in

1. Follow the build on the **Events** page. The first build takes a few minutes.
2. Open **Logs**, and read the setup token right away.
3. Follow [First start](README.md#first-start). Until the domain works, the Studio is at `https://<name>.onrender.com/admin/`.

Check the instance in the Studio under **Server admin › Health**. The **Shell** page of a paid service also runs the doctor:

```bash
separe-server doctor
```

## 5. Domain and HTTPS

1. In the service's **Settings**, under **Custom Domains**, choose **Add Custom Domain**, and enter `cms.example.com`.
2. At your DNS provider, add a `CNAME` record from `cms.example.com` to `<name>.onrender.com`. Remove any `AAAA` record for the name.
3. Choose **Verify**. Render issues the certificate.

`SEPARE_PUBLIC_URL` must match the domain. To move to another domain, add it, change the variable, and deploy.

## Updates

Follow [Updates](README.md#updates). On Render:

1. Back up: Render's daily disk snapshot is one copy. Make a server backup too ([Backups](#backups)).
2. Move `release` to the new tag:

   ```bash
   git fetch https://github.com/separecms/separe.git tag v<version>
   git push --force origin 'v<version>^{commit}:refs/heads/release'
   ```

3. Render builds and deploys the push. With a disk, it stops the old instance first, so the site is down for the restart.

Render's **Rollback** starts an older build on the current disk. Use it only between builds of the same version.

## Backups

- **Render's disk snapshots:** automatic every 24 hours, kept 7 days. Restore one from the service's **Disk** page. A restore replaces the whole disk.
- **Separe's server backups and project snapshots** to an off-server target ([Backups](README.md#backups)). Render starts the service again when the process exits, and the disk keeps the restore marker, so `SEPARE_SUPERVISED=docker` lets the Studio restore a server backup.

## Postgres and S3

To run without a disk ([Without a persistent disk](README.md#without-a-persistent-disk)):

1. Create a paid Render Postgres database in the same region. The free one expires after 30 days.
2. Copy its **Internal Database URL** from the database's **Connect** menu.
3. Create a bucket at an S3-compatible provider, such as Cloudflare R2 ([Examples by provider](../storage.md#examples-by-provider)).
4. Add both URLs to the service's environment, before the first start:

   ```bash
   SEPARE_DATABASE_URL=postgresql://separe:<password>@<internal host>/separe
   SEPARE_S3_URL=s3://<key>:<secret>@<account>.r2.cloudflarestorage.com/<bucket>?region=auto
   ```

Without a disk, Render keeps zero-downtime deploys: the new instance takes traffic, and the old one gets `SIGTERM` about 60 seconds later. Two Separe processes then share the database for that minute ([One instance](README.md#one-instance)).

## Limits

- **One instance.** Keep the instance count at 1, and do not turn on autoscaling.
- **No tags.** Render deploys a branch, or one commit by hand. The `release` branch stands in for the tag.
- **The disk's owner** is not documented. Separe gives `/data` to its own user (uid `1000`) when it starts, whoever owns the new disk.
- **The disk** is not available during the build, in the pre-deploy command or in one-off jobs.
- **Email:** free services cannot send on ports 25, 465 and 587. Port 25 is blocked on every service. Use port 587 on a paid service, or an email API ([Email](../email.md)).

## Troubleshooting

- **The deploy fails with "no open ports detected", or the health check times out.** `SEPARE_PORT` is set, or `PORT` was changed after the service was created. Remove `SEPARE_PORT`, and let Render's `PORT` decide.
- **Content is gone after a deploy.** The disk is missing, or mounted at another path. The **Disk** page must show `/data`.
- **Links or media URLs show `http://localhost:4400`.** `SEPARE_PUBLIC_URL` is missing. Add it, and deploy.
- **Sessions show a `10.` or Cloudflare address instead of yours.** See `SEPARE_TRUSTED_PROXIES` in [3. Disk, variables and health check](#3-disk-variables-and-health-check).
- **The site sleeps.** The service is on the free instance type. Pick a paid one.

## Sources

Render's documentation for the steps on this page:

- [Web services](https://render.com/docs/web-services) and [Docker](https://render.com/docs/docker)
- [Persistent disks](https://render.com/docs/disks)
- [Environment variables](https://render.com/docs/configure-environment-variables)
- [Custom domains](https://render.com/docs/custom-domains)
- [Health checks](https://render.com/docs/health-checks)
- [Deploys](https://render.com/docs/deploys) and [Rollbacks](https://render.com/docs/rollbacks)
- [Free instances](https://render.com/docs/free) and [Pricing](https://render.com/pricing)
- [Postgres](https://render.com/docs/postgresql-creating-connecting)
- [Regions](https://render.com/docs/regions) and [SSH and Shell](https://render.com/docs/ssh)
