---
updated: 2026-12-08
---

# Scaleway

This page lists what is specific to Scaleway. The installation itself follows [Common steps](common-steps.md).

Scaleway is a French provider with every region in the EU: Paris, Amsterdam and Warsaw. It has Instances billed by the hour and S3-compatible Object Storage.

## At a glance

- **Server:** an Instance with 2 vCPUs and 2 to 4 GB from the shared ranges, for example Development or Cost-Optimized. Roughly €8 to €20 a month at the time of writing, plus the IPv4 address. Check Scaleway's current prices.
- **EU regions:** Paris (`fr-par`), Amsterdam (`nl-ams`) and Warsaw (`pl-waw`), each with several zones.
- **Image:** Ubuntu 24.04 (Noble Numbat). You log in as `root`.
- **Firewall:** security groups, free, attached to the Instance.
- **Mail ports:** 25, 465 and 587 are blocked by default. You can open them in the security group.
- **Object storage:** Scaleway Object Storage. The endpoint is `https://s3.<region>.scw.cloud`.

## Create the server

1. Create an Instance ([Create an Instance](https://www.scaleway.com/en/docs/instances/how-to/create-an-instance/)):
   - an EU zone;
   - Ubuntu 24.04;
   - 2 GB or more;
   - a public IPv4 address, plus IPv6;
   - your SSH key (Scaleway adds the project's keys).

   Scaleway's backups (snapshots of the volumes) are optional and cost extra.
2. Edit the Instance's **security group** ([Use security groups](https://www.scaleway.com/en/docs/instances/how-to/use-security-groups/)):
   - inbound default policy **Drop**;
   - inbound **Accept** rules for TCP 22, 80 and 443 and UDP 443;
   - outbound default policy **Accept**.

The security group is also where you switch off the SMTP block ([Email](#email)).

## DNS and install

1. Point `cms.example.com` at the Instance with `A` and `AAAA` records, at your registrar or in Scaleway's Domains and DNS ([DNS records](common-steps.md#dns-records)).
2. Log in and run the [install script](../install-script.md). It installs Docker, checks out the latest release, writes `.env` and starts Separe with Caddy:

   ```bash
   curl -fsSL https://separe.dev/install.sh \
     | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   To install on the first boot instead, paste the script's cloud-config into the user data field when you create the Instance ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

   By hand: [Prepare the server](common-steps.md#prepare-the-server) (with swap on a 2 GB Instance), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd).
3. [First start](common-steps.md#first-start): the script prints the Studio address and the setup token. The Studio's setup wizard then asks for your account and the domain. Email, the first project and backups are on the dashboard's Getting started checklist. After a manual Docker install, the token is in the log:

   ```bash
   docker compose logs separe
   ```

## Email

"By default, remote SMTP ports (25, 465, and 587) are blocked" on Scaleway Instances. You open them in the security group configuration, which may require a verified account ([Send emails from your Instance](https://www.scaleway.com/en/docs/instances/how-to/send-emails-from-your-instance/)). Choose one:

- **Open SMTP in the security group.** Then use your mail provider on port 587 with STARTTLS ([Email over SMTP](common-steps.md#email-over-smtp)). Test the port from the server afterwards.
- **Use an email API over HTTPS.** It needs no mail port. Choose the provider in **Server admin › Email**.

## Backups to Scaleway Object Storage

1. Create a private bucket in the same region as the Instance ([Create a bucket](https://www.scaleway.com/en/docs/object-storage/how-to/create-a-bucket/)).
2. Create an API key for an IAM application that has Object Storage permissions in that project ([Create API keys](https://www.scaleway.com/en/docs/iam/credentials/create-api-keys/)). Set the project as the key's preferred Object Storage project. The secret key is shown once.
3. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "scaleway",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "endpoint": "https://s3.fr-par.scw.cloud",
       "region": "fr-par",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

4. Click **Test**.
5. Add a schedule, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

For the other regions, use `nl-ams` or `pl-waw` in both the endpoint and `region`.

To keep media in Object Storage too, set this in `.env` ([Media in object storage](common-steps.md#media-in-object-storage)):

```bash
SEPARE_S3_URL=s3://<access key>:<secret key>@s3.fr-par.scw.cloud/acme-separe-media?region=fr-par
```

## Upgrades and troubleshooting

Upgrades are the same at every provider: [Upgrades](common-steps.md#upgrades). Scaleway-specific problems:

- **No certificate.** The security group drops 80 or 443, or the Instance has no public IPv4. See [Troubleshooting](common-steps.md#troubleshooting).
- **Emails time out on every port.** SMTP is still blocked in the security group ([Email](#email)).
- **The backup target test answers `NoSuchBucket` or `AccessDenied`.** The API key's preferred Object Storage project is not the bucket's project. Or its IAM application has no Object Storage permissions there.
