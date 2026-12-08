---
updated: 2026-12-08
---

# Fly.io

This guide runs Separe on [Fly.io](https://fly.io) as one Machine with a volume at `/data`. `fly deploy` builds the image from a checkout of the repository on Fly's remote builder, and Fly's proxy ends TLS.

Other platforms and the steps they share: [Hosting platforms](README.md).

**On this page**

- [At a glance](#at-a-glance)
- [What you need](#what-you-need)
- [1. Get the release](#1-get-the-release)
- [2. Create the app and the volume](#2-create-the-app-and-the-volume)
- [3. Write fly.toml](#3-write-flytoml)
- [4. Secrets](#4-secrets)
- [5. Deploy and sign in](#5-deploy-and-sign-in)
- [6. Domain and HTTPS](#6-domain-and-https)
- [Updates](#updates)
- [Backups](#backups)
- [Postgres and Tigris](#postgres-and-tigris)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

## At a glance

- **Shape:** one Fly app with one Machine, `internal_port = 4400`, a volume mounted at `/data`, and `auto_stop_machines = "off"`.
- **Storage:** Fly volumes. A volume lives on one host in one region, and Fly takes a daily snapshot of it.
- **Database and media:** SQLite and media on the volume. Fly's Managed Postgres and Tigris object storage work too ([Postgres and Tigris](#postgres-and-tigris)).
- **Build:** `fly deploy` sends a local checkout to Fly's remote builder (Depot, based on BuildKit). There is no deploy from a Git URL.
- **Health check:** an HTTP check on `/healthz` in `fly.toml`. Fly runs it from outside the Machine.
- **Client addresses:** from Fly's `Fly-Client-IP` header, with `SEPARE_TRUSTED_PROXIES=fly`.
- **Price:** pay as you go. A `shared-cpu-1x` Machine with 1 GB and a 10 GB volume costs about $8 a month. New organizations get no free allowance.

## What you need

- A Fly.io account with a payment method, and `flyctl` installed and signed in ([Fly: Install flyctl](https://docs.fly.io/flyctl/install)):

  ```bash
  fly auth login
  ```

- Git, to check out a release tag. Docker is not needed on your computer: the build runs on Fly.
- A domain such as `cms.example.com`, where you can add `A` and `AAAA` records.

## 1. Get the release

Clone the release tag you want to run. The latest one is at the top of the [changelog](../../../CHANGELOG.md).

```bash
git clone --branch v<version> --depth 1 https://github.com/separecms/separe.git separe-fly
cd separe-fly
```

`fly deploy` builds whatever is in this directory. Keep `fly.toml` in it: Git leaves an untracked file alone when you check out the next tag.

## 2. Create the app and the volume

1. Create the app. Pick a name that is free on Fly, such as `acme-separe`:

   ```bash
   fly apps create acme-separe
   ```

2. Create the volume in the region you want to run in, such as `fra` (Frankfurt). List the regions with `fly platform regions`.

   ```bash
   fly volumes create separe_data --app acme-separe --region fra --size 10
   ```

   The size is in GB. A volume can grow later (`fly volumes extend`), never shrink. Snapshots are kept 5 days by default.

## 3. Write fly.toml

Create `fly.toml` in the checkout:

```toml
app = "acme-separe"
primary_region = "fra"

[build]
  dockerfile = "Dockerfile"

[env]
  SEPARE_PUBLIC_URL = "https://cms.example.com"
  SEPARE_TRUSTED_PROXIES = "fly"

[http_service]
  internal_port = 4400
  force_https = true
  auto_stop_machines = "off"
  auto_start_machines = true
  min_machines_running = 1

  [[http_service.checks]]
    grace_period = "30s"
    interval = "30s"
    timeout = "5s"
    method = "GET"
    path = "/healthz"

[mounts]
  source = "separe_data"
  destination = "/data"

[[vm]]
  size = "shared-cpu-1x"
  memory = "1gb"
```

- **`internal_port = 4400`:** the image listens on `4400`, not Fly's default `8080`.
- **`auto_stop_machines = "off"`:** Fly's proxy never stops the Machine. A stopped Machine would miss scheduled publishing, backups and webhooks ([One instance](README.md#one-instance)).
- **`SEPARE_TRUSTED_PROXIES = "fly"`:** trusts Fly's proxy, which connects from a private address, and takes the visitor's address from its `Fly-Client-IP` header. The right-most `X-Forwarded-For` entry is Fly's own edge ([Trusted proxies](../security.md#trusted-proxies)).
- **`[mounts]`:** declare the volume here. The image declares none.
- **`[[vm]]`:** 1 GB is comfortable, and 512 MB is enough to start. The build runs on the builder, so it does not need the Machine's memory.
- **`[deploy]`:** leave the strategy at its default, `rolling`. Fly does not allow `bluegreen` or `canary` with a volume.

All keys: [Fly: App configuration](https://docs.fly.io/reference/configuration).

## 4. Secrets

1. Generate the secret key, and keep a copy in your password manager:

   ```bash
   openssl rand -base64 32
   ```

2. Store it as a Fly secret. Fly encrypts it and passes it to the Machine as an environment variable:

   ```bash
   fly secrets set --stage SEPARE_SECRET_KEY='<the generated key>'
   ```

   `--stage` stores the secret without restarting anything. The first deploy picks it up.

`SEPARE_PUBLIC_URL` and `SEPARE_TRUSTED_PROXIES` are not secrets, so they are in `[env]`. What the variables do: [Environment variables](README.md#environment-variables).

## 5. Deploy and sign in

1. Deploy one Machine:

   ```bash
   fly deploy --ha=false
   ```

   `--ha=false` keeps it at one Machine. With a volume, Fly creates only one anyway, but the flag makes it explicit. The first build takes a few minutes.

2. Read the setup token from the log right away:

   ```bash
   fly logs
   ```

3. Follow [First start](README.md#first-start). Until the domain works, the Studio is at `https://acme-separe.fly.dev/admin/`.
4. [Check the client address](README.md#check-the-client-address): **Account › Active sessions** shows your own address.

To run the doctor in the Machine, as the `node` user:

```bash
fly ssh console --user node -C "node /app/node_modules/@separecms/server/src/cli.js doctor"
```

## 6. Domain and HTTPS

1. List the app's addresses. Fly gives every app a shared IPv4 address and a dedicated IPv6 address:

   ```bash
   fly ips list
   ```

2. At your DNS provider, add an `A` record for the IPv4 address and an `AAAA` record for the IPv6 address.
3. Ask Fly for the certificate, and check it:

   ```bash
   fly certs add cms.example.com
   fly certs check cms.example.com
   ```

`SEPARE_PUBLIC_URL` must match the domain. To move to another domain, add its certificate, change `[env]`, and deploy.

## Updates

Follow [Updates](README.md#updates). On Fly:

1. Back up: take a snapshot of the volume, or a server backup ([Backups](#backups)).

   ```bash
   fly volumes list
   fly volumes snapshots create <volume id>
   ```

2. Check out the new tag in the same directory, and deploy:

   ```bash
   git fetch --depth 1 origin tag v<version>
   git checkout v<version>
   fly deploy --ha=false
   ```

With one Machine and a volume, Fly stops the Machine, then starts it with the new image. The site is down for the restart.

## Backups

- **Fly's volume snapshots:** daily, block-level, kept 5 days by default (1 to 60 with `snapshot_retention` under `[mounts]`). Restore one into a new volume with `fly volumes create --snapshot-id`, then point `[mounts]` at it. A snapshot of a running database is crash-consistent.
- **Separe's server backups and project snapshots** to an off-server target ([Backups](README.md#backups)). Add `SEPARE_SUPERVISED=docker` only if you want restores from the Studio: Fly starts the Machine again when the process exits, and the volume keeps the restore marker.

A volume is not replicated. If its host fails, the snapshots and your off-server backups are what is left.

## Postgres and Tigris

To keep the data off the volume ([Without a persistent disk](README.md#without-a-persistent-disk)):

1. Create a Managed Postgres cluster in the same region, and copy its pooled connection URL ([Fly: Managed Postgres](https://docs.fly.io/mpg/create-and-connect)):

   ```bash
   fly mpg create --name acme-separe-db --region fra
   ```

2. Create a Tigris bucket ([Fly: Tigris](https://docs.fly.io/tigris)). The command prints the bucket name and its keys, and stores them as secrets of the app:

   ```bash
   fly storage create
   ```

3. Set both URLs, before the first start:

   ```bash
   fly secrets set \
     SEPARE_DATABASE_URL='postgres://…' \
     SEPARE_S3_URL='s3://<access key>:<secret>@fly.storage.tigris.dev/<bucket>?region=auto'
   ```

Keep the volume for the image cache and analytics, or drop `[mounts]` and accept that a restart empties them.

## Limits

- **One Machine.** Never scale above one with `fly scale count` ([One instance](README.md#one-instance)). Fly's docs recommend two Machines for availability, but two Separe processes would serve stale content.
- **Downtime at every deploy and on host failure.** One Machine with a volume cannot move to another host while it runs.
- **No deploy from Git.** You deploy from a local checkout, or from CI with `flyctl`.
- **The volume's owner.** Separe gives `/data` to its own user (`node`) when it starts, whoever owns the new volume.

## Troubleshooting

- **Fly's proxy answers `502`, or the check fails.** `internal_port` is not `4400`, or the Machine is still starting. `fly logs` shows "Separe on http://localhost:4400" once it listens.
- **Two Machines run.** Scale back to one:

  ```bash
  fly scale count 1
  ```

- **Content is gone after a deploy.** `[mounts]` is missing, or names another volume. `fly volumes list` shows which Machine each volume is attached to.
- **Sessions show a `172.` or `fdaa:` address, or Fly's edge, instead of yours.** `SEPARE_TRUSTED_PROXIES` is not `fly` ([3. Write fly.toml](#3-write-flytoml)).
- **The Machine stops when nobody visits.** `auto_stop_machines` is not `"off"`.

## Sources

Fly.io's documentation for the steps on this page:

- [App configuration (fly.toml)](https://docs.fly.io/reference/configuration)
- [Volumes overview](https://docs.fly.io/volumes/overview) and [fly volumes create](https://docs.fly.io/flyctl/volumes-create)
- [App availability: one Machine with volumes](https://docs.fly.io/reference/app-availability)
- [fly deploy](https://docs.fly.io/flyctl/deploy) and [fly launch](https://docs.fly.io/flyctl/launch)
- [Secrets](https://docs.fly.io/apps/secrets)
- [Custom domains](https://docs.fly.io/networking/custom-domain) and [Request headers](https://docs.fly.io/networking/request-headers)
- [fly ssh console](https://docs.fly.io/flyctl/ssh-console)
- [Pricing](https://docs.fly.io/about/pricing)
- [Managed Postgres](https://docs.fly.io/mpg) and [Tigris](https://docs.fly.io/tigris)
