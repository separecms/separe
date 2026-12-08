---
updated: 2026-12-08
---

# Railway

This guide runs Separe on [Railway](https://railway.com) as a service that builds the repository's `Dockerfile` from a fork, with a volume at `/data`. Railway's edge ends TLS.

Other platforms and the steps they share: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Fork and pin the release](#1-fork-and-pin-the-release)
- [2. Create the service](#2-create-the-service)
- [3. Volume](#3-volume)
- [4. Variables](#4-variables)
- [5. Health check](#5-health-check)
- [6. Deploy and sign in](#6-deploy-and-sign-in)
- [7. Domain and HTTPS](#7-domain-and-https)
- [Updates](#updates)
- [Backups](#backups)
- [Postgres and a bucket](#postgres-and-a-bucket)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one service from a **GitHub repository** (your fork), one replica, and a volume at `/data`.
- **Build:** Railway builds the `Dockerfile` at the root of the repository. An image you build yourself works too ([Build the image yourself](README.md#build-the-image-yourself)).
- **Storage:** volumes, one per service. Railway mounts a volume as `root`. Separe gives it to its own user on the first start, and runs as that user.
- **Database and media:** SQLite and media on the volume. Railway Postgres and a Railway bucket work too, and need no volume.
- **Health check:** an HTTP check on `/healthz`, used while a deploy starts.
- **Free plan:** not a fit. It has no custom domains, a 0.5 GB volume, and services sleep after a few minutes without traffic. Use Hobby ($5 a month, 5 GB volumes) or Pro.

## What you need

- A Railway account on the Hobby or Pro plan.
- A GitHub account, for a fork of the repository ([why](#1-fork-and-pin-the-release)).
- A domain such as `cms.example.com`, where you can add `CNAME` and `TXT` records.

## 1. Fork and pin the release

Railway deploys a branch of a connected repository, not a tag. A service deploys right after you create it, so it must not start on `main`, which can hold unreleased migrations. Give it a branch that points at the release tag:

1. Fork `separecms/separe` on GitHub.
2. Create a `release` branch at the release tag in your fork. The latest tag is at the top of the [changelog](../../../CHANGELOG.md).

   ```bash
   git clone https://github.com/<you>/separe.git
   cd separe
   git fetch https://github.com/separecms/separe.git tag v<version>
   git push origin 'v<version>^{commit}:refs/heads/release'
   ```

## 2. Create the service

1. In Railway, create a project: **New Project**, then **Deploy from GitHub repo**.
2. Connect GitHub if Railway asks, and pick your fork.
3. Open the service's **Settings** right away:
   - Under **Source**, set the branch to `release`.
   - Under the region setting, pick the region closest to your editors, such as EU West (Amsterdam).
   - Keep the replicas at `1`.

Railway finds the `Dockerfile` at the root and builds it. The first build may start on the default branch before you change it. Cancel it on the **Deployments** tab, or let it fail: without the volume and the variables it keeps nothing.

## 3. Volume

1. Open the command palette (`⌘K`), or right-click the project canvas, and create a volume.
2. Attach it to the Separe service, with the mount path `/data`.

Railway mounts the volume as `root`. On the first start, Separe gives `/data` to its own user (uid `1000`), then runs as that user. Nothing to set.

A service with a volume cannot have replicas, and Railway stops the old deployment before it starts the new one.

## 4. Variables

1. Open the service's **Variables** tab, and choose **RAW Editor**.
2. Paste the [shared set](README.md#environment-variables):

   ```bash
   SEPARE_PUBLIC_URL=https://cms.example.com
   SEPARE_SECRET_KEY=<the generated key>
   SEPARE_TRUSTED_PROXIES=100.64.0.0/10
   ```

3. Save. Then open `SEPARE_SECRET_KEY`'s menu, and choose **Seal**. A sealed variable cannot be read back in the dashboard or the CLI.

What they do on Railway:

- **The port.** Railway gives the service a `PORT` variable, and Separe listens on it. Do not set `SEPARE_PORT`.
- **`SEPARE_TRUSTED_PROXIES=100.64.0.0/10`:** Railway's edge overwrites `X-Forwarded-For` and `X-Real-IP`. It does not document the address it connects from, and Railway's staff say the `100.64.0.0/10` range can change. [Check the client address](README.md#check-the-client-address) after the first sign-in, and again when the sessions show an address of Railway's.
- Railway passes service variables to the build when the `Dockerfile` declares an `ARG` of the same name. Do not add variables named like its `ARG`s, such as `NODE_IMAGE`.

## 5. Health check

1. In the service's **Settings**, set the health check path to `/healthz`.

Railway calls it while a new deployment starts, and switches traffic once it answers `200`. It does not check the service after that. Railway sends the check with the host name `healthcheck.railway.app`. Do not set `SEPARE_ALLOWED_HOSTS`, or add that name to it.

## 6. Deploy and sign in

1. Choose **Deploy**. The first build takes a few minutes.
2. Open the deployment's **Deploy Logs**, and read the setup token right away.
3. Under **Settings › Networking**, choose **Generate Domain** for a first address. Pick the port Railway offers: the one Separe listens on.
4. Follow [First start](README.md#first-start).

To run the doctor in the container, use the Railway CLI with an SSH key registered at Railway:

```bash
railway ssh -- separe-server doctor
```

## 7. Domain and HTTPS

1. Under **Settings › Networking**, choose **+ Custom Domain**, enter `cms.example.com`, and pick the same port as for the generated domain.
2. At your DNS provider, add both records Railway shows: the `CNAME` and the `TXT` record. Without the `TXT` record, Railway answers `404`.
3. Wait for the certificate. Railway issues it from Let's Encrypt, usually within an hour.

`SEPARE_PUBLIC_URL` must match the domain. Hobby allows two custom domains per service.

## Updates

Follow [Updates](README.md#updates). On Railway:

1. Back up: make a volume backup on the service's **Backups** tab, or a server backup.
2. Move `release` to the new tag:

   ```bash
   git fetch https://github.com/separecms/separe.git tag v<version>
   git push --force origin 'v<version>^{commit}:refs/heads/release'
   ```

3. Railway builds and deploys the push.

With a volume, Railway stops the old deployment first. The site is down for the restart, even with a health check.

Railway's **Rollback** starts an older build on the current volume. Use it only between builds of the same version.

## Backups

- **Railway's volume backups**, on the service's **Backups** tab: daily (kept 6 days), weekly (27 days) and monthly (89 days), plus backups by hand. **Restore** stages the backup, and the next deploy applies it. Wiping a volume deletes its backups too.
- **Separe's server backups and project snapshots** to an off-server target ([Backups](README.md#backups)). Railway restarts a service that exits with an error, so `SEPARE_SUPERVISED=docker` lets the Studio restore a server backup.

## Postgres and a bucket

Run without a volume ([Without a persistent disk](README.md#without-a-persistent-disk)):

1. Add Postgres to the project: **+ New**, then **Database**, then **PostgreSQL**.
2. Add a bucket: **Create**, then **Bucket**, in the region of the service. Its **Credentials** tab shows the bucket name, the keys and the endpoint.
3. Set the variables, with a reference to the database:

   ```bash
   SEPARE_DATABASE_URL=${{Postgres.DATABASE_URL}}
   SEPARE_S3_URL=s3://<access key>:<secret>@<endpoint host>/<bucket>?region=auto
   ```

   The endpoint host is the one on the **Credentials** tab, such as `t3.storageapi.dev`, without `https://`.

Railway buckets are private, which is what Separe expects: it serves media itself. Without a volume, Railway keeps zero-downtime deploys, so two Separe processes share the database for a moment at each deploy ([One instance](README.md#one-instance)).

## Limits

- **No tags from Git.** Railway deploys a branch of a connected repository. The `release` branch stands in for the tag.
- **One replica.** A service with a volume cannot have more. Without a volume, keep it at one yourself.
- **Requests** must finish uploading within 5 minutes. A large upload on a slow line can hit that.

## Troubleshooting

- **The deployment never becomes healthy.** The health check path is wrong, or `SEPARE_PORT` is set to a port Railway does not route to. Remove `SEPARE_PORT`.
- **The custom domain answers `404`.** The `TXT` record is missing, or the domain's port is not the one Separe listens on.
- **Railway builds `main` instead of the release.** The service's branch is not `release` (**Settings › Source**).
- **The log says "`/data` is not writable by uid 1000".** The container was started as another user. Remove the `RAILWAY_RUN_UID` variable if the service has one.
- **Sessions show a `100.64.` address instead of yours.** Railway's edge connects from another range now. Add it to `SEPARE_TRUSTED_PROXIES`.

## Sources

Railway's documentation for the steps on this page:

- [Deploy from GitHub](https://docs.railway.com/quick-start) and [Dockerfiles](https://docs.railway.com/builds/dockerfiles)
- [Volumes](https://docs.railway.com/volumes), [Volume reference](https://docs.railway.com/volumes/reference) and [Volume backups](https://docs.railway.com/volumes/backups)
- [Variables](https://docs.railway.com/variables) and [Variables reference](https://docs.railway.com/variables/reference)
- [Health checks](https://docs.railway.com/deployments/healthchecks)
- [Domains](https://docs.railway.com/networking/domains/working-with-domains) and [Public networking limits](https://docs.railway.com/networking/public-networking/specs-and-limits)
- [Deployment teardown and overlap](https://docs.railway.com/deployments/deployment-teardown)
- [PostgreSQL](https://docs.railway.com/databases/postgresql) and [Storage buckets](https://docs.railway.com/storage-buckets)
- [Plans](https://docs.railway.com/pricing/plans) and [Free plan](https://docs.railway.com/pricing/free-plan)
- [Regions](https://docs.railway.com/deployments/regions) and [railway ssh](https://docs.railway.com/cli/ssh)
