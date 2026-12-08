---
updated: 2026-12-08
---

# Akamai Cloud (Linode)

This page lists what is specific to Akamai Cloud, formerly Linode. The installation itself follows [Common steps](common-steps.md).

## At a glance

- **Server:** a Shared CPU Linode with 2 GB, or 4 GB for larger sites. Roughly $12 to $24 a month at the time of writing. Check Akamai's current prices.
- **EU regions:** Frankfurt, Amsterdam, London, Paris, Stockholm, Milan and Madrid.
- **Image:** Ubuntu 24.04 LTS. You log in as `root`.
- **Firewall:** Akamai Cloud Firewall, free, assigned to the Linode.
- **Mail ports:** 25, 465 and 587 are restricted on some new accounts until support lifts the restriction.
- **Object storage:** Akamai Object Storage. The S3 endpoint depends on the region and is shown in Cloud Manager.

## Create the server

1. Create a Linode in Cloud Manager ([Create a compute instance](https://techdocs.akamai.com/cloud-computing/docs/create-a-compute-instance)):
   - image Ubuntu 24.04 LTS;
   - an EU region;
   - a Shared CPU plan with 2 GB or more;
   - a strong root password (required, even with a key);
   - your SSH key.

   The Backups service is optional and costs extra.
2. Create a **Cloud Firewall** ([Cloud Firewall](https://techdocs.akamai.com/cloud-computing/docs/cloud-firewall)):
   - inbound policy **Drop**;
   - inbound **Accept** rules for TCP 22, 80 and 443 and UDP 443, from all IPv4 and IPv6 addresses;
   - outbound policy **Accept**.
3. Assign the firewall to the Linode.

## DNS and install

1. Point `cms.example.com` at the Linode with `A` and `AAAA` records, at your registrar or in Akamai's DNS Manager ([DNS records](common-steps.md#dns-records)).
2. Log in and run the [install script](../install-script.md). It installs Docker, checks out the latest release, writes `.env` and starts Separe with Caddy. On a server with less than 3 GB of memory and no swap, it adds a 2 GB swap file.

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   To install on the first boot instead, paste the script's cloud-config into the user data field when you create the Linode ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

   By hand: [Prepare the server](common-steps.md#prepare-the-server) (with swap on a 2 GB Linode), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd).
3. [First start](common-steps.md#first-start): the script prints the Studio address and the setup token. The Studio's setup wizard then asks for your account and the site address; the dashboard's Getting started checklist lists email, the first project and backups. After a manual Docker install, the token is in the log:

   ```bash
   cd /opt/separe
   sudo docker compose logs separe
   ```

## Email

Akamai restricts outbound connections on ports 25, 465 and 587 for some accounts created after 5 November 2019 ([Send email on Akamai Cloud](https://techdocs.akamai.com/cloud-computing/docs/send-email)).

1. Test port 587 from the server first, as in [Email over SMTP](common-steps.md#email-over-smtp).
2. If 587 connects, use your mail provider's SMTP server on 587 with STARTTLS.
3. If 587 is blocked, choose one:
   - Open a support ticket to have the restriction lifted. The linked page says what to include.
   - Use an email API over HTTPS. It needs no mail port. Choose the provider in **Server admin › Email**.

## Backups to Akamai Object Storage

1. Create a bucket in a region near the Linode ([Object Storage](https://techdocs.akamai.com/cloud-computing/docs/object-storage)).
2. Under **Access Keys**, create a key with **Limited access** to that bucket, read and write ([Manage access keys](https://techdocs.akamai.com/cloud-computing/docs/manage-access-keys)). Cloud Manager shows the secret key once.
3. Note the bucket's S3 endpoint. Cloud Manager shows it as a host name ending in `linodeobjects.com`.
4. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "akamai",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "endpoint": "https://<region endpoint>.linodeobjects.com",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

5. Click **Test**.
6. Add a schedule, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

Use the endpoint exactly as Cloud Manager shows it for the bucket's region, without the bucket name in front.

The region can stay empty. Separe then signs with `us-east-1`. If **Test** reports a region or signature error, set `region` to the region id that Cloud Manager shows.

To keep media in Object Storage too, see [Media in object storage](common-steps.md#media-in-object-storage).

## Upgrades and troubleshooting

Upgrades are the same at every provider: [Upgrades](common-steps.md#upgrades). Akamai-specific problems:

- **No certificate.** The Cloud Firewall is not assigned to the Linode, or its inbound policy drops 80 or 443. See [Troubleshooting](common-steps.md#troubleshooting).
- **Emails time out on every port.** The account has the SMTP restriction. Ask support or use an email API ([Email](#email)).
- **Locked out after a firewall change.** Use the **Lish** console in Cloud Manager.
