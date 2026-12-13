---
updated: 2026-12-13
---

# Common steps for every provider

This page holds the steps that are the same at every provider. Each [provider guide](README.md) links here and adds what differs: the server type, the firewall, the object storage endpoint and the mail ports.

Every guide follows the same path. Create a small Ubuntu server, point a domain at it and install Separe with Docker Compose and Caddy (or with Node.js and systemd). Then finish the setup in the Studio, and add email, backups and upgrades.

The commands use `cms.example.com` for your CMS address. Replace it everywhere, including in `.env`.

**On this page**

- [Before you start](#before-you-start)
- [Create the server](#create-the-server)
- [DNS records](#dns-records)
- [Prepare the server](#prepare-the-server)
- [Install with one command](#install-with-one-command)
- [Install with Docker Compose and Caddy](#install-with-docker-compose-and-caddy)
- [Install with Node.js and systemd](#install-with-nodejs-and-systemd)
- [First start](#first-start)
- [Email over SMTP](#email-over-smtp)
- [Backups to object storage](#backups-to-object-storage)
- [Media in object storage](#media-in-object-storage)
- [Upgrades](#upgrades)
- [Troubleshooting](#troubleshooting)

## Before you start

- **A domain** whose DNS you can edit, for a name such as `cms.example.com`. Caddy needs it to get a TLS certificate.
- **An SSH key** on your computer. Upload the public key (`~/.ssh/id_ed25519.pub`) to the provider before you create the server, so the server starts without a root password. If you have no key, create one:

  ```bash
  ssh-keygen -t ed25519
  ```

- **An email account that can send over SMTP**, or an account with an email API provider (Resend, Postmark, Amazon SES, Mailgun, SendGrid, Brevo). Invitations and password resets need one. [Email](../email.md) lists the settings for common services.
- **About 30 minutes.** Building the image takes about two minutes on a 2 vCPU server.

## Create the server

The settings are the same at every provider. Only the names in their console differ.

- **Image:** Ubuntu 24.04 LTS, x86-64 or Arm64. The image builds for both.
- **Size:** 2 vCPU and 2 to 4 GB of memory, 40 GB of disk or more. On a fresh instance, Separe itself uses about 80 to 90 MB of memory and Caddy about 40 MB. Image transforms and the Docker build need more. A 1 GB server runs Separe too, but add swap before you build the image on it ([Prepare the server](#prepare-the-server)).
- **Region:** close to your editors and your website's server. Every guide names the provider's EU regions.
- **Network:** a public IPv4 address and IPv6. Keep IPv4. GitHub, which hosts the source, has no IPv6 address, and some editors' networks have no IPv6 either.
- **SSH key:** the one you uploaded.
- **Firewall:** the provider's cloud firewall (or security group) with the inbound rules below. Everything else stays closed.
- **Backups of the whole server** (optional): most providers sell daily or weekly images of the server for a surcharge. They are a convenient extra for disaster recovery. But they are crash-consistent copies of a running database, so keep Separe's own backups too ([Backups to object storage](#backups-to-object-storage)).

Inbound firewall rules:

| Port | Protocol | Why |
|---|---|---|
| 22 | TCP | SSH. Limit it to your own address if it is fixed. |
| 80 | TCP | Let's Encrypt's HTTP challenge, and the redirect to HTTPS |
| 443 | TCP | HTTPS |
| 443 | UDP | HTTP/3 (optional) |

Separe's own port (4400) stays closed. Separe listens on `127.0.0.1`, and only Caddy reaches it.

A cloud firewall filters traffic before it reaches the server. That matters with Docker, because ports that Docker publishes bypass `ufw` on the host.

## DNS records

1. At your DNS provider (the registrar, Cloudflare, or the provider's own DNS service), add:

   | Type | Name | Value |
   |---|---|---|
   | `A` | `cms` | the server's IPv4 address |
   | `AAAA` | `cms` | the server's IPv6 address |

2. Check the records from your computer before you start Caddy:

   ```bash
   dig +short cms.example.com A
   dig +short cms.example.com AAAA
   ```

A short TTL (300 seconds) helps while you set things up.

With Cloudflare, leave the records **DNS only** (grey cloud) until the certificate is issued. Caddy's HTTP challenge needs to reach the server directly.

Separe needs neither of these, but you can add them:

- a second name for a [media host](../performance-and-caching.md#media-cdn), such as `media.example.com` with `SEPARE_MEDIA_URL`;
- a reverse DNS (PTR) record for the server's address, in the provider's console.

## Prepare the server

1. Log in as the user the provider gives you. It is `root` at Hetzner, DigitalOcean, Vultr, Linode and Scaleway. It is `ubuntu` at AWS Lightsail and OVHcloud, with `sudo`.

   ```bash
   ssh root@<server-ip>
   ```

2. Update the system and check that automatic security updates are on. Ubuntu enables `unattended-upgrades` by default.

   ```bash
   sudo apt-get update && sudo apt-get -y full-upgrade
   systemctl status unattended-upgrades --no-pager

   # When the upgrade installed a new kernel
   sudo reboot
   ```

3. On a server with 2 GB of memory or less, add 2 GB of swap, so the image build does not run out of memory. The [install script](../install-script.md) does this for you on servers with less than 3 GB.

   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
   sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```

4. Check the clock. It must be right for two-factor codes and signed URLs. Ubuntu keeps it in sync.

   ```bash
   # Expect "System clock synchronized: yes"
   timedatectl
   ```

## Install with one command

The [install script](../install-script.md) runs every step of the next section for you: Docker, the latest release, `.env` with a generated secret key, Separe with Caddy and the certificate.

1. Point the `A` record of your domain at the server ([DNS records](#dns-records)).
2. Log in and run the script:

   ```bash
   curl -fsSL https://separe.dev/install.sh \
     | sudo bash -s -- --domain cms.example.com --email you@example.com
   ```

   No domain yet? Leave out `--domain` and `--email`. The Studio then opens at `https://<server-ip>/admin/`, and its setup wizard adds the domain later ([Site address](../site-address.md)).
3. Open the Studio address it prints and enter the setup token. The setup wizard continues with your account and the domain; the dashboard's Getting started checklist then lists email, the first project and backups ([First start](#first-start)).

To install while the server is created, paste the script's cloud-config into the provider's **Cloud config** or **User data** field ([Install with cloud-init](../install-script.md#install-with-cloud-init)).

## Install with Docker Compose and Caddy

These are the steps the install script runs, for when you want to do them by hand. This is the recommended path: Separe and Caddy run from the repository's own `docker-compose.yml` and `deploy/Caddyfile`, with an image built from a checkout.

1. **Install Docker Engine** (28 or newer) and the Compose plugin from Docker's apt repository. The [official instructions](https://docs.docker.com/engine/install/ubuntu/) have the current version of these commands.

   ```bash
   sudo apt-get install -y ca-certificates curl git
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   sudo chmod a+r /etc/apt/keyrings/docker.asc
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
     https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
     | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
   sudo apt-get update
   sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
     docker-buildx-plugin docker-compose-plugin

   # 28 or newer
   docker version --format '{{.Server.Version}}'
   # 2.24 or newer
   docker compose version
   ```

   Several providers offer a ready "Docker" image or one-click app instead. It works as well when its Docker Engine is 28 or newer.

2. **Install Separe with Caddy** in `/opt/separe`, as [Deployment: Docker Compose](../deployment.md#docker-compose) and [HTTPS with Caddy](../deployment.md#https-with-caddy) describe: check out the latest release, write `.env` with a secret key and `COMPOSE_PROFILES=tls`, start, then set the site address. Run the commands with `sudo`, or as `root`.
3. **Save the secret key.** Copy the `SEPARE_SECRET_KEY` value from `/opt/separe/.env` into your password manager. A restore on another server needs it ([The secret key](../install-and-configure.md#the-secret-key)).

If the certificate does not come, see [Troubleshooting](#troubleshooting).

## Install with Node.js and systemd

Without Docker, Separe runs from the `@separecms/server` npm package as a systemd service behind Caddy. [`separe-server init`](../install-and-configure.md#separe-init) writes the `.env`, the unit and the Caddyfile. [Deployment](../deployment.md#run-as-a-service) describes the same setup with hand-written files.

1. **Install Node.js 24 and Caddy.** Get Node.js from [NodeSource](https://github.com/nodesource/distributions) (or any Node.js 24 build). Get Caddy from [its apt repository](https://caddyserver.com/docs/install#debian-ubuntu-raspbian), which installs it as a systemd service.

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
   sudo apt-get install -y nodejs
   # v24 or newer
   node --version

   # Add Caddy's apt repository as its install page shows, then:
   sudo apt-get install -y caddy
   ```

2. **Create a user and install Separe** in `/opt/separe`, owned by that user:

   ```bash
   sudo useradd --system --create-home --home-dir /var/lib/separe \
     --shell /usr/sbin/nologin separe
   sudo install -d -o separe -g separe /opt/separe
   cd /opt
   sudo -u separe -H npm create separe /opt/separe -- \
     --server --public-url https://cms.example.com --with systemd,caddy
   ```

   The wizard asks for the first admin's email.
   - Type it to get a generated password, shown once.
   - Or press Enter to create the admin in the Studio with a one-time setup token. The wizard writes the token to `/opt/separe/.env`.

   It writes `.env` (mode `0600`, with a generated `SEPARE_SECRET_KEY`), `separe.service`, `Caddyfile` and the data directory `/opt/separe/data`.

3. **Install the service and the proxy:**

   ```bash
   sudo cp /opt/separe/separe.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now separe
   sudo cp /opt/separe/Caddyfile /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   journalctl -u separe -n 30 --no-pager
   curl -I https://cms.example.com/healthz
   ```

The unit runs Separe as the user `separe`, bound to `127.0.0.1`. The system is read-only for it, and it can write to `/opt/separe/data` only.

## First start

1. **Read the setup token right away.** Until the first admin exists, anyone who has the token can become the administrator.
   - **Docker:** the log shows `First run: open https://cms.example.com/admin/ and enter this one-time setup token:` followed by the token. Every restart prints a new one until the admin exists. Only the newest works.

     ```bash
     sudo docker compose logs separe
     ```

   - **Node.js:** the token is `SEPARE_SETUP_TOKEN` in `/opt/separe/.env`, when you pressed Enter at the admin question. Remove the line once the admin exists.
2. **Open `https://cms.example.com/admin/`** (or `https://<server-ip>/admin/` without a domain), enter the token, and follow the setup wizard: your account and the domain. Then the dashboard's Getting started checklist lists email, the first project and backups ([The Studio setup wizard](../install-and-configure.md#the-studio-setup-wizard)).
3. **Run the doctor:**

   ```bash
   # Docker
   sudo docker compose exec separe separe-server doctor

   # Node.js
   cd /opt/separe && sudo -u separe -H npx separe-server doctor
   ```

   On a fresh server it reports no failures and three warnings: email, project email and backups. The next two sections fix them. The same checks are in the Studio under **Server admin › Health** ([Doctor checks](../install-and-configure.md#doctor-checks)).
4. **Connect the website and agents:**
   - the site's `.env.local`, with `SEPARE_URL=https://cms.example.com`: [Quick start](../../getting-started/quick-start.md#3-create-the-site);
   - CORS, the preview URL and the revalidation webhook: [First start](../deployment.md#first-start);
   - MCP at `https://cms.example.com/mcp`: [Connect an agent](../../getting-started/connect-an-agent.md).

## Email over SMTP

Separe sends invitations, password resets and form notifications through one transport for the server. Most providers block outbound mail ports on new accounts to fight spam. The provider guides say which. The rule of thumb:

- **Port 25** is blocked almost everywhere. Separe never needs it, because it sends through your mail provider, not directly to recipients.
- **Port 587 with STARTTLS** is the port to use. It is open at Hetzner, Vultr, AWS Lightsail and OVHcloud.
- **Where 587 is blocked too** (DigitalOcean, and Akamai and Scaleway accounts with the restriction), you have three options:
  - an email API provider over HTTPS ([Email](../email.md#choosing-a-provider));
  - another port your mail provider offers (several also listen on 2525; check their documentation);
  - asking the cloud provider to lift the block.

### Check the port

Check a port from the server before you enter credentials. For Docker, check from inside the container:

```bash
sudo docker compose exec separe node -e "
  const s = require('net').connect(587, 'smtp.example.com')
  s.setTimeout(5000)
  s.on('connect', () => { console.log('open'); process.exit(0) })
  s.on('timeout', () => { console.log('blocked'); process.exit(1) })
  s.on('error', (e) => { console.log(e.code); process.exit(1) })
"
```

### SMTP on port 587

1. In the Studio, open **Server admin › Email** and fill in:
   - kind **SMTP**;
   - your provider's host, port `587`, security **STARTTLS**;
   - the username and password;
   - a **From address** the provider accepts.
2. Click **Check and save**. Separe logs in first and saves only when that works.
3. In the **Transport** card, click **Send test email**.

### An API provider over HTTPS

In **Server admin › Email**, choose Resend, Postmark, Amazon SES, Mailgun, SendGrid or Brevo, and paste its key.

These providers need a sender domain verified at the provider ([Setting up a provider](../email.md#setting-up-a-provider-step-by-step)).

### Send a real message

```bash
sudo docker compose exec separe \
  separe-server doctor --only email,email_send --send-test you@example.com
```

## Backups to object storage

Keep two kinds of backups, and keep at least one of them away from the server:

- **Snapshots** of each project, on a schedule, stored in the provider's S3-compatible object storage. A snapshot holds documents with drafts, schema, settings and asset files. Snapshots run inside Separe without stopping it. They do not contain users, tokens or revision history.
- **A copy of the whole instance**: the `separe-data` volume, or `/opt/separe/data`. It holds users, tokens, history and every project. Take it with the server stopped for a few seconds, or rely on the provider's server backups for it.

### 1. Create a bucket and a key

In the provider's console, create a private bucket (for example `acme-separe-backups`) in a region near the server. Create an access key limited to that bucket, where the provider allows it. The provider guides link the exact pages and give the endpoint.

### 2. Add the target

1. In the Studio, open **Settings › Data › Backups › Add target** and choose kind **S3-compatible**.
2. Enter the endpoint, region, bucket, a prefix per project, and the key.
3. Click **Test**. It writes, reads, lists and deletes a probe object.

The same target over HTTP, as the body of `POST /v1/projects/:projectId/backup/targets`:

```json
{
  "name": "offsite",
  "kind": "s3",
  "encrypt": true,
  "config": {
    "endpoint": "https://<provider endpoint>",
    "region": "<region>",
    "bucket": "acme-separe-backups",
    "prefix": "separe/acme-website",
    "accessKeyId": "<access key>",
    "secretAccessKey": "<secret key>"
  }
}
```

On the command line, the name, the kind and the encryption are flags, and `--config` takes the `config` object, here from a file:

```bash
npx separe-server backup targets add --name offsite --kind s3 --encrypt \
  --config @config.json
```

`encrypt: true` encrypts every object with `SEPARE_SECRET_KEY` before upload. The bucket then holds nothing readable without that key. The secret key of the bucket is stored encrypted as well. All fields: [Backup targets: S3-compatible storage](../../reference/backup-targets.md#s3-compatible-storage).

### 3. Schedule it

In **Settings › Data › Backups**, add a schedule on the target. For example: daily, keeping 7 daily, 4 weekly and 6 monthly snapshots. The server runs it itself, so no cron job is needed ([Schedules and retention](../backups-and-migration.md#5-schedules-and-retention)).

`separe-server doctor` stops warning about backups once every active project has a schedule.

### 4. Copy the whole instance now and then

1. Stop Separe for the few seconds the copy takes, and stream the data into a directory only root can read.

   For Docker:

   ```bash
   cd /opt/separe
   sudo install -d -m 700 /var/backups/separe
   sudo docker compose stop separe
   sudo docker compose run --rm --no-deps -T --entrypoint tar separe czf - -C /data . \
     | sudo tee /var/backups/separe/separe-data-$(date +%F).tar.gz > /dev/null
   sudo docker compose start separe
   ```

   For a Node.js install:

   ```bash
   sudo install -d -m 700 /var/backups/separe
   sudo systemctl stop separe
   sudo tar czf /var/backups/separe/separe-data-$(date +%F).tar.gz -C /opt/separe/data .
   sudo systemctl start separe
   ```

2. Upload the archive to the bucket with any S3 tool, such as `rclone`, `aws s3 cp --endpoint-url …` or `s3cmd`.
3. Delete the local copy.

Restoring the archive is described in [Deployment: Backing up the volume](../deployment.md#backing-up-the-volume). Restore once on a test server to know it works.

## Media in object storage

This is optional. It keeps uploaded originals in the provider's object storage instead of on the server's disk, so a lost server loses no media.

1. Create a second private bucket and a key for it.
2. Before the first upload, set `SEPARE_S3_URL` in `.env`:

   ```bash
   SEPARE_S3_URL=s3://<access key>:<secret key>@<endpoint host>/acme-separe-media?region=<region>
   ```

3. Restart Separe.

URL-encode the key and the secret: `/` becomes `%2F`, and `+` becomes `%2B`.

Separe still serves the media itself, with transforms and access rules, so the bucket stays private. With media in a bucket, turn on versioning for that bucket instead of copying `blobs/`.

For an instance that already has media, stop the server and move the media ([Storage](../storage.md#s3-compatible-media-storage)):

```bash
npx separe-server instance move --from local:/data/blobs --to s3
```

## Upgrades

1. Read the [changelog](../../../CHANGELOG.md) between your version and the new one. A new minor version can change behaviour; the changelog lists each change.
2. Back up. Database migrations run on start and cannot be undone, so every upgrade starts with a backup.
3. Upgrade, with the steps for Docker or Node.js below.

The Studio shows new releases under **Server admin › Updates**.

### Docker

If you installed with the install script, run it again. It backs up the data volume, builds the new release while the old one serves, and switches over ([Install script: Upgrade](../install-script.md#upgrade)):

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash
```

By hand, in `/opt/separe`: keep the running image, back up the volume, check out the new release tag and rebuild. The steps and the rollback: [Deployment: Upgrading and rolling back](../deployment.md#upgrading-and-rolling-back).

### Node.js

```bash
cd /opt/separe
# The plan: changelog, backup, install, migrations
sudo -u separe -H npx separe-server upgrade --dry-run

# Back up the database, then install
sudo -u separe -H npx separe-server upgrade
sudo systemctl restart separe
sudo -u separe -H npx separe-server doctor
```

To undo the last upgrade ([Roll back an npm install](../deployment.md#roll-back-an-npm-install)):

```bash
sudo -u separe -H npx separe-server upgrade --rollback
```

### The operating system

Ubuntu updates itself. Reboot when `/var/run/reboot-required` exists. After a reboot, Docker restarts both containers (`restart: unless-stopped`), and systemd starts the `separe` service.

## Troubleshooting

**Caddy gets no certificate.** The Caddy log names the reason:

```bash
sudo docker compose logs caddy
```

Usually it is one of these:

- The `A` or `AAAA` record does not point at this server yet, or points at an old address. Check with `dig`. A wrong `AAAA` record breaks the challenge even when `A` is right.
- Port 80 or 443 is closed in the provider's firewall, or the firewall is not attached to the server.
- A proxy (Cloudflare orange cloud) is in front of the name. Switch it to DNS only until the certificate is issued.
- Too many attempts. Let's Encrypt rate-limits failed validations. Fix the cause and wait an hour. Caddy retries by itself.

**`502` from Caddy.** Separe is not running or not healthy yet. These show why. A typo in `.env` stops the server with an error code and a hint.

```bash
sudo docker compose ps
sudo docker compose logs separe
```

**No setup token in the log.** The instance already has an admin. Or `SEPARE_SETUP_TOKEN` is set in `.env`: then that value is the token, and nothing is printed.

**The build stops with "Killed" or exit code 137.** The server ran out of memory during `npm ci` or the Studio build. Add swap ([Prepare the server](#prepare-the-server)) and build again, or use a larger server for the build.

**Emails time out.** The provider blocks the port. Test it as in [Email over SMTP](#email-over-smtp). In the technical details of the failed check:

- `stage: "connect"` means the connection never opened;
- `stage: "tls"` means the port and the security setting do not match. 587 is STARTTLS, 465 is TLS.

**The S3 backup target test fails.**

- `AuthorizationHeaderMalformed` or `SignatureDoesNotMatch`: the region does not match the bucket's region, or the secret was copied with a missing character.
- `private_address`: the endpoint resolves to a private address. Only a self-hosted server on your own network needs `SEPARE_ALLOW_PRIVATE_NETWORK=1`.

**Port 4400 is not reachable from outside.** That is by design. Only Caddy talks to Separe. Use `https://cms.example.com`.

**Asset URLs point at the wrong host.** The site address was changed after uploads. Rewrite the stored URLs with an admin token ([CLI: separe api](../../reference/cli/content.md#common-calls)):

```bash
# What would change
npx separe api POST media/rewrite-urls --data '{"dryRun": true}' \
  --url https://cms.example.com --project "$PROJECT" --token "$ADMIN_TOKEN"

# Rewrite
npx separe api POST media/rewrite-urls \
  --url https://cms.example.com --project "$PROJECT" --token "$ADMIN_TOKEN"
```

More: [Deployment](../deployment.md), [Security](../security.md), [Email: troubleshooting](../email.md#troubleshooting).
