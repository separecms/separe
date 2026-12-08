---
updated: 2026-12-08
---

# AWS Lightsail

This page lists what is specific to AWS Lightsail. The installation itself follows [Common steps](common-steps.md).

Lightsail is AWS's simple VPS product. It has fixed monthly plans with traffic included, Lightsail buckets (S3) and an easy path to the rest of AWS: Amazon SES for email, S3 and CloudFront.

## At a glance

- **Server:** a Linux instance plan with 2 GB, or 4 GB for larger sites. Roughly $12 to $24 a month at the time of writing for dual-stack (IPv4 and IPv6) plans. Check [Lightsail's current prices](https://aws.amazon.com/lightsail/pricing/).
- **EU regions:** Frankfurt (`eu-central-1`), Ireland (`eu-west-1`), London (`eu-west-2`), Paris (`eu-west-3`) and Stockholm (`eu-north-1`).
- **Image:** the Ubuntu 24.04 LTS blueprint (OS only). You log in as `ubuntu` and use `sudo`.
- **Firewall:** the instance's own firewall on its **Networking** tab, with separate IPv4 and IPv6 rules.
- **Mail ports:** 25 restricted, 587 open.
- **Object storage:** Lightsail buckets, which are S3 buckets. The endpoint is `https://s3.<region>.amazonaws.com`.

## Create the server

1. Create an instance ([Create an instance](https://docs.aws.amazon.com/lightsail/latest/userguide/how-to-create-amazon-lightsail-instance-virtual-private-server-vps.html)):
   - an EU region;
   - platform Linux, blueprint **OS only → Ubuntu 24.04 LTS**;
   - a dual-stack plan with 2 GB or more (an IPv6-only plan cannot clone from GitHub);
   - your SSH key.

   Automatic snapshots are optional and cost extra.
2. **Attach a static IP** ([Create a static IP](https://docs.aws.amazon.com/lightsail/latest/userguide/lightsail-create-static-ip.html)). Without one, the public IPv4 address changes when the instance stops, and your DNS record breaks. A static IP is free while it is attached.
3. **Open HTTPS in the firewall** on the **Networking** tab ([Firewalls](https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-firewall-and-port-mappings-in-amazon-lightsail.html)). The default rules allow SSH (22) and HTTP (80). Add HTTPS (TCP 443) and, optionally, UDP 443. Add them in both the **IPv4** and the **IPv6** firewall.

## DNS and install

You are `ubuntu`, so run the commands with `sudo`.

1. Point `cms.example.com` at the static IP (`A`) and at the instance's IPv6 address (`AAAA`). Use your registrar, Route 53 or a Lightsail DNS zone ([DNS records](common-steps.md#dns-records)).
2. Log in and run the [install script](../install-script.md). It installs Docker, checks out the latest release, writes `.env` and starts Separe with Caddy:

   ```bash
   curl -fsSL https://separe.dev/install.sh \
     | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   To install on the first boot instead, paste the script's cloud-config into the user data field when you create the instance ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

   By hand: [Prepare the server](common-steps.md#prepare-the-server) (with swap on a 2 GB instance), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd).
3. [First start](common-steps.md#first-start): the script prints the Studio address and the setup token. The Studio's setup wizard then asks for your account and the domain. Email, the first project and backups are on the dashboard's Getting started checklist. After a manual Docker install, the token is in the log:

   ```bash
   sudo docker compose logs separe
   ```

## Email

AWS limits outbound traffic on port 25 from Lightsail instances. Lifting it goes through AWS Support ([How do I remove the restriction on port 25](https://repost.aws/knowledge-center/lightsail-port-25-throttle)). Port 587 is not affected.

- **Amazon SES** is the natural choice on AWS. Use one of its two interfaces:
  - SMTP on port 587, with SMTP credentials from the SES console and the host `email-smtp.<region>.amazonaws.com`;
  - its API: choose **Amazon SES** in **Server admin › Email**.

  A new SES account starts in the sandbox. It sends only to verified addresses until AWS lifts the sandbox.
- **Any other mail provider** works on 587 with STARTTLS ([Email over SMTP](common-steps.md#email-over-smtp)).

## Backups to a Lightsail bucket

1. Create a bucket in the same region as the instance, and keep it private ([Create a bucket](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-creating-buckets.html)). Lightsail bucket plans include a fixed amount of storage and transfer.
2. On the bucket's **Permissions** tab, create an access key ([Bucket access keys](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-creating-bucket-access-keys.html)). The key works for that bucket only, and the secret is shown once.
3. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "lightsail",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "region": "eu-central-1",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

4. Click **Test**.
5. Add a schedule, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

The endpoint can stay empty: the region selects `https://s3.<region>.amazonaws.com`. The region must be the bucket's region, or S3 answers `AuthorizationHeaderMalformed`.

To keep media in a bucket too, set this in `.env` ([Media in object storage](common-steps.md#media-in-object-storage)):

```bash
SEPARE_S3_URL=s3://<access key>:<secret key>@/acme-separe-media?region=eu-central-1
```

## Upgrades and troubleshooting

Upgrades are the same at every provider: [Upgrades](common-steps.md#upgrades). Lightsail-specific problems:

- **No certificate.** HTTPS is missing from the IPv4 or the IPv6 firewall. Or the `A` record still points at the address the instance had before you attached the static IP. See [Troubleshooting](common-steps.md#troubleshooting).
- **The site went away after a stop and start.** No static IP was attached, and the public address changed. Attach one and update the `A` record.
- **Emails to some addresses never arrive.** Amazon SES is still in the sandbox.
- **The build is killed.** The 512 MB and 1 GB plans are too small to build the image. Add swap or use 2 GB.
