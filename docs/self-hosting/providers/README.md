---
updated: 2026-12-08
---

# Server providers

Step-by-step guides for putting Separe on a virtual server (VPS) at a cloud provider. Separe is one Node.js process with SQLite and a data directory, so one Linux server is all it needs.

If you have not run Separe before, try it on your computer first: [Run Separe locally](../local.md). [Deployment](../deployment.md) explains every production setting the guides use.

**On this page**

- [The guides](#the-guides)
- [Which provider](#which-provider)
- [How big a server](#how-big-a-server)
- [What every guide does](#what-every-guide-does)
- [Other providers](#other-providers)

## The guides

| Provider | Guide | EU regions | Object storage |
|---|---|---|---|
| Hetzner Cloud | [Hetzner Cloud](hetzner.md) (checked end to end) | Germany, Finland | Hetzner Object Storage |
| DigitalOcean | [DigitalOcean](digitalocean.md) | Frankfurt, Amsterdam, London | Spaces |
| Vultr | [Vultr](vultr.md) | 8 cities | Vultr Object Storage |
| Akamai Cloud (Linode) | [Akamai Cloud](akamai-linode.md) | 7 cities | Akamai Object Storage |
| AWS Lightsail | [AWS Lightsail](aws-lightsail.md) | 5 AWS regions | Lightsail buckets (S3) |
| OVHcloud | [OVHcloud](ovhcloud.md) | France, Germany, Poland, UK | OVHcloud Object Storage |
| Scaleway | [Scaleway](scaleway.md) | Paris, Amsterdam, Warsaw | Scaleway Object Storage |

The steps they share are on [Common steps](common-steps.md): preparing Ubuntu, Docker, `.env`, the setup token, SMTP, backup targets, upgrades and troubleshooting. The Hetzner and DigitalOcean guides repeat the install commands in full. The others link to the common steps.

## Which provider

All seven run Separe equally well. Pick by price, location and what else you already use:

- **Lowest price in the EU:** Hetzner Cloud. Its S3-compatible Object Storage sits in the same locations, and port 587 for email is open.
- **A polished console and many tutorials:** DigitalOcean. Droplets block every SMTP port, so plan on an email API instead of SMTP.
- **Many locations worldwide:** Vultr or Akamai Cloud, both with EU regions and object storage.
- **Already on AWS, or sending email with Amazon SES:** AWS Lightsail. It has fixed monthly plans, and buckets that are plain S3.
- **A European provider with French, German, Polish and UK locations:** OVHcloud (VPS plans with generous memory) or Scaleway (all regions in the EU).

Data protection: every provider here has EU regions, so content, users and media can stay in the EU. Check each provider's data processing agreement for your own requirements.

## How big a server

- **A blog or a company site:** 2 vCPUs and 2 GB of memory, 40 GB of disk. Add 2 GB of swap, because building the Docker image needs more memory than running Separe.
- **Many documents, several sites or several projects:** 2 to 4 vCPUs and 4 GB. Separe keeps the content of every dataset in memory, and image transforms use `sharp`. [Performance and caching](../performance-and-caching.md#capacity-guidance) has measured numbers.
- **Disk:** media originals and the image cache live on the server unless you move media to object storage ([Media in object storage](common-steps.md#media-in-object-storage)).

On a fresh instance Separe uses about 80 to 90 MB of memory and Caddy about 40 MB.

Rough monthly prices for a 2 to 4 GB server at the time of writing (November 2026), before VAT, server backups and object storage. **Check the provider's current prices.** They change.

| Provider | Rough range |
|---|---|
| Hetzner Cloud | €4 to €10 |
| OVHcloud | €5 to €12 |
| Scaleway | €8 to €20 |
| Vultr | $10 to $20 |
| DigitalOcean | $12 to $24 |
| Akamai Cloud | $12 to $24 |
| AWS Lightsail | $12 to $24 |

Object storage for backups adds a few euros or dollars a month at most providers. Often it is a base price that includes a quota.

## What every guide does

1. **Create the server:** Ubuntu 24.04 LTS, 2 vCPUs and 2 to 4 GB, an EU region if you want one, your SSH key, and the provider's cloud firewall with ports 22, 80 and 443 open.
2. **DNS:** `A` and `AAAA` records for `cms.example.com`.
3. **Install:** one command, or the same as cloud-config when you create the server ([Install script](../install-script.md)):

   ```bash
   curl -fsSL https://separe.dev/install.sh \
     | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   The script does what the manual steps do:
   - Docker Engine from Docker's apt repository;
   - a checkout of the latest release;
   - `.env` with `SEPARE_SECRET_KEY`, and the site address as a setting the Studio can change;
   - Separe and Caddy started with Docker Compose. Caddy gets the certificate from Let's Encrypt.

     ```bash
     docker compose --profile tls up -d --build
     ```

   Each guide links the manual steps. Node.js with systemd is the alternative without Docker.
4. **First start:** the setup token from the end screen, then the Studio's setup wizard: your account and the domain. The dashboard's Getting started checklist then lists email, the first project and backups.
5. **Email:** SMTP on port 587, or an email API where the provider blocks SMTP.
6. **Backups:** scheduled, encrypted snapshots to the provider's S3-compatible object storage, plus an occasional copy of the whole data volume.
7. **Upgrades:** run the install script again. It backs up, checks out the new release and rebuilds. The manual steps do the same.
8. **Troubleshooting:** the usual reasons a certificate, an email or a backup target fails.

## Other providers

Any provider with a Linux VPS works the same way. Follow [Common steps](common-steps.md) and use the provider's own names for the firewall and the object storage.

Already run [Coolify](../platforms/coolify.md), [Dokploy](../platforms/dokploy.md), [Easypanel](../platforms/easypanel.md) or [CapRover](../platforms/caprover.md) on your server? Deploy Separe as an application there instead of with the install script. Managed platforms such as Fly.io and Render: [Hosting platforms](../platforms/README.md).

Separe needs a long-running process and a persistent disk, or Postgres and S3 ([Storage](../storage.md)). Serverless platforms that start a process per request are not a fit. One Separe process serves one database ([Scaling](../deployment.md#scaling)).
