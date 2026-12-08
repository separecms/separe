---
updated: 2026-12-08
---

# Hetzner Cloud

This guide puts Separe on a Hetzner Cloud server with Docker Compose and Caddy, sends email over port 587 and stores backups in Hetzner Object Storage.

The steps that are the same at every provider are on [Common steps](common-steps.md), and this page links to them where they apply.

**On this page**

- [At a glance](#at-a-glance)
- [1. Create the server](#1-create-the-server)
- [2. DNS](#2-dns)
- [3. Install Separe](#3-install-separe)
- [4. First start](#4-first-start)
- [5. Email](#5-email)
- [6. Backups to Hetzner Object Storage](#6-backups-to-hetzner-object-storage)
- [7. Upgrades](#7-upgrades)
- [Troubleshooting](#troubleshooting)

## At a glance

- **Server:** a shared vCPU server with 2 vCPUs and 4 GB, x86 (CX line) or Arm (CAX line). Roughly €4 to €10 a month plus the IPv4 address at the time of writing. Check [Hetzner's current prices](https://www.hetzner.com/cloud/).
- **EU locations:** Falkenstein (`fsn1`) and Nuremberg (`nbg1`) in Germany, Helsinki (`hel1`) in Finland. Also Ashburn and Hillsboro in the US, and Singapore.
- **Image:** Ubuntu 24.04. You log in as `root`.
- **Firewall:** Hetzner Cloud Firewalls, free, attached to the server.
- **Mail ports:** 25 and 465 blocked, 587 open.
- **Object storage:** Hetzner Object Storage in `fsn1`, `nbg1` and `hel1`. The endpoint is `https://<location>.your-objectstorage.com`.

## 1. Create the server

1. In the [Hetzner Console](https://console.hetzner.com), open a project.
2. Create a firewall under **Firewalls** ([Creating a firewall](https://docs.hetzner.com/cloud/firewalls/getting-started/creating-a-firewall/)) with the [inbound rules below](#firewall-rules). Hetzner allows all outbound traffic by default.
3. Create the server, following Hetzner's [Creating a server](https://docs.hetzner.com/cloud/servers/getting-started/creating-a-server/):
   - **Location:** Falkenstein, Nuremberg or Helsinki for the EU.
   - **Image:** Ubuntu 24.04.
   - **Type:** shared vCPU, 2 vCPUs and 4 GB (x86 or Arm). 2 GB works too: the install script adds swap for the build. By hand, add it first ([Prepare the server](common-steps.md#prepare-the-server)).
   - **Networking:** public IPv4 and IPv6. Keep IPv4, because GitHub, which hosts the source, has no IPv6.
   - **SSH keys:** add your public key. Hetzner then sets no root password.
   - **Firewalls:** select the firewall from step 2.
   - **Cloud config** (optional): paste the cloud-config from [Install with cloud-init](../install-script.md#install-with-cloud-init) to install Separe on the first boot. Then skip step 3.
   - **Backups:** optional. Daily images of the server for a surcharge ([Backups and snapshots](https://docs.hetzner.com/cloud/servers/backups-snapshots/overview/)). Keep Separe's own backups as well.

### Firewall rules

Inbound, from any IPv4 and IPv6 address:

| Protocol | Port | Source |
|---|---|---|
| TCP | 22 | any (or your own address) |
| TCP | 80 | any |
| TCP | 443 | any |
| UDP | 443 | any (HTTP/3, optional) |

### With the hcloud CLI

You can do the same with the [`hcloud` CLI](https://github.com/hetznercloud/cli) instead of the Console. List the current server type names first:

```bash
hcloud server-type list
```

Then create the key, the firewall and the server:

```bash
hcloud ssh-key create --name laptop --public-key-from-file ~/.ssh/id_ed25519.pub
hcloud firewall create --name separe-web
for port in 22 80 443; do
  hcloud firewall add-rule separe-web --direction in --protocol tcp --port $port \
    --source-ips 0.0.0.0/0 --source-ips ::/0
done
hcloud firewall add-rule separe-web --direction in --protocol udp --port 443 \
  --source-ips 0.0.0.0/0 --source-ips ::/0
hcloud server create --name cms --type <type> --image ubuntu-24.04 --location fsn1 \
  --ssh-key laptop --firewall separe-web
```

The output shows the server's IPv4 and IPv6 addresses.

## 2. DNS

Point `cms.example.com` at the server, in Hetzner's DNS in the Console or at your registrar:

- an `A` record with the IPv4 address;
- an `AAAA` record with the IPv6 address. It is usually the `::1` address of the server's `/64` network, shown in the Console.

Details and checks: [DNS records](common-steps.md#dns-records).

Optional: set the reverse DNS of both addresses to `cms.example.com` in the server's **Networking** tab.

## 3. Install Separe

1. Log in:

   ```bash
   ssh root@<server-ip>
   ```

2. Run the [install script](../install-script.md) with your domain and an email for certificate notices:

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).

   It installs Docker, checks out the latest release to `/opt/separe`, writes `.env` with a generated secret key, and starts Separe with Caddy. At the end it prints the Studio address and the setup token.

3. Save the `SEPARE_SECRET_KEY` value from `/opt/separe/.env` in your password manager.

On a 2 vCPU, 4 GB server the install takes two to three minutes, most of it the image build. Let's Encrypt issues the certificate within seconds of the start.

### By hand

The script's steps by hand: [Prepare the server](common-steps.md#prepare-the-server), then [Install with Docker Compose and Caddy](common-steps.md#install-with-docker-compose-and-caddy), or [with Node.js and systemd](common-steps.md#install-with-nodejs-and-systemd). Save the `SEPARE_SECRET_KEY` value from `.env` in your password manager.

## 4. First start

The script prints the Studio address and the setup token. Open the Studio right away, enter the token and follow the setup wizard: your account and the site address (already set). The dashboard's Getting started checklist then lists email, the first project and backups. After an install by hand, the token is in the log ([First start](common-steps.md#first-start)). The doctor's warnings name what is still open, such as email and backups. The next two sections fix them.

## 5. Email

1. In **Server admin › Email**, choose **SMTP** and set your mail provider's server on port 587 with STARTTLS, the username and password, and a **From address** the provider accepts ([SMTP on port 587](common-steps.md#smtp-on-port-587)).
2. Click **Check and save**. No restart is needed.
3. Send a test:

   ```bash
   cd /opt/separe
   sudo docker compose exec separe separe-server doctor --only email,email_send --send-test you@example.com
   ```

Hetzner blocks outbound ports 25 and 465 on all Cloud servers by default. **Port 587 is open** and needs no request ([Hetzner Cloud FAQ](https://docs.hetzner.com/cloud/servers/faq/)). After the first paid invoice and a month as a customer, you can ask for 25 and 465 with a limit request. Separe does not need them.

A mail provider that offers only port 465 (TLS) times out here, and **Check connection** reports the cause `port_blocked`. Switch it to 587 or use an API provider ([Email over SMTP](common-steps.md#email-over-smtp)).

## 6. Backups to Hetzner Object Storage

1. In the Console, open **Object Storage → Create bucket**. Create a private bucket in the same location as the server, for example `fsn1` ([Creating a bucket](https://docs.hetzner.com/storage/object-storage/getting-started/creating-a-bucket/)).
2. Open **Security → S3 credentials → Generate credentials** ([Generating S3 keys](https://docs.hetzner.com/storage/object-storage/getting-started/generating-s3-keys/)). Copy the access key and the secret key. The secret is shown once.
3. In the Studio, open **Settings › Data › Backups › Add target**, choose kind **S3-compatible** and fill in the values:

   ```json
   {
     "name": "hetzner",
     "kind": "s3",
     "encrypt": true,
     "config": {
       "endpoint": "https://fsn1.your-objectstorage.com",
       "region": "fsn1",
       "bucket": "acme-separe-backups",
       "prefix": "separe/acme-website",
       "accessKeyId": "<access key>",
       "secretAccessKey": "<secret key>"
     }
   }
   ```

4. Click **Test**.
5. Add a daily schedule with retention on that target, and copy the whole volume now and then ([Backups to object storage](common-steps.md#backups-to-object-storage)).

For the other locations, use `nbg1` or `hel1` in both the endpoint and the region.

S3 credentials give access to every bucket in the Hetzner project. If other applications use Object Storage in that project, keep backups in a project of their own. Object Storage has a monthly base price that includes storage and traffic. Check Hetzner's current prices.

**Media in Object Storage** is optional. Set it up before the first upload, with a second bucket and this line in `.env`:

```bash
SEPARE_S3_URL=s3://<access key>:<secret key>@fsn1.your-objectstorage.com/acme-separe-media?region=fsn1
```

See [Media in object storage](common-steps.md#media-in-object-storage) and [Storage](../storage.md#s3-compatible-media-storage).

## 7. Upgrades

Read the [changelog](../../../CHANGELOG.md) between your version and the new one first. Then run the install script again. It backs up the data, builds the new release and switches over ([Install script: Upgrade](../install-script.md#upgrade)):

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash
```

Upgrades by hand and rollbacks are the same at every provider: [Upgrades](common-steps.md#upgrades).

## Troubleshooting

- **No certificate, Caddy logs a timeout.** The firewall is not attached to the server (Console → Firewalls → the firewall → Resources). Or the `AAAA` record points at the wrong address of the `/64`: fix it or remove it. See [Troubleshooting](common-steps.md#troubleshooting) for the rest.
- **`git clone` hangs on a server without IPv4.** GitHub has no IPv6. Add a primary IPv4 address to the server, or clone through a proxy.
- **Emails time out on port 465.** Hetzner blocks it. Use port 587 with STARTTLS ([5. Email](#5-email)).
- **The backup target test answers `SignatureDoesNotMatch`.** The secret key was copied incompletely. Or the region and the endpoint's location differ, such as `fsn1` with a `nbg1` endpoint.
- **The build is killed on a 2 GB server.** Add swap ([Prepare the server](common-steps.md#prepare-the-server)).
