---
updated: 2026-12-08
---

# OVHcloud

This page lists what is specific to an OVHcloud VPS. The installation itself follows [Common steps](common-steps.md).

## At a glance

- **Server:** the entry VPS model is enough when it has at least 2 GB of memory. Roughly €5 to €12 a month at the time of writing. Check [OVHcloud's current prices](https://www.ovhcloud.com/en/vps/).
- **EU locations:** France (Gravelines, Strasbourg, Roubaix), Germany (Frankfurt), Poland (Warsaw) and the UK (London), depending on the model.
- **Image:** Ubuntu 24.04. You log in as `ubuntu` (the user named in the delivery email) and use `sudo`.
- **Firewall:** the optional Edge Network Firewall in front of the VPS, and the firewall on the server itself (`ufw`).
- **Mail ports:** 25 is not blocked by default on a VPS, but the anti-spam system can block it. 587 is open.
- **Object storage:** OVHcloud Object Storage, in a Public Cloud project. The endpoint is `https://s3.<region>.io.cloud.ovh.net`.
- **HTTP/3:** not available. OVHcloud drops QUIC at its network edge. Browsers use HTTP/2 instead, with no change on your side.

## Create the server

1. Order a VPS with Ubuntu 24.04 in an EU location, and add your SSH key during the order. The delivery email names the user and the address ([Getting started with a VPS](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/starting-with-a-vps)). The automated backup option is optional and costs extra.
2. On the server, allow SSH, then turn on `ufw`:

   ```bash
   sudo ufw allow OpenSSH
   sudo ufw enable
   ```

3. For the Node.js path only, also open the web ports:

   ```bash
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   ```

4. Optionally, set up the Edge Network Firewall (**Network → Public IP Addresses**, [Edge Network Firewall](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/dedicated-servers/firewall-network)):
   - accept TCP 22, 80 and 443;
   - accept established TCP connections, otherwise replies to the server's own outbound connections are dropped;
   - drop the rest.

With Docker, `ufw` needs no rule for 80 and 443. Docker publishes Caddy's ports 80 and 443 and bypasses `ufw`. Separe itself listens on `127.0.0.1` only. The exception is an install without a domain on a server with a public IPv6 address: Caddy then runs on the host's network, and the install script allows 80 and 443 in an active `ufw` itself.

The install script can do steps 2 and 3 for you. With `--firewall`, it turns on `ufw` and allows only SSH, 80 and 443.

The Edge Network Firewall is stateless and filters only traffic from outside OVHcloud's network. It cannot open ports. The server's own firewall decides that.

## DNS and install

1. Point `cms.example.com` at the VPS with `A` and `AAAA` records, at your registrar or in OVHcloud's DNS zone editor ([DNS records](common-steps.md#dns-records)).
2. Log in and run the [install script](../install-script.md). It installs Docker, checks out the latest release, writes `.env` and starts Separe with Caddy. On a server with less than 3 GB of memory and no swap, it adds a 2 GB swap file.

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   To install on the first boot instead, paste the script's cloud-config into the user data field when you create the VPS ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

   By hand: [Prepare the server](common-steps.md#prepare-the-server), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd).
3. [First start](common-steps.md#first-start): the script prints the Studio address and the setup token. The Studio's setup wizard then asks for your account and the site address; the dashboard's Getting started checklist lists email, the first project and backups. After a manual Docker install, the token is in the log:

   ```bash
   cd /opt/separe
   sudo docker compose logs separe
   ```

## Email

Use port 587 with STARTTLS. OVHcloud recommends it for sending, and Separe uses it with any mail provider ([Email over SMTP](common-steps.md#email-over-smtp)).

On a VPS, outbound port 25 is not blocked by default. OVHcloud's anti-spam system blocks it at the network level when it detects spam from the address. Public Cloud instances have port 25 blocked by default ([How to prevent your emails from being marked as spam](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/dedicated-servers/mail-sending-optimization)).

## Backups to OVHcloud Object Storage

1. Open a **Public Cloud project**, where Object Storage lives. Create one if you have none.
2. In it, create an S3 user with credentials ([Getting started with Object Storage](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/s3-getting-started-with-object-storage)).
3. Create a bucket in a region near the VPS. The region ids and endpoints are listed in [Endpoints and geoavailability](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/s3-location), for example `gra`, `sbg`, `rbx`, `waw` and `uk`.
4. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "ovhcloud",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "endpoint": "https://s3.gra.io.cloud.ovh.net",
       "region": "gra",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

5. Click **Test**.
6. Add a schedule, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

Use the same region id in the endpoint and in `region`, in lower case.

To keep media in Object Storage too, set this in `.env` ([Media in object storage](common-steps.md#media-in-object-storage)):

```bash
SEPARE_S3_URL=s3://<access key>:<secret key>@s3.gra.io.cloud.ovh.net/acme-separe-media?region=gra
```

## Upgrades and troubleshooting

Upgrades are the same at every provider: [Upgrades](common-steps.md#upgrades). OVHcloud-specific problems:

- **Updates and `git clone` time out after you turn on the Edge Network Firewall.** The rule for established TCP connections is missing.
- **Locked out after `ufw enable`.** SSH was not allowed first. Open the KVM console in the control panel and allow it:

  ```bash
  sudo ufw allow OpenSSH
  ```

- **No certificate.** See [Troubleshooting](common-steps.md#troubleshooting). With the Edge Network Firewall on, check that it accepts TCP 80 and 443.
