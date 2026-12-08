---
updated: 2026-12-08
---

# Easypanel

This guide runs Separe as an app service in [Easypanel](https://easypanel.io), a server control panel on your own server. Easypanel builds the image from the repository's `Dockerfile` with Docker Buildx, runs it as a Docker Swarm service, and its Traefik proxy gets the Let's Encrypt certificate.

For a plain server without a platform, use the [Install script](../install-script.md) or a [server provider guide](../providers/README.md) instead. Other platforms and the steps they share: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Create the app service](#1-create-the-app-service)
- [2. Environment](#2-environment)
- [3. Storage](#3-storage)
- [4. One container at a time](#4-one-container-at-a-time)
- [5. Domain](#5-domain)
- [6. Deploy and sign in](#6-deploy-and-sign-in)
- [Upgrades](#upgrades)
- [Backups](#backups)
- [Postgres and S3](#postgres-and-s3)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one app service with the **Git** source and the **Dockerfile** build, a volume at `/data`, the domain on port `4400`, and **Zero downtime** off.
- **Storage:** volumes on the server's disk. Easypanel keeps a volume as a directory owned by `root`. Separe gives it to its own user on the first start ([3. Storage](#3-storage)).
- **Database and media:** SQLite and media on the volume. Easypanel's Postgres service works too.
- **Health check:** the image's own `HEALTHCHECK` on `/healthz`. Easypanel has no health check setting of its own.
- **Free tier:** Easypanel's free license allows up to 3 projects on a server. Separe needs one.

## What you need

- **A server with Easypanel.** Install it as [Easypanel's docs](https://easypanel.io/docs) describe, as `root` on a fresh Ubuntu server with at least 2 GB of memory. Ports 80 and 443 must be free.

  ```bash
  curl -sSL https://get.easypanel.io | sh
  ```

  Then open `http://<server-ip>:3000` and create the admin account.

- **Size:** 2 vCPUs and 4 GB. The image build needs more memory than running Separe. A 2 GB server works with 2 GB of swap ([Prepare the server](../providers/common-steps.md#prepare-the-server)).
- **A domain** such as `cms.example.com`, with an `A` record for the server's address ([DNS records](../providers/common-steps.md#dns-records)).
- **SSH access** to the server, to check the volume's mount.
- **The release tag** to deploy, `v<version>`. The latest one is at the top of the [changelog](../../../CHANGELOG.md).

## 1. Create the app service

1. In Easypanel, create a project, for example `separe`.
2. In the project, choose **New Service**, then **App**. Name it `separe`.
3. Under **Source**, choose **Git** and fill in:
   - **Repository URL:** `https://github.com/separecms/separe.git`
   - **Branch:** the release tag, `v<version>`
   - **Build Path:** `/`

   Save.
4. Under **Build**, choose **Dockerfile**, with the file `Dockerfile`. Save. Do not deploy yet.

## 2. Environment

1. Open the **Environment** tab, and paste the [shared set](README.md#environment-variables):

   ```bash
   SEPARE_PUBLIC_URL=https://cms.example.com
   SEPARE_SECRET_KEY=<the generated key>
   SEPARE_TRUSTED_PROXIES=private
   ```

2. Save.

Traefik reaches Separe over the Swarm network, on a private `10.` address, so `private` trusts it. Easypanel passes every variable to the build as a build argument too. Do not add variables named like the `Dockerfile`'s `ARG`s, such as `NODE_IMAGE`.

## 3. Storage

1. Open the **Storage** tab, and add a **Volume** mount:
   - **Name:** `data`
   - **Mount Path:** `/data`
2. Save.

Easypanel keeps the volume as a directory on the server, owned by `root`. On the first start, Separe gives `/data` to its own user (uid `1000`, mode `0700`), then runs as that user. The log says so once:

```text
  /data belonged to another user: gave 1 entry to 1000:1000
```

To check that the service mounts that directory, once it has deployed, run this over SSH, with your project and service names:

```bash
sudo docker service inspect separe_separe --format '{{json .Spec.TaskTemplate.ContainerSpec.Mounts}}'
```

Everything lives in `/data`: the database, uploaded media, the image cache and, without `SEPARE_SECRET_KEY`, the secret key. Without the volume, every deploy starts with an empty instance.

## 4. One container at a time

1. Open **Advanced**, then the deploy settings.
2. Keep **Replicas** at `1`.
3. Turn **Zero downtime** off. Save.

With zero downtime on (the default), Swarm starts the new container before it stops the old one. Both then serve requests from the same database for a few seconds ([One instance](README.md#one-instance)). With it off, a deploy answers `502` for a few seconds instead.

## 5. Domain

1. Open the **Domains** tab, and add `cms.example.com` with HTTPS on.
2. Set the domain's port to `4400`. The default is `80`, where Separe does not listen.
3. Save.

Traefik gets the certificate from Let's Encrypt.

## 6. Deploy and sign in

1. Choose **Deploy**. The first build takes a few minutes on 2 vCPUs.
2. Open the service's logs, and read the setup token right away.
3. Follow [First start](README.md#first-start). The service's console runs the doctor:

   ```bash
   separe-server doctor
   ```

   A fresh instance reports no failures. **Network exposure** says `proxies trusted: private`.

4. [Check the client address](README.md#check-the-client-address). If the session shows a `10.` address, Easypanel's Traefik does not pass the client's address through, and rate limits and the firewall see the proxy.

## Upgrades

Follow [Updates](README.md#updates). On Easypanel:

1. Back up the volume ([Backups](#backups)).
2. Under **Source**, set **Branch** to the new tag, `v<version>`. Save.
3. Choose **Deploy**.

**Enable Auto Deploy** works only with the GitHub source, and deploys pushes to a branch. For a release tag, deploy by hand, or call the **Deployment Trigger** URL from the **Deployments** tab.

## Backups

- **Separe's server backups and project snapshots** go to an off-server target ([Backups](README.md#backups)). Easypanel starts the container again when it exits, so `SEPARE_SUPERVISED=docker` lets the Studio restore a server backup.
- **Easypanel's volume backups** sync a volume to a storage provider with rclone ([Easypanel: Volume backups](https://easypanel.io/docs/backups/volumes)). It is a mirror of a running database, not a snapshot, and Easypanel has no restore button. Treat it as a second copy, next to Separe's own backups.

## Postgres and S3

1. In the project, add a **Postgres** service, and copy its internal connection URL.
2. Add it to the app's environment, before the first start:

   ```bash
   SEPARE_DATABASE_URL=postgres://<user>:<password>@<internal host>:5432/<database>
   ```

3. For media in S3-compatible storage, set `SEPARE_S3_URL` before the first upload ([S3-compatible media storage](../storage.md#s3-compatible-media-storage)).

Keep the `/data` volume: analytics, the caches and, without `SEPARE_SECRET_KEY`, the secret key stay on it ([What stays on the local disk](../storage.md#what-stays-on-the-local-disk)).

## Limits

- **Resources:** memory in MB and CPU in cores, under **Advanced**. `0` means no limit.
- **No read-only root filesystem** option. Separe runs as the unprivileged `node` user either way.
- **The client address** depends on how Easypanel publishes Traefik's ports. Check it after the first sign-in.

## Troubleshooting

- **The log says "Separe cannot start: /data is not writable by uid 1000", or the container restarts at once.** The volume is read-only, or the container cannot change its owner. Check the service's mounts ([3. Storage](#3-storage)).
- **`502 Bad Gateway` or Traefik's `404`.** The domain's port is not `4400`, or the container is still starting.
- **Edits disappear or reappear after a deploy.** **Zero downtime** is on, so two containers ran at once.
- **Links or media URLs show `http://localhost:4400`.** `SEPARE_PUBLIC_URL` is missing. Add it, and deploy.

## Sources

Easypanel's documentation for the steps on this page:

- [Installation](https://easypanel.io/docs)
- [App service](https://easypanel.io/docs/services/app)
- [Builders](https://easypanel.io/docs/builders)
- [Volume backups](https://easypanel.io/docs/backups/volumes)
- [The app API](https://easypanel.io/docs/api/services/app/updateAppDeploy): the zero-downtime and port defaults
- [Pricing](https://easypanel.io/pricing)
