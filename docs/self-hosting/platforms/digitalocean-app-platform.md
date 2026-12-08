---
updated: 2026-12-08
---

# DigitalOcean App Platform

This guide runs Separe on [DigitalOcean App Platform](https://www.digitalocean.com/products/app-platform) with a Managed PostgreSQL database and a Spaces bucket. App Platform builds the repository's `Dockerfile` from a fork. It has no persistent volumes, so Separe cannot keep its data on the container's disk there.

Prefer SQLite on a disk? Use a Droplet instead: [DigitalOcean](../providers/digitalocean.md). It is simpler and cheaper.

Other platforms and the steps they share: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Fork and pin the release](#1-fork-and-pin-the-release)
- [2. Database and bucket](#2-database-and-bucket)
- [3. Create the app](#3-create-the-app)
- [4. Environment variables](#4-environment-variables)
- [5. Health check and size](#5-health-check-and-size)
- [6. Deploy and sign in](#6-deploy-and-sign-in)
- [7. Domain and HTTPS](#7-domain-and-https)
- [Updates](#updates)
- [Backups](#backups)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one web service built from the `Dockerfile` of your fork, one instance with a fixed size, HTTP port `4400`, a health check on `/healthz`, `SEPARE_DATABASE_URL`, `SEPARE_DATABASE_CA` and `SEPARE_S3_URL`.
- **Storage:** none. "App Platform does not support volumes", and the local file system is reset at every deploy and limited to 4 GiB.
- **Database and media:** Managed PostgreSQL and Spaces. Both are required ([Without a persistent disk](README.md#without-a-persistent-disk)).
- **Build:** App Platform builds the `Dockerfile` of a branch. It deploys branches, not tags, so a `release` branch in your fork points at the release. An image you build yourself works too ([Build the image yourself](README.md#build-the-image-yourself)).
- **Database TLS:** verified, with the database's CA certificate in `SEPARE_DATABASE_CA`.
- **Client addresses:** from App Platform's `do-connecting-ip` header, with `SEPARE_TRUSTED_PROXIES=digitalocean`.
- **Price:** about $10 a month for a 1 GB instance, plus the database (from $7 a month for a development database, from $15 for a managed cluster) and Spaces ($5 a month).

## What you need

- A DigitalOcean account.
- A GitHub account, for a fork of the repository ([why](#1-fork-and-pin-the-release)).
- A domain such as `cms.example.com`.

## 1. Fork and pin the release

App Platform deploys a branch, not a tag. Give it a branch that points at the release tag, so it never builds `main`, which can hold unreleased migrations:

1. Fork `separecms/separe` on GitHub.
2. Create a `release` branch at the release tag in your fork. The latest tag is at the top of the [changelog](../../../CHANGELOG.md).

   ```bash
   git clone https://github.com/<you>/separe.git
   cd separe
   git fetch https://github.com/separecms/separe.git tag v<version>
   git push origin 'v<version>^{commit}:refs/heads/release'
   ```

## 2. Database and bucket

1. **Database.** In the control panel, create a **PostgreSQL** database cluster in the region you will run the app in, such as Frankfurt (`fra1`). A development database added to the app works for trying it out. A managed cluster has backups and point-in-time recovery, so use it in production.
2. **Bucket.** Create a Spaces bucket in the same region, such as `acme-separe-media`. Keep it private: Separe serves media itself.
3. **Key.** Under **Spaces Object Storage › Access Keys**, create a key limited to that bucket. Copy the access key and the secret.

## 3. Create the app

1. Choose **Create**, then **App Platform**.
2. Pick **GitHub**, connect it if DigitalOcean asks, and choose your fork with the branch `release`.
3. App Platform finds the `Dockerfile` at the root. Set the component to a **Web Service**, with the HTTP port `4400`.
4. Attach the database: add the cluster or a development database as a resource of the app. Name it `db`.
5. Pick the same region as the database and the bucket.

Do not create the app yet. Set the variables first.

## 4. Environment variables

Add these to the web service, as run-time variables. Mark the two URLs and the secret key **Encrypt**:

```bash
SEPARE_PUBLIC_URL=https://cms.example.com
SEPARE_SECRET_KEY=<the generated key>
SEPARE_TRUSTED_PROXIES=digitalocean
SEPARE_DATABASE_URL=${db.DATABASE_URL}
SEPARE_DATABASE_CA=${db.CA_CERT}
SEPARE_S3_URL=s3://<key>:<secret>@fra1.digitaloceanspaces.com/acme-separe-media?region=fra1
SEPARE_IMAGE_CACHE_MB=1024
```

- **`SEPARE_DATABASE_URL`** is the attached database's ready-made URL, which ends in `sslmode=require`. With trusted sources on, the cluster accepts connections from the app only.
- **`SEPARE_DATABASE_CA`** is the database's CA certificate, which App Platform fills in from `${db.CA_CERT}`. DigitalOcean signs its database certificates with a CA of its own, which the image does not trust. With the CA, Separe checks the certificate and the host name ([Storage: TLS](../storage.md#tls)).
- **`SEPARE_TRUSTED_PROXIES=digitalocean`** trusts App Platform's proxy on its private address. Separe then takes the visitor's address from the `do-connecting-ip` header: the right-most `X-Forwarded-For` entry is App Platform's ingress ([Trusted proxies](../security.md#trusted-proxies)).
- **`SEPARE_SECRET_KEY`** is required here. Without it, each deploy generates a new key ([Environment variables](README.md#environment-variables)).
- **`SEPARE_IMAGE_CACHE_MB=1024`** keeps the image cache well inside the 4 GiB local disk, next to the 1 GB cache of media from Spaces.
- **The port.** App Platform sets `PORT` to the HTTP port when the app has no `PORT` variable, and Separe listens on it. Do not set `SEPARE_PORT`.
- App Platform passes build-time variables to the build. Add these as run-time variables only, and do not add variables named like the `Dockerfile`'s `ARG`s, such as `NODE_IMAGE`.

## 5. Health check and size

1. **Size:** pick a fixed size with 1 GB, such as `apps-s-1vcpu-1gb-fixed`. Fixed sizes run one instance only, which is what Separe needs. Do not turn on autoscaling.
2. **Health check:** set the HTTP path to `/healthz`. Without a path, App Platform only checks that the port is open.

In an app spec, the same settings are:

```yaml
services:
  - name: separe
    github:
      repo: <you>/separe
      branch: release
      deploy_on_push: true
    dockerfile_path: Dockerfile
    http_port: 4400
    instance_count: 1
    instance_size_slug: apps-s-1vcpu-1gb-fixed
    health_check:
      http_path: /healthz
      initial_delay_seconds: 20
```

## 6. Deploy and sign in

1. Create the app. App Platform builds the image and starts it. The first build takes a few minutes.
2. Open **Runtime Logs**, and read the setup token right away.
3. Follow [First start](README.md#first-start). Until the domain works, the Studio is at the app's `ondigitalocean.app` address.
4. The **Console** tab opens a shell in the container. Run the doctor there. Its `postgres` check says `CA from SEPARE_DATABASE_CA`:

   ```bash
   separe-server doctor
   ```

5. [Check the client address](README.md#check-the-client-address): **Account › Active sessions** shows your own address.

## 7. Domain and HTTPS

1. In the app's **Settings**, under **Domains**, add `cms.example.com`.
2. Add the `CNAME` record App Platform shows, or let DigitalOcean manage the domain's DNS.
3. App Platform issues the certificate.

`SEPARE_PUBLIC_URL` must match the domain.

## Updates

Follow [Updates](README.md#updates). On App Platform:

1. Back up ([Backups](#backups)).
2. Move `release` to the new tag:

   ```bash
   git fetch https://github.com/separecms/separe.git tag v<version>
   git push --force origin 'v<version>^{commit}:refs/heads/release'
   ```

3. With `deploy_on_push`, App Platform builds and deploys the push. Without it, choose **Deploy** in the app.

App Platform starts the new container before it stops the old one, so two Separe processes share the database for a few seconds ([One instance](README.md#one-instance)). Avoid editing during a deploy.

## Backups

- **The database:** Managed PostgreSQL clusters have daily backups and point-in-time recovery. A development database has none, so do not keep production data in it.
- **The bucket:** turn on versioning for the Spaces bucket, so a deleted or replaced file can come back.
- **Separe's server backups and project snapshots** to an off-server target ([Backups](README.md#backups)). Restore a server backup with the database's own tools, not from the Studio: the restore marker in `/data` does not survive a restart here.

## Limits

- **No volumes.** Postgres and Spaces only.
- **No tags.** App Platform deploys a branch. The `release` branch stands in for the tag.
- **IPv6:** the app cannot reach IPv6-only hosts, such as a webhook receiver without IPv4.
- **Local disk:** 4 GiB, reset at every deploy. Analytics and the activity archive start over ([Without a persistent disk](README.md#without-a-persistent-disk)).

## Troubleshooting

- **The deploy fails the health check.** The HTTP port is not `4400`, `SEPARE_PORT` is set to another port, or the health check path is wrong.
- **Separe stops at start with "self-signed certificate in certificate chain".** `SEPARE_DATABASE_CA` is missing or empty. Set it to `${db.CA_CERT}`.
- **Separe stops with `database_ca_invalid`.** `SEPARE_DATABASE_CA` holds no certificate: the database is not attached as `db`, or the value was typed by hand. Use `${db.CA_CERT}`.
- **Separe stops with "Hostname/IP does not match certificate's altnames".** The URL's host is not a name on the database's certificate. Use the attached database's own `${db.DATABASE_URL}`.
- **Separe stops with a database error at start.** `SEPARE_DATABASE_URL` does not resolve: the database is not attached to the app, or its name is not `db`.
- **Sessions show a DigitalOcean address instead of yours.** `SEPARE_TRUSTED_PROXIES` is not `digitalocean`.
- **Media uploads fail with `s3_url_invalid` or `403`.** The Spaces key is limited to another bucket, or the region in `SEPARE_S3_URL` is wrong.
- **Stored credentials stop working after a deploy.** `SEPARE_SECRET_KEY` was not set at the first start, and each deploy made a new key. Set it, and enter the credentials again.

## Sources

DigitalOcean's documentation for the steps on this page:

- [Limits: no volumes, 4 GiB local disk, IPv6](https://docs.digitalocean.com/products/app-platform/details/limits/)
- [App spec reference](https://docs.digitalocean.com/products/app-platform/reference/app-spec/)
- [Dockerfile builds](https://docs.digitalocean.com/products/app-platform/reference/dockerfile/)
- [Health checks](https://docs.digitalocean.com/products/app-platform/how-to/manage-health-checks/)
- [Databases](https://docs.digitalocean.com/products/app-platform/how-to/manage-databases/) and [Environment variables](https://docs.digitalocean.com/products/app-platform/how-to/use-environment-variables/)
- [Spaces with S3 tools](https://docs.digitalocean.com/products/spaces/how-to/use-aws-sdks/)
- [Pricing and instance sizes](https://docs.digitalocean.com/products/app-platform/details/pricing/)
- [The client's IP address](https://docs.digitalocean.com/support/where-can-i-find-the-client-ip-address-of-a-request-connecting-to-my-app/)
- [Console](https://docs.digitalocean.com/products/app-platform/how-to/console/) and [Logs](https://docs.digitalocean.com/products/app-platform/how-to/view-logs/)
