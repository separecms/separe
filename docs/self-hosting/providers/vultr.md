---
updated: 2026-12-08
---

# Vultr

This page lists what is specific to Vultr. The installation itself follows [Common steps](common-steps.md).

## At a glance

- **Server:** Cloud Compute (shared CPU) with 2 GB, or 4 GB for larger sites. Roughly $10 to $20 a month at the time of writing. Check Vultr's current prices.
- **EU locations:** Amsterdam, Frankfurt, London, Manchester, Madrid, Paris, Stockholm and Warsaw.
- **Image:** Ubuntu 24.04 LTS x64. You log in as `root`.
- **Firewall:** Vultr Firewall groups, free, linked to the instance.
- **Mail ports:** 25 is blocked by default. 587 is not affected.
- **Object storage:** Vultr Object Storage. The S3 hostname depends on the location, for example `ams1.vultrobjects.com`. The subscription's page shows it.

## Create the server

1. Deploy a **Cloud Compute** instance ([Provisioning](https://docs.vultr.com/products/compute/instances/cloud-compute/provisioning)):
   - an EU location;
   - Ubuntu 24.04 LTS;
   - 2 GB or more;
   - your SSH key;
   - IPv6 enabled.

   Automatic backups are optional and cost extra.
2. Create a **Firewall group** ([Firewall groups](https://docs.vultr.com/products/network/firewall-groups)) with inbound rules for TCP 22, 80 and 443 and UDP 443. Add them for IPv4 and for IPv6: Vultr keeps a separate rule list for each. Outbound traffic is not filtered.
3. Link the instance to the firewall group.

## DNS and install

1. Point `cms.example.com` at the instance with `A` and `AAAA` records, at your registrar or in Vultr's DNS ([DNS records](common-steps.md#dns-records)).
2. Log in and run the [install script](../install-script.md). It installs Docker, checks out the latest release, writes `.env` and starts Separe with Caddy. On a server with less than 3 GB of memory and no swap, it adds a 2 GB swap file.

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   To install on the first boot instead, paste the script's cloud-config into the user data field when you create the instance ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

   By hand: [Prepare the server](common-steps.md#prepare-the-server) (with swap on a 2 GB instance), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd).
3. [First start](common-steps.md#first-start): the script prints the Studio address and the setup token. The Studio's setup wizard then asks for your account and the site address; the dashboard's Getting started checklist lists email, the first project and backups. After a manual Docker install, the token is in the log:

   ```bash
   cd /opt/separe
   sudo docker compose logs separe
   ```

## Email

Use your mail provider's SMTP server on port 587 with STARTTLS, as in [Email over SMTP](common-steps.md#email-over-smtp).

Vultr blocks outbound port 25 on new instances ([Why is SMTP blocked](https://docs.vultr.com/support/products/compute/why-is-smtp-blocked)). Port 587 is not affected.

## Backups to Vultr Object Storage

1. Create an Object Storage subscription in an EU location ([Object Storage](https://docs.vultr.com/products/storage/object-storage)).
2. Create a private bucket in it.
3. Note the **S3 hostname**, the **access key** and the **secret key** from the subscription's page.
4. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "vultr",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "endpoint": "https://ams1.vultrobjects.com",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

5. Click **Test**.
6. Add a schedule, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

Use the hostname of your subscription. The region can stay empty. Separe then signs with `us-east-1`. If **Test** reports a region or signature error, set `region` to the one the subscription page names.

To keep media in the same storage, set this in `.env` ([Media in object storage](common-steps.md#media-in-object-storage)):

```bash
SEPARE_S3_URL=s3://<access key>:<secret key>@ams1.vultrobjects.com/acme-separe-media
```

## Upgrades and troubleshooting

Upgrades are the same at every provider: [Upgrades](common-steps.md#upgrades). Vultr-specific problems:

- **No certificate.** The instance is not linked to the firewall group. Or an `AAAA` record exists while the IPv6 rules are missing. See [Troubleshooting](common-steps.md#troubleshooting).
- **Emails time out.** You are on port 25, or on a mail provider that offers only port 25. Use 587.
