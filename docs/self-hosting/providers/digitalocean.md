---
updated: 2026-12-08
---

# DigitalOcean

This guide puts Separe on a Droplet with Docker Compose and Caddy, sends email through an email API and stores backups in Spaces. DigitalOcean blocks all SMTP ports, so the email API replaces SMTP.

The steps that are the same at every provider are on [Common steps](common-steps.md), and this page links to them where they apply.

**On this page**

- [At a glance](#at-a-glance)
- [1. Create the Droplet](#1-create-the-droplet)
- [2. DNS](#2-dns)
- [3. Install Separe](#3-install-separe)
- [4. First start](#4-first-start)
- [5. Email](#5-email)
- [6. Backups to Spaces](#6-backups-to-spaces)
- [7. Upgrades](#7-upgrades)
- [Troubleshooting](#troubleshooting)

## At a glance

- **Server:** a Basic Droplet with 2 GB (1 or 2 vCPUs), or 4 GB for larger sites. Roughly $12 to $24 a month at the time of writing. Check [DigitalOcean's current prices](https://www.digitalocean.com/pricing/droplets).
- **EU regions:** Frankfurt (`fra1`), Amsterdam (`ams3`) and London (`lon1`). Also North America, Singapore, Bangalore and Sydney.
- **Image:** Ubuntu 24.04 (LTS) x64. You log in as `root`.
- **Firewall:** DigitalOcean Cloud Firewalls, free, applied to Droplets by name or tag.
- **Mail ports:** 25, 465 and 587 all blocked. Use an email API over HTTPS.
- **Object storage:** Spaces. The endpoint is `https://<region>.digitaloceanspaces.com`, for example with `fra1`, `ams3` or `lon1`.

## 1. Create the Droplet

1. Create a Droplet, following [How to create a Droplet](https://docs.digitalocean.com/products/droplets/how-to/create/):
   - **Region:** Frankfurt, Amsterdam or London for the EU.
   - **Image:** Ubuntu 24.04 (LTS) x64.
   - **Size:** Basic, 2 GB or 4 GB. With 2 GB, add swap before the build ([Prepare the server](common-steps.md#prepare-the-server)).
   - **Authentication:** SSH key.
   - **Advanced options:** enable IPv6. Tag the Droplet `separe` so the firewall can find it.
   - **Backups:** optional, weekly or daily images for a surcharge. Keep Separe's own backups as well.
2. Open **Networking → Firewalls → Create Firewall** ([How to create a firewall](https://docs.digitalocean.com/products/networking/firewalls/how-to/create/)).
3. Add the [inbound rules below](#firewall-rules), and keep the default outbound rules (all TCP, UDP and ICMP).
4. Apply the firewall to the tag `separe`.

A DigitalOcean firewall drops everything it does not allow, outbound included. That is why the outbound rules must stay.

### Firewall rules

| Type | Protocol | Port | Sources |
|---|---|---|---|
| SSH | TCP | 22 | All IPv4, All IPv6 (or your address) |
| HTTP | TCP | 80 | All IPv4, All IPv6 |
| HTTPS | TCP | 443 | All IPv4, All IPv6 |
| Custom | UDP | 443 | All IPv4, All IPv6 (HTTP/3, optional) |

### With doctl

You can do the same with [`doctl`](https://docs.digitalocean.com/reference/doctl/) instead of the console:

```bash
doctl compute ssh-key list                                   # the fingerprint of your key
doctl compute droplet create cms --region fra1 --image ubuntu-24-04-x64 --size s-2vcpu-2gb \
  --ssh-keys <fingerprint> --enable-ipv6 --tag-name separe --wait
ANY="address:0.0.0.0/0,address:::/0"
doctl compute firewall create --name separe-web --tag-names separe \
  --inbound-rules "protocol:tcp,ports:22,$ANY protocol:tcp,ports:80,$ANY protocol:tcp,ports:443,$ANY protocol:udp,ports:443,$ANY" \
  --outbound-rules "protocol:tcp,ports:all,$ANY protocol:udp,ports:all,$ANY protocol:icmp,$ANY"
doctl compute droplet list --format Name,PublicIPv4,PublicIPv6
```

These show the current size and image slugs:

```bash
doctl compute size list
doctl compute image list-distribution
```

## 2. DNS

Add two records for `cms.example.com`, at your registrar or in DigitalOcean's [DNS](https://docs.digitalocean.com/products/networking/dns/):

- an `A` record with the Droplet's IPv4 address;
- an `AAAA` record with its IPv6 address.

To use DigitalOcean's DNS, first point the domain's name servers at `ns1.digitalocean.com`, `ns2…` and `ns3…`. Checks: [DNS records](common-steps.md#dns-records).

## 3. Install Separe

1. Log in:

   ```bash
   ssh root@<droplet-ip>
   ```

2. Run the [install script](../install-script.md) with your domain and an email for certificate notices. It installs Docker, checks out the latest release to `/opt/separe`, writes `.env` with a generated secret key and starts Separe with Caddy. On a Droplet with less than 3 GB of memory and no swap, it adds a 2 GB swap file.

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

3. Save the `SEPARE_SECRET_KEY` value from `/opt/separe/.env` in your password manager.

To install on the first boot instead, paste the script's cloud-config into the user data field under the advanced options when you create the Droplet ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

### By hand

The script's steps by hand: [Prepare the server](common-steps.md#prepare-the-server) (with swap on a 2 GB Droplet), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd).

The Docker one-click app from the DigitalOcean Marketplace works as well when its Docker Engine is 28 or newer and Docker Compose is 2.24 or newer. Check both:

```bash
docker version
docker compose version
```

## 4. First start

The script prints the Studio address and the setup token. Open the Studio right away, enter the token and follow the setup wizard: your account, the domain (already set), email and backups. After an install by hand, the token is in the log ([First start](common-steps.md#first-start)).

## 5. Email

DigitalOcean blocks SMTP ports 25, 465 and 587 on all Droplets by default, also through a Reserved IP address ([Why is SMTP blocked?](https://docs.digitalocean.com/support/why-is-smtp-blocked/)). An SMTP login on 587 times out, and **Check connection** reports the cause `port_blocked`. Two ways work.

### An email API over HTTPS (recommended)

Use Resend, Postmark, Amazon SES, Mailgun, SendGrid or Brevo.

1. In **Server admin › Email**, choose the provider and paste its API key.
2. Set a **From address** on a domain the provider has verified, with SPF and DKIM records at your DNS.
3. Click **Check and save**, then **Send test email** in the Transport card.

Step by step: [Setting up a provider](../email.md#setting-up-a-provider-step-by-step).

### An alternative SMTP port

Some mail providers also accept SMTP on a non-standard port such as 2525, which DigitalOcean does not block. If yours documents one, use it with STARTTLS.

1. Check the port from inside the container ([Email over SMTP](common-steps.md#email-over-smtp)).
2. In **Server admin › Email**, choose **SMTP** and set the provider's host, port `2525` and security **STARTTLS**.
3. Send a test:

   ```bash
   cd /opt/separe
   sudo docker compose exec separe separe-server doctor --only email,email_send --send-test you@example.com
   ```

## 6. Backups to Spaces

1. Open **Spaces Object Storage → Create Bucket**. Create it in the Droplet's region, with file listing restricted ([How to create a Spaces bucket](https://docs.digitalocean.com/products/spaces/how-to/create/)).
2. Create an access key under **Access Keys** ([Manage access](https://docs.digitalocean.com/products/spaces/how-to/manage-access/)). Where the console offers it, choose limited access to this bucket with read, write and delete permissions. Copy the access key and the secret. The secret is shown once.
3. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "spaces",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "endpoint": "https://fra1.digitaloceanspaces.com",
       "region": "fra1",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

4. Click **Test**.
5. Add a daily schedule with retention, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

Replace `fra1` in both places with your Space's region. Spaces has a monthly base price that includes storage and transfer. Check DigitalOcean's current prices.

**Media in Spaces** is optional. Set it up before the first upload, with a second Space and this line in `.env`:

```bash
SEPARE_S3_URL=s3://<access key>:<secret key>@fra1.digitaloceanspaces.com/acme-separe-media?region=fra1
```

Leave the Spaces CDN off for that bucket. Separe serves media itself, with transforms and access rules. Put a CDN in front of Separe's media host instead ([Media CDN](../performance-and-caching.md#media-cdn)).

## 7. Upgrades

Read the [changelog](../../../CHANGELOG.md) between your version and the new one first. Then run the install script again. It backs up the data, builds the new release and switches over ([Install script: Upgrade](../install-script.md#upgrade)):

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash
```

Upgrades by hand and rollbacks are the same at every provider: [Upgrades](common-steps.md#upgrades).

## Troubleshooting

- **The Droplet cannot reach anything (`apt`, `git` and Let's Encrypt time out).** The firewall has no outbound rules, so it blocks all outbound traffic. Add the outbound rules from [1. Create the Droplet](#1-create-the-droplet).
- **No certificate.** The firewall is not applied (the tag is missing on the Droplet), or the DNS records are not there yet. See [Troubleshooting](common-steps.md#troubleshooting).
- **Emails time out on 587 or 465.** DigitalOcean blocks them on every Droplet. Use an email API ([5. Email](#5-email)).
- **The Spaces target test fails with `SignatureDoesNotMatch` or `AccessDenied`.** Three common causes:
  - the key is limited to another bucket;
  - the key lacks delete permission (the test deletes its probe object);
  - the region and the endpoint differ.
- **Locked out after a firewall change.** Use the **Recovery Console** in the Droplet's **Access** tab.
