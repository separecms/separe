---
updated: 2026-12-14
---

# Install script

Install Separe with one command, on your own computer or on a Linux server. Run the script again to upgrade.

- **On your computer** (macOS, Windows with WSL 2, Linux): Separe runs on `http://localhost:4400` with the Docker you already have. No root, no HTTPS. See [On your computer](#on-your-computer).
- **On a server:** the script installs Docker (Ubuntu and Debian), gets the latest release, writes `.env` with a generated secret key, and starts Separe behind Caddy with HTTPS. A domain is optional. The Studio's setup wizard does the rest: your account, the domain, email and backups. See [Install with one command](#install-with-one-command).
- **On a server that already runs a web server** for other sites: keep it. See [On a server that already runs a web server](#on-a-server-that-already-runs-a-web-server).
- **Without Docker,** with Node.js 24 or newer: use `npm create separe` ([Run locally](local.md)). The script offers it when Docker is missing.

To set up each part by hand, read the [Server providers](providers/README.md) guides and [Deployment](deployment.md).

**On this page**

- [Where it runs](#where-it-runs)
- [On your computer](#on-your-computer)
- [Before you start](#before-you-start)
- [Install with one command](#install-with-one-command)
- [Install with a domain](#install-with-a-domain)
- [On a server that already runs a web server](#on-a-server-that-already-runs-a-web-server)
- [Finish in the Studio](#finish-in-the-studio)
- [Install with cloud-init](#install-with-cloud-init)
- [Read the script before you run it](#read-the-script-before-you-run-it)
- [What the script does](#what-the-script-does)
- [Upgrade](#upgrade)
- [Roll back an upgrade](#roll-back-an-upgrade)
- [Move to a new server](#move-to-a-new-server)
- [Move from this computer to a server](#move-from-this-computer-to-a-server)
- [Uninstall](#uninstall)
- [Troubleshooting](#troubleshooting)
- [Options](#options)
- [The result file](#the-result-file)
- [Files and locations](#files-and-locations)

## Where it runs

The script decides from the machine, and the flags decide over that:

- **This computer:** macOS, Windows with WSL 2, Docker Desktop on Linux, and Linux without root where Docker works for your user. Force it with `--local`.
- **A server:** Linux as root (`sudo`). Force it with `--server`. `--domain`, `--ip` and `--behind-proxy` imply it.
- **An existing install** keeps its mode: an upgrade, `--uninstall` and `--purge` read it from `.env`.

In a terminal on Linux, a new install starts with this question. The detected answer is pre-selected, so Enter takes it:

```text
Where should Separe run?

  1  On this computer: http://localhost, to try it out and to build a website
  2  On this server, with a domain: HTTPS for a name such as cms.example.com
  3  On this server, by its IP address for now: HTTPS for the IP, the domain later in the Studio
  4  On this server, behind the web server it already runs (nginx, Caddy, Apache)
Choose [1-4] (Enter: 3):
```

Then it asks what that choice needs: the port on this computer, the domain and email on a server, and where the content is stored. Every question has a flag (`--local`, `--port`, `--domain`, `--email`, `--behind-proxy`, `--with`). With `--yes`, or without a terminal, it asks nothing.

## On your computer

Use this to try Separe and to build a website against it. Separe runs in Docker on `http://localhost:<port>`, in the folder `~/separe`.

You need:

- **Docker** with Docker Engine 28 or newer and Compose: [Docker Desktop](https://docs.docker.com/desktop/), [OrbStack](https://orbstack.dev) or [Colima](https://github.com/abiosoft/colima) on macOS; Docker Desktop with WSL integration, or Docker Engine inside WSL, on Windows; Docker Engine or Docker Desktop on Linux. Docker needs about 2 GB of memory for the image build.
- **5 GB of free disk** or more.
- **bash and curl.** macOS has both. Native Windows without WSL: use `npm create separe` ([Run locally](local.md)).

1. Start Docker.
2. Run the script, without `sudo`:

   ```bash
   curl -fsSL https://separe.dev/install.sh | bash
   ```

3. It asks for the port (Enter: `4400`, or the next free one) and where the content is stored (Enter: SQLite).
4. It shows the plan and asks once before it changes anything.
5. Wait a few minutes for the image build. The end screen:

   ```text
   Separe is running.

     Studio:      http://localhost:4400/admin/
     Setup token: H9-hwmgXpX8TX-8Vq2mtpReSEmd_C3Of
     Folder:      /Users/you/separe (.env holds the settings and the secret key)
     Data:        Docker volume separe_separe-data (content, users, uploads)
     Stop:        cd /Users/you/separe && docker compose stop
     Start:       cd /Users/you/separe && docker compose start (it also starts with Docker, until you stop it)
     Upgrade:     curl -fsSL https://separe.dev/install.sh | bash (backs up the data first)
     Uninstall:   curl -fsSL https://separe.dev/install.sh | bash -s -- --uninstall (keeps the data; --purge deletes it)
     To a server: install Separe there, then restore a server backup of this one
   ```

6. Open the Studio and enter the setup token ([Finish in the Studio](#finish-in-the-studio)).

On this computer the script:

- never asks for root, and refuses to run under `sudo`: the files would then belong to root;
- installs nothing: no Docker, no Caddy, no swap, no firewall rule;
- publishes Separe on `127.0.0.1` only, so other machines on your network do not reach it;
- writes the line `# separe-install: local` into `.env`, with `SEPARE_HOST_PORT`, `SEPARE_INSTALLER=local` and `SEPARE_INSTALL_DIR` (Server admin › Updates then shows this install's upgrade command, in its folder) and an empty `SEPARE_TRUSTED_PROXIES` (nothing sits in front of Separe);
- stores the site address `http://localhost:<port>`;
- keeps its log, result, lock and backups in `~/.local/state/separe/` (or `$XDG_STATE_HOME/separe/`).

Without Docker, the check names how to get it for your system. When Node.js 24 or newer is installed, it also offers the npm path, and in a terminal it can run it for you:

```bash
npm create separe my-cms
cd my-cms && npm start
```

Options for this computer: `--port <number>`, `--dir <path>` (default `~/separe`), `--with postgres` or `--with storage`, `--version`, `--source`, `--json`, `--yes` and `--dry-run`. The server options (`--domain`, `--email`, `--ip`, `--behind-proxy`, `--firewall`, `--staging`) stop the script with exit code `2`.

To see the plan first:

```bash
curl -fsSL https://separe.dev/install.sh | bash -s -- --dry-run
```

## Before you start

This section and the next ones are for a server. On your own computer, see [On your computer](#on-your-computer).

- **A server** with Ubuntu 22.04 or newer, or Debian 12 or newer, on amd64 or arm64. 2 vCPUs, 2 to 4 GB of memory and 20 GB of disk or more. The script refuses a server with less than 1 GB of memory or 5 GB of free disk. Other Linux distributions work when Docker is installed first ([Other Linux distributions](#other-linux-distributions)).
- **Root access**, or a user with `sudo`.
- **Ports 80 and 443 open** in the provider's firewall, and free on the server (no other web server running). When a web server of yours holds them, use [`--behind-proxy`](#on-a-server-that-already-runs-a-web-server).
- **A domain is optional.** Without one, the Studio opens at `https://<server-ip>/admin/` with a trusted certificate for the IP address. You add the domain later in the Studio.

The image build needs about 2 GB of memory, so the script adds a 2 GB swap file on servers with less than 3 GB of memory and no swap.

### Other Linux distributions

On Fedora, Rocky Linux, AlmaLinux, RHEL, Amazon Linux, openSUSE, Arch, Alpine and others, the script does the same server install with the Docker that is already there. It installs Docker on Ubuntu and Debian only.

1. Install Docker Engine 28 or newer with the Compose plugin, and start it. Docker's guide for your system: [Install Docker Engine](https://docs.docker.com/engine/install/). The script names the page or the package command when Docker is missing.
2. Run the script as on any server.

Notes per system:

- **Alpine** has no bash or curl by default. Install them first:

  ```bash
  apk add bash curl
  ```

- **Minimal images** (openSUSE, Amazon Linux) can lack `tar` and `gzip`. The check names what is missing and the command, such as:

  ```bash
  sudo dnf install -y tar gzip
  ```

- **firewalld** (Fedora, RHEL and the like): `--firewall` changes nothing there. The script prints the commands that open SSH, 80 and 443:

  ```bash
  sudo firewall-cmd --permanent --add-service=ssh --add-service=http --add-service=https --add-port=443/udp
  sudo firewall-cmd --reload
  ```

- **SELinux** in enforcing mode can keep Caddy from reading its configuration. See [SELinux](#selinux).
- **Podman** in place of Docker is refused: the Compose setup needs Docker Engine.
- **An older Docker** from the system's own packages (Amazon Linux, older Fedora) is refused: Docker before 28 exposes loopback-only ports to the network.

## Install with one command

1. Log in to the server:

   ```bash
   ssh root@<server-ip>
   ```

2. Run the script:

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash
   ```

3. It asks where Separe runs ([Where it runs](#where-it-runs)). Choose `3` to start without a domain, or `2` and enter the domain. Then it asks where the content is stored (Enter: SQLite).
4. It checks the server, shows the plan and asks once before it changes anything.
5. Wait a few minutes: the image build alone takes two to five on a small server. The end screen shows the Studio address and a one-time setup token:

   ```text
   Separe is running.

     Studio:      https://203.0.113.7/admin/
     Setup token: H9-hwmgXpX8TX-8Vq2mtpReSEmd_C3Of
   ```

6. Open the Studio right away and continue in [Finish in the Studio](#finish-in-the-studio). Until the first admin exists, anyone with the token can become the administrator.
7. Copy the secret key into your password manager. A restore on another server needs it:

   ```bash
   sudo grep SEPARE_SECRET_KEY /opt/separe/.env
   ```

Without a domain, Caddy gets a Let's Encrypt certificate for the server's IP address. It lasts six days and Caddy renews it by itself. If no IP certificate arrives within two and a half minutes, for a reason other than a blocked port, the script switches the site address to `<ip-with-dashes>.sslip.io`, a name that always points at that IP.

To try the plan first, add `--dry-run`. It runs the checks and prints every step, and changes nothing.

### IPv6

When the server also has a public IPv6 address, the IPv6 address gets its own certificate, so `https://[<ipv6>]/admin/` works too. The script then runs Caddy on the host's network with `docker-compose.host-tls.yml` ([Deployment: IPv6 IP certificates](deployment.md#ipv6-ip-certificates-host-networking)). It does that only:

- on a new install without a domain;
- on Linux with Docker Engine, never Docker Desktop, WSL or rootless Docker;
- when the server's IPv4 address is on its own network interface. Behind a 1:1 NAT, as on AWS or Google Cloud, it keeps the default.

`.env` then has both addresses and the overlay:

```bash
SEPARE_IP_CERTIFICATE="203.0.113.7, [2001:db8::7]"
COMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml
```

With `ufw` on, the script allows `80/tcp`, `443/tcp` and `443/udp`: Caddy on the host's network is subject to the firewall, unlike Docker's published ports. An upgrade never changes `.env`, so an existing install keeps its setup.

## Install with a domain

1. At your DNS provider, create an `A` record for the domain, such as `cms.example.com`, with the server's IPv4 address. Add an `AAAA` record only for the server's own IPv6 address.
2. Run the script with the domain and an email for certificate notices:

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- \
     --domain cms.example.com --email you@example.com
   ```

Before it starts Caddy, the script proves that the domain reaches this server. It serves a one-time token on port 80 and fetches it through the domain. A failure names the cause:

- **`no_dns`**: the domain has no record yet.
- **`wrong_a`**: the `A` record points at another server.
- **`stale_aaaa`**: an `AAAA` record points elsewhere. Let's Encrypt tries IPv6 first.
- **`cloudflare`**: the Cloudflare proxy is on. Set the record to **DNS only** until the certificate exists.
- **`firewall`**: port 80 does not answer. Open ports 80 and 443 in the provider's cloud firewall.
- **`refused`** or **`other_server`**: another machine or web server answers.

In a terminal you then choose:

- **`c`** continues with HTTPS pending. The first visit after DNS is right gets the certificate.
- **`w`** waits while the script checks every 15 seconds.
- **`q`** quits. Docker, the swap file and the firewall rules stay; nothing of Separe is installed yet.

Without a terminal, or with `--yes`, the script continues with HTTPS pending. `--wait <minutes>` checks again for that long first. `--require-https` stops instead, with exit code `1`.

## On a server that already runs a web server

Use this when another web server already holds ports 80 and 443 and serves other sites: a host Caddy, nginx, Apache or Traefik. The default install brings its own Caddy and stops when the ports are taken. With `--behind-proxy`, Separe runs without a Caddy of its own, and your web server passes the domain to it.

1. At your DNS provider, point an `A` record for the domain, such as `cms.example.com`, at the server.
2. Run the script with the domain:

   ```bash
   curl -fsSL https://separe.dev/install.sh | sudo bash -s -- \
     --behind-proxy --domain cms.example.com
   ```

3. The script prints a Caddy block and an nginx block for the domain. Add one of them to your web server and reload it ([The Caddy block](#the-caddy-block), [The nginx block](#the-nginx-block)).
4. The script checks the domain through your web server, and asks what to do until that works ([The check through your web server](#the-check-through-your-web-server)).

The script never changes your web server, its configuration or the firewall.

In this mode the script:

- runs no Caddy (no `tls` profile in `.env`), so nothing of Separe's listens on ports 80 or 443;
- publishes Separe on `127.0.0.1:4400`, or the next free port up to 4499 when 4400 is taken. `--port <number>` picks it;
- sets `SEPARE_TRUSTED_PROXIES=private` (see [Trusted proxies behind your web server](#trusted-proxies-behind-your-web-server));
- stores the site address `https://<domain>`;
- checks the domain's DNS before it starts, as with `--domain`, but skips the round-trip on port 80: your web server holds that port;
- after the start, checks the domain through your web server: `/healthz` over HTTPS, then the token round-trip of [`instance address check`](site-address.md#change-it-from-the-command-line).

`--email` and `--firewall` stop the script in this mode (exit code `2`): your web server holds the certificate and the firewall rules. On an upgrade of such an install, `--firewall` is refused as well, and `--email` is ignored. `--staging` puts Let's Encrypt staging into the printed Caddy block, for test installs.

### The Caddy block

Add it to the Caddyfile, often `/etc/caddy/Caddyfile`. Caddy gets the certificate for the name by itself.

```caddy
cms.example.com {
	encode zstd gzip
	# Archive imports up to SEPARE_MAX_IMPORT_MB (default 2048); Separe enforces its own, smaller limit per route.
	# Lower it to what you allow, such as 256MB for uploads up to SEPARE_MAX_FILE_MB (default 200).
	request_body {
		max_size 2GB
	}
	# Live content, the assistant and MCP stream Server-Sent Events: pass every event on at once.
	reverse_proxy 127.0.0.1:4400 {
		flush_interval -1
	}
}
```

Then reload Caddy:

```bash
sudo systemctl reload caddy
```

Caddy sets `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` by itself, and replaces a client's own `X-Forwarded-For`.

### The nginx block

1. Get a certificate for the name, unless you have one. With certbot, nginx must already serve port 80:

   ```bash
   sudo certbot certonly --nginx -d cms.example.com
   ```

   Another certificate: change the `ssl_certificate` lines below.

2. Save the block as `/etc/nginx/sites-available/cms.example.com`:

   ```nginx
   server {
     listen 80;
     listen [::]:80;
     server_name cms.example.com;
     return 301 https://$host$request_uri;
   }

   server {
     listen 443 ssl;
     listen [::]:443 ssl;
     # nginx 1.25.1 or newer: also http2 on;
     server_name cms.example.com;
     ssl_certificate     /etc/letsencrypt/live/cms.example.com/fullchain.pem;
     ssl_certificate_key /etc/letsencrypt/live/cms.example.com/privkey.pem;
     ssl_protocols TLSv1.2 TLSv1.3;

     # Archive imports up to SEPARE_MAX_IMPORT_MB (default 2048); Separe enforces its own, smaller limit per route.
     # Lower it to what you allow, such as 256m for uploads up to SEPARE_MAX_FILE_MB (default 200).
     client_max_body_size 2g;

     location / {
       proxy_pass http://127.0.0.1:4400;
       proxy_http_version 1.1;
       proxy_set_header Connection "";
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;   # overwrite, do not append
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_set_header X-Forwarded-Host $host;
       # Live content, the assistant and MCP stream Server-Sent Events (no websockets): no buffering. Long requests
       # (MCP tools, imports, AI transcription take up to 300 seconds) and the streams need a long read timeout.
       proxy_buffering off;
       proxy_read_timeout 1h;
     }
   }
   ```

3. Enable the site, test the configuration and reload:

   ```bash
   sudo ln -s /etc/nginx/sites-available/cms.example.com /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   ```

### What the blocks set

- **Body size: 2 GB**, the default `SEPARE_MAX_IMPORT_MB` for archive imports. Separe enforces its own, smaller limit on every other route. `256MB` (`256m`) is enough for uploads up to `SEPARE_MAX_FILE_MB` (default 200).
- **Streams:** live content, the assistant and MCP send Server-Sent Events, so nothing is buffered. Separe uses no websockets.
- **Read timeout: one hour** in nginx. Long requests take up to 300 seconds, and the streams stay open. Caddy has no read timeout by default.
- **Forwarded headers:** the visitor's address, the host and `https`. Separe trusts them from this hop only ([Trusted proxies behind your web server](#trusted-proxies-behind-your-web-server)).

Other web servers need the same settings: [Deployment: What the proxy needs](deployment.md#what-the-proxy-needs).

### The check through your web server

The script checks the domain after Separe has started. A failure names the cause:

- **`no_dns`**: the domain does not resolve yet.
- **`refused`**: nothing answers on port 443: the web server is not running, or the domain points elsewhere.
- **`firewall`**: port 443 does not answer within 10 seconds.
- **`proxy_tls`**: the web server has no HTTPS site for the domain yet. Add the block and reload.
- **`certificate`**: Separe answers, but the certificate is not trusted, or is for another name.
- **`proxy`**: something else answers `/healthz`: the web server has no block for the domain, or passes it elsewhere.
- **`upstream`**: the web server answers `502`, `503` or `504`: it does not reach `127.0.0.1:<port>`. Check the port in the block.
- The causes of the token round-trip (`wrong_a`, `stale_aaaa`, `other_server` and the others in [Install with a domain](#install-with-a-domain)). `--skip-dns-check` skips the round-trip.

A Let's Encrypt staging certificate counts as working, with `"https": "staging"`.

In a terminal, the script asks after a failed check:

- **Enter** checks again, once you added the block and reloaded the web server.
- **`w`** checks every 15 seconds until it works. **Ctrl-C** stops the wait, not the script: Separe keeps running and HTTPS stays pending.
- **`s`** finishes now. Separe keeps running, and the end screen says HTTPS is not verified.

Both `s` and Ctrl-C during the wait are your choice, so the install stays, also with `--require-https`.

Without a terminal, or with `--yes`, the script checks once and finishes. `--wait <minutes>` checks again every 15 seconds for that long first. HTTPS pending is a normal end: exit code `0`, with `"https": "pending"`, `httpsCause` and `httpsHint` in the [result](#the-result-file). Separe keeps running on its port. With `--require-https`, the script exits with `1` instead, and a new install rolls back.

To check again later:

```bash
curl -fsS https://cms.example.com/healthz
cd /opt/separe
sudo docker compose exec separe separe-server instance address check cms.example.com
```

The [result](#the-result-file) holds `upstream` (`127.0.0.1:<port>`) and `proxyConfig` with both blocks, so an agent can add one to the web server. The blocks are in the log as well.

### Trusted proxies behind your web server

Your web server connects to `127.0.0.1:<port>`. Docker hands that connection to Separe from the Compose network's gateway, a private address such as `172.18.0.1`, not from loopback. So the script sets:

```bash
SEPARE_TRUSTED_PROXIES=private
```

With `loopback`, Separe would see the gateway's address instead of the visitors'. The port is published on loopback only, so only programs on this server reach it ([Security: Trusted proxies](security.md#trusted-proxies)).

### Later

- **Upgrade, `--uninstall` and `--purge`** read the mode from `.env` (the line `# separe-install: behind-proxy`), so they need no flag. An upgrade checks the domain through your web server again, and prints the blocks only when that fails.
- **A new domain** in the Studio (**Server admin › Site address**) needs a block for the new name in your web server first. Skip the certificate step there: your web server holds the certificate.
- **`--purge`** leaves your web server as it is. Its block for Separe then answers `502`: remove it and reload the web server.
- **An install with its own Caddy** stays one: `--behind-proxy` on an upgrade is ignored, and so is `--port`. To move it behind your web server by hand, follow the steps below. They are not tested yet.

  1. Back up the databases:

     ```bash
     cd /opt/separe
     sudo docker compose exec separe separe-server backup server create
     ```

  2. Stop and remove Separe's Caddy, while `.env` still has the `tls` profile:

     ```bash
     sudo docker compose stop caddy && sudo docker compose rm -f caddy
     ```

  3. Edit `/opt/separe/.env`:

     - remove `tls` from `COMPOSE_PROFILES` (delete the line when `tls` is all it has);
     - remove `docker-compose.host-tls.yml` from `COMPOSE_FILE` (delete the line when only `docker-compose.yml` is left);
     - delete `SEPARE_IP_CERTIFICATE`, `SEPARE_ACME_EMAIL` and `SEPARE_ACME_CA`: they are for Separe's own Caddy;
     - add the mode and the port:

     ```bash
     # separe-install: behind-proxy
     SEPARE_HOST_PORT=4400
     ```

  4. Apply the change. Compose recreates Separe with the new settings:

     ```bash
     sudo docker compose up -d --remove-orphans
     ```

  5. Start your web server with the block for the domain (above), or add the block and reload it.
  6. An install without a domain has the IP address as its site address. Give it the domain:

     ```bash
     sudo docker compose exec separe separe-server instance address set cms.example.com --skip-certificate
     ```

  7. Check the domain through your web server:

     ```bash
     curl -fsS https://cms.example.com/healthz
     sudo docker compose exec separe separe-server instance address check cms.example.com
     ```

## Finish in the Studio

The Studio's setup wizard has three steps:

1. **Setup token:** the one from the end screen.
2. **Your account:** the first administrator.
3. **Site address:** give the server its domain, or keep the current address for now ([Site address](site-address.md)).

Then the dashboard opens. Its **Getting started** checklist lists what is left: email, your first project and backups.

Details: [Install and configure: The Studio setup wizard](install-and-configure.md#the-studio-setup-wizard).

## Install with cloud-init

Most providers run a cloud-init script on the first boot of a new server: **Cloud config** at Hetzner, **User data** at DigitalOcean, Vultr, Linode, AWS and Scaleway. Paste one of these into that field when you create the server.

Without a domain:

```yaml
#cloud-config
runcmd:
  - curl -fsSL https://separe.dev/install.sh | bash -s -- --yes --json
```

With a domain:

```yaml
#cloud-config
runcmd:
  - >-
    curl -fsSL https://separe.dev/install.sh | bash -s --
    --domain cms.example.com --email you@example.com --yes --wait 10
```

The server gets its IP address only when it is created, so the `A` record cannot point at it yet. `--wait 10` gives you ten minutes to create it.

1. Create the server with the cloud-config above.
2. With a domain: as soon as the console shows the IP address, create the `A` record.
3. Wait about five minutes, then log in and read the result. It holds the Studio address and the setup token:

   ```bash
   ssh root@<server-ip>
   sudo cat /var/log/separe-install.json
   ```

If the record came too late, the result says `"https": "pending"`. The first visit after DNS is right gets the certificate.

## Read the script before you run it

Piping a script into `bash` runs it without showing it. To read it first:

1. Download it and its checksum, and check that they match:

   ```bash
   curl -fsSLO https://separe.dev/install.sh
   curl -fsSL https://separe.dev/install.sh.sha256 | sha256sum -c -
   ```

   The website serves the file of the latest release and shows its SHA-256 next to the install command. Both change with every release.

2. Read it. It is plain bash, and the same file as [`scripts/install.sh`](../../scripts/install.sh) in the repository.

   ```bash
   less install.sh
   ```

3. See what it would do on this server:

   ```bash
   sudo bash install.sh --dry-run
   ```

4. Run it:

   ```bash
   sudo bash install.sh
   ```

On your own computer, leave out `sudo`. On macOS, `sha256sum -c -` is `shasum -a 256 -c -`.

The whole script sits inside functions, and the last line starts it. A download that breaks off halfway runs nothing.

## What the script does

These are the steps on a server. On your computer it skips the swap, Docker, the firewall, the domain check, Caddy and the certificate, and checks Docker's memory instead of the machine's ([On your computer](#on-your-computer)).

1. **Finds the release** on GitHub: the latest one, or the `--version` tag. Without a public release, it stops here, before it changes anything (see [Troubleshooting](#troubleshooting)). With `--source`, it skips this.
2. **Checks the server:**
   - root, the system and its version, the architecture, memory and free disk;
   - ports 80 and 443, naming the program that holds one. With `--behind-proxy` they belong to your web server, and the script picks Separe's port on `127.0.0.1` instead;
   - Docker 28 or newer, if one is installed. Older versions expose loopback-only ports to the network;
   - Docker volumes of an earlier install (see [Uninstall](#uninstall));
   - outbound HTTPS to GitHub, the Docker registry and, for its own Caddy, Let's Encrypt;
   - the server's public IP addresses, and with a domain its DNS records.

   A failed check stops the script with the reason and the fix. Then it shows the plan and, in a terminal, asks before it goes on.
3. **Adds swap** when the server has less than 3 GB of memory and no swap: a 2 GB `/swapfile`, also in `/etc/fstab`.
4. **Installs Docker** Engine and the Compose plugin from Docker's apt repository, on Ubuntu and Debian. It skips this when Docker 28 or newer with Compose 2.24 or newer is installed. On other systems Docker must be there ([Other Linux distributions](#other-linux-distributions)).
5. **Turns on the firewall,** only with `--firewall`: `ufw` allows SSH (port 22 and any other port `sshd` listens on), `80/tcp`, `443/tcp` and `443/udp`. It does not change the SSH configuration. With firewalld, or no `ufw` and no apt, it changes nothing and prints what to allow.
6. **Checks the domain** with the token round-trip on port 80 (with `--domain` only).
7. **Gets the release:** a shallow git clone of the latest release tag (or the `--version` tag) into `/opt/separe.new`. Without a working git (macOS without the command line tools), it downloads the release tarball instead.
8. **Writes `.env`** on a new install, with mode `600`:
   - `SEPARE_SECRET_KEY` from `openssl rand -base64 32`;
   - `COMPOSE_PROFILES=tls`, so every `docker compose` command includes Caddy;
   - `SEPARE_TRUSTED_PROXIES=private`, so Caddy's forwarded client address, host and protocol count, and nobody else's ([Trusted proxies](security.md#trusted-proxies));
   - `SEPARE_SERVER_IPS`, the server's addresses for the site address checks;
   - `SEPARE_INSTALL_DIR`, the install folder, so Server admin › Updates shows the upgrade command in it ([Upgrade](#upgrade));
   - `SEPARE_HOST_COMMAND=separe-server`, when it installs the [host command](#the-host-command), so Server admin › Updates shows `sudo separe-server upgrade`;
   - without a domain, `SEPARE_IP_CERTIFICATE`: Caddy gets an IP certificate for it. With a public IPv6 address on Linux, both addresses and `COMPOSE_FILE` with `docker-compose.host-tls.yml` ([IPv6](#ipv6));
   - `SEPARE_ACME_EMAIL` from `--email`, and `SEPARE_ACME_CA` with `--staging`;
   - with `--with storage`, also the Postgres and S3 passwords and URLs ([Storage: Docker Compose with Postgres and S3](storage.md#docker-compose-with-postgres-and-s3));
   - with `--with postgres`, the Postgres password and URL only.

   With `--behind-proxy`: no `tls` profile and no certificate settings, but the line `# separe-install: behind-proxy` and `SEPARE_HOST_PORT`.

   It writes no `SEPARE_PUBLIC_URL`. An existing `.env` is kept as it is, except for `SEPARE_INSTALL_DIR` and `SEPARE_HOST_COMMAND`: an upgrade adds them when they are missing, and corrects them when the folder or the host command changed. The Compose file sets `SEPARE_TRUSTED_PROXIES=private` when `.env` does not.

   On a server it also writes the [host command](#the-host-command) `/usr/local/bin/separe-server`, on every install and upgrade.
9. **Builds the image** with `docker compose build --pull separe`. On an upgrade the running version keeps serving during the build. A build that runs longer than `--build-timeout` (30 minutes) is stopped and the run fails.
10. **Backs up,** on an upgrade to another version. See [Upgrade](#upgrade).
11. **Stores the site address** in the database, on a new install: the domain, or `https://<server-ip>`. The Studio can change it later.
12. **Starts Separe and Caddy** with `docker compose up -d` in `/opt/separe`. With Caddy on the host's network and `ufw` on, it allows ports 80 and 443 first ([IPv6](#ipv6)).
13. **Checks the result:** waits up to five minutes for `/healthz`, then up to two and a half minutes for the certificate. A missing certificate names the cause from Caddy's log and ends as HTTPS pending, unless `--require-https`. Without a domain, it then tries the `sslip.io` name. With Caddy on the host's network, it also checks the IPv6 address's certificate and warns when it is not there yet.
14. **With `--behind-proxy`, connects your web server:** prints the Caddy and nginx blocks and checks the domain through your web server ([The check through your web server](#the-check-through-your-web-server)).
15. **Prints the end screen:** the Studio address, the setup token while no admin exists, where the secret key is, the `doctor` and upgrade commands and the log.

Every command's output goes to `/var/log/separe-install.log`. The terminal shows one line per step. The setup token is shown on screen and in the [result file](#the-result-file), never in the log.

**A failed new install rolls back.** The script removes its containers, the data volume, `/opt/separe` and the host command it wrote, so the same command can run again. It keeps Docker, the swap file, the firewall and Caddy's certificates.

## Upgrade

Read the [changelog](../../CHANGELOG.md) between your version and the new one first. Before 1.0, a new minor version can change behaviour.

1. Upgrade with the [host command](#the-host-command). It runs the script of the latest release for this install, which reads everything from `.env`:

   ```bash
   sudo separe-server upgrade
   ```

   To go to a specific release instead of the latest:

   ```bash
   sudo separe-server upgrade --version v<version>
   ```

   Add `--dry-run` to see the plan first.

2. Check the instance:

   ```bash
   sudo separe-server doctor
   ```

A server without the host command runs the script itself: an install made before the script installed the command, or a server where `separe-server` is another program ([Next to npm's separe-server](#next-to-npms-separe-server)). An install that `--dir` put in another folder needs `--dir` again:

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash
curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v<version> --dir /srv/separe
```

That run installs the host command, so the next upgrade can use it. The end screen of every run prints the upgrade command of this install.

On your computer there is no host command. Run the script without `sudo`, and add `--dir` when the install is not in `~/separe`:

```bash
curl -fsSL https://separe.dev/install.sh | bash
```

On an upgrade the script:

- keeps `.env` and `docker-compose.override.yml`, and replaces everything else in `/opt/separe` with the new release. It adds `SEPARE_INSTALL_DIR` to `.env` when it is missing, and corrects it when the install moved;
- tags the running image `separe:previous` (`<image>:previous` with another `SEPARE_IMAGE`);
- builds the new image while the old version still serves;
- backs up the databases with a server backup archive while the old version still serves (`separe-server backup server create --upgrade`, **Before upgrade** in Server admin › Backups and in `backup server list`). It is on the [server backup](server-backups.md) targets, encrypted when encryption is on, and in the data volume: in `/data/backups/server/`, or in `/data/backups/upgrade/` when the Server disk target is off. Postgres is included. Media are not copied: an upgrade does not change them;
- when that archive fails: dumps Postgres to `separe-postgres-<old version>-<time>.sql.gz` (with `--with storage` or `--with postgres`), stops Separe and archives the data volume to `/var/backups/separe/separe-data-<old version>-<time>.tar.gz` (on your computer: `~/.local/state/separe/backups/`). Media in the S3 volume is not copied;
- starts the new version and waits for `/healthz`;
- installs or updates the [host command](#the-host-command);
- prints the end screen: the versions before and after, the backup it made, the rollback command and the `doctor` command.

The version the upgrade starts from is the one that runs: the script reads it from the container's `/healthz`. After a [rollback](#roll-back-an-upgrade) the folder already holds the newer release while the previous image runs, so the next run backs up again before the newer version migrates the database. When a container exists but does not answer, the script backs up as well.

An upgrade across a squash of the database migrations does not run them again: the new version recognizes the database of the earlier release and stamps it to its baseline, with no change to the data. The server says so in one line of its log, and the script repeats that line on the end screen. `separe-server database status` and `doctor` then say "Up to date: the baseline of <version>".

Separe is down only while the new version starts (after a volume archive: from the archive to the new start), usually a few seconds.

When the new version does not become healthy, the script stops and names the backup, the previous image `separe:previous` and the rollback command ([Roll back an upgrade](#roll-back-an-upgrade)). The files of the previous release stay in `/opt/separe.previous` after such a failure. After an upgrade that succeeds, the script deletes that folder: the rollback needs only the image and the backup.

Running the script again on the same version rebuilds and restarts only what changed, and makes no backup. It never downgrades: database migrations cannot be undone, so going back needs a backup ([Roll back an upgrade](#roll-back-an-upgrade)).

To change the domain, use the Studio (**Server admin › Site address**), not the script. See [Site address](site-address.md).

Keep your own changes to the Compose setup in `docker-compose.override.yml`. Compose reads it on top of `docker-compose.yml`, and the script keeps it. With `COMPOSE_FILE` in `.env` ([IPv6](#ipv6)), add the override file to that list: Compose then reads only the files it names.

The manual steps in [Deployment: Upgrading and rolling back](deployment.md#upgrading-and-rolling-back) work as well, because `/opt/separe` is a git checkout of the release tag. They skip the script's backup.

With the [updater](updater.md) (`--with updater`), instance admins can also update from **Server admin › Updates**: the updater runs this same command for them, checks the new version and rolls back when it is not healthy.

### What Server admin › Updates shows

**Server admin › Updates**, `GET /v1/instance/updates`, the MCP tool `get_instance_status { part: "updates" }` and `separe-server doctor` show the command for this install. They read it from `.env`:

- `SEPARE_SERVER_IPS` (a server) or `SEPARE_INSTALLER=local` (a computer): an install by the script, in `install.installer` (`server` or `local`).
- `SEPARE_HOST_COMMAND`: the host command, in `install.hostCommand`. The steps are then `sudo separe-server upgrade --version v<version>` and `sudo separe-server doctor`. Without it, they are the script's `curl` line and `docker compose exec`.
- `SEPARE_INSTALL_DIR`: the install folder, in `install.dir`. The container does not see the folders of the host. Without it, the `curl` line has no `--dir`, and the `doctor` step says `cd <your install folder>` (`/opt/separe` on a server, `~/separe` on a computer, unless you chose another with `--dir`). A folder with a `'` or a line break is not written.

The next upgrade by the script adds what is missing. While Separe is up to date, `install.steps` is empty.

## The host command

On a server, the script installs `/usr/local/bin/separe-server` (owned by root, mode `755`). It has the same name as the command of an npm install:

- `sudo separe-server upgrade` runs the install script of the latest release for this install.
- Every other command runs in the container, in the install folder. `sudo separe-server doctor` is `sudo docker compose exec separe separe-server doctor`.

```bash
sudo separe-server upgrade --dry-run
sudo separe-server upgrade --version v<version>
sudo separe-server upgrade --rollback
sudo separe-server backup server list
sudo separe-server doctor
```

`upgrade` takes `--version`, `--rollback`, `--dry-run`, `--yes`, `--json`, `--build-timeout` and `--with updater` ([Update from the Studio](updater.md)). The [updater](updater.md) also passes `--installer-sha256 <hex>`: the command then runs only an installer with that SHA-256, the one the updater checked. It downloads `https://separe.dev/install.sh` and its `install.sh.sha256`, checks the SHA-256 and runs the script with `--dir` of this install. A file that does not match stops it before anything runs.

The command keeps no copy of the script: every upgrade runs the newest one, with the newest upgrade steps. An install from a mirror (`SEPARE_INSTALL_REPO`) keeps the mirror.

Every other command passes its arguments, its exit code and the terminal through. In a terminal you get a TTY in the container; in a pipe or a script you do not. The commands read `.env` of the install, so they need `sudo`.

The script writes the command on every install and upgrade on a server. `--uninstall` and `--purge` remove it. There is none on your computer.

### Next to npm's separe-server

The npm package `@separecms/server` installs a command of the same name. The script never replaces a `separe-server` it did not write:

- When `/usr/local/bin/separe-server`, or another `separe-server` on root's `PATH`, is another program, the script installs nothing. It says so on the screen and leaves `SEPARE_HOST_COMMAND` out of `.env`.
- When the file serves another install by the script on the same server (another `--dir`), it is left to that install.

Such a server upgrades with the `curl` line, and the screens show that line. The script recognizes its own file by the line `# separe-install: host command` in it.

## Roll back an upgrade

Roll the last upgrade back with the host command:

```bash
sudo separe-server upgrade --rollback --dry-run
sudo separe-server upgrade --rollback
```

Without the host command, run the script with `--rollback` (and `--dir` for another folder):

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --rollback
```

It reads the [result file](#the-result-file) of the last upgrade. Then it:

1. asks before it goes on, because every change since the upgrade is lost (without a terminal it needs `--yes`);
2. stops Separe;
3. restores the backup the upgrade made, with the previous image `separe:previous`;
4. starts the previous image and waits for `/healthz`.

An encrypted server backup archive needs the passphrase in the environment:

```bash
sudo SEPARE_BACKUP_PASSPHRASE=… separe-server upgrade --rollback
```

`--rollback` undoes only the last upgrade, once. A rollback that failed can run again. It refuses, and you follow the steps by hand, when:

- the last run was not an upgrade, or that upgrade made no backup;
- the previous image is gone;
- the upgrade made a volume archive and Postgres runs in Compose.

It takes only `--dir`, `--local`, `--server`, `--yes`, `--json` and `--dry-run`.

### Roll back by hand

1. Stop Separe:

   ```bash
   cd /opt/separe
   sudo docker compose stop separe
   ```

2. Restore the backup the upgrade made. The end of the upgrade names it.

   - A server backup archive (`/data/backups/…`): restore it with the previous image. Use `--dry-run` first, then `--yes`:

     ```bash
     sudo SEPARE_IMAGE=separe:previous docker compose run --rm --no-deps separe backup server restore <archive> --dry-run
     sudo SEPARE_IMAGE=separe:previous docker compose run --rm --no-deps separe backup server restore <archive> --yes
     ```

     The image runs `separe-server` itself, so the command starts with `backup`. An encrypted archive needs the passphrase: add `-e SEPARE_BACKUP_PASSPHRASE=…` after `run`. Postgres is restored too. The replaced files stay in `/data/pre-restore-<time>/`.

   - A volume archive (`/var/backups/separe/…`):

     ```bash
     sudo docker compose run --rm --no-deps -T --entrypoint sh separe -c 'find /data -mindepth 1 -delete && tar xzf - -C /data' \
       < /var/backups/separe/separe-data-<old version>-<time>.tar.gz
     ```

3. Start the previous image:

   ```bash
   sudo SEPARE_IMAGE=separe:previous docker compose up -d --no-build separe
   ```

   The old image runs until the next `docker compose up` or the next run of the script. Set `SEPARE_IMAGE` on the command line only, never in `.env`: the script's next build would then overwrite `separe:previous`. An install with its own image name (`SEPARE_IMAGE` in `.env`, see [Options](#options)) uses `<that name>:previous` in these commands.

On your computer, run these commands without `sudo`, in `~/separe`.

### Go forward again

The folder still holds the newer release while the previous image runs. To upgrade again after you fixed the cause, upgrade as always ([Upgrade](#upgrade)):

```bash
sudo separe-server upgrade
```

The script reads the version from the running container, not from the folder. It tags the running previous image as `separe:previous` again, backs up the rolled-back database and then starts the newer release. A plain `docker compose up -d` would start the newer image on the rolled-back database without that backup.

With Postgres in Compose and a volume archive, restore the Postgres dump as well. [Deployment: Upgrading and rolling back](deployment.md#upgrading-and-rolling-back) explains each step.

## Move to a new server

Install Separe on the new server with this script, then restore a [server backup](server-backups.md) of the old one. The archive is mounted into the container for the restore, because `/data` is a Docker volume. Follow [Restore on a new server with Docker](server-backups.md#restore-on-a-new-server-with-docker).

The new server needs the old server's secret key in `/opt/separe/.env` (`SEPARE_SECRET_KEY`). Keep it in a password manager, as in step 7 of [Install with one command](#install-with-one-command).

## Move from this computer to a server

The content you built on your computer moves to a server with a server backup. The site address changes from `http://localhost:<port>` to the server's.

1. Install Separe on the server with this script ([Install with one command](#install-with-one-command)).
2. On your computer, make a server backup:

   ```bash
   cd ~/separe
   docker compose exec separe separe-server backup server create
   ```

   The command prints the archive's file name and its path inside the container, `/data/backups/server/<archive>` (`backup server list` shows them too).

3. Copy the archive out of the container and onto the server:

   ```bash
   docker compose cp separe:/data/backups/server/<archive> .
   scp <archive> root@<server-ip>:/root/
   ```

4. Copy `SEPARE_SECRET_KEY` from `~/separe/.env` into `/opt/separe/.env` on the server, in place of the generated one.
5. Restore the archive on the server: [Restore on a new server with Docker](server-backups.md#restore-on-a-new-server-with-docker).
6. Set the server's address in the Studio (**Server admin › Site address**). The restore brings the address of your computer along, and `doctor` says so until you change it.

The server lists the restored archive in its history only, marked as not on this server: it is not one of its own backups, and **Last** in `backup server status` stays empty until the server makes its first backup.

Media in an S3 bucket (`--with storage`) are not in the archive by default: see [Server backups: Media in S3](server-backups.md#media-in-s3).

## Uninstall

Remove Separe and keep its data:

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --uninstall
```

It removes the containers, the release in `/opt/separe` and the [host command](#the-host-command) of this install. It keeps:

- `/opt/separe/.env` (with the secret key) and `docker-compose.override.yml`;
- the data and Caddy's certificates in their Docker volumes;
- the backups and the log;
- the images `separe:local` and `separe:previous`. A reinstall then needs no new build, and the previous image stays for a rollback. `--purge` deletes them, or `docker image rm separe:local separe:previous`.

Run the script again to reinstall with the same data.

Remove Separe and delete everything, including the content, the users, the uploads, the certificates, the backups and `.env`:

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --purge
```

In a terminal, `--purge` asks you to type `purge`. Without a terminal, both need `--yes`. Both take only `--dir`, `--local`, `--server`, `--yes`, `--json` and `--dry-run`. The log stays after a purge.

On your computer, run both without `sudo`. They find `~/separe` by themselves; add `--dir` for another folder:

```bash
curl -fsSL https://separe.dev/install.sh | bash -s -- --uninstall
curl -fsSL https://separe.dev/install.sh | bash -s -- --purge
```

Docker stays installed and running.

`--purge` also deletes the images it built (`separe:local`, `separe:previous`) and the images of the services the install ran, by `COMPOSE_PROFILES` in `.env`: Caddy with `tls`, Postgres and RustFS with `storage`, Mailpit with `mail`. It never deletes an image of a profile the install did not run, such as Caddy behind your web server, nor one another container still uses. Docker, Docker's build cache, the swap file and the firewall stay. To remove them too:

```bash
sudo docker builder prune -f
sudo swapoff /swapfile && sudo rm /swapfile
sudo sed -i '/^\/swapfile /d' /etc/fstab
sudo ufw --force reset && sudo ufw disable
```

Docker: [Uninstall Docker Engine](https://docs.docker.com/engine/install/ubuntu/#uninstall-docker-engine).

## Troubleshooting

**"Separe is not public yet".** The script found no public release at the repository it clones from (`SEPARE_INSTALL_REPO`, for a fork or a mirror). It stopped before it changed anything. Give it the source yourself with `--source <tarball or directory>`.

**A domain check failed.** The message names the cause (see [Install with a domain](#install-with-a-domain)). Check the records from your computer:

```bash
dig +short A cms.example.com
dig +short AAAA cms.example.com
```

Fix them and run the script again, or continue with HTTPS pending.

**"In use: port 80 (nginx)".** Another web server runs on the server. When it serves other sites, keep it and install behind it with `--behind-proxy` ([On a server that already runs a web server](#on-a-server-that-already-runs-a-web-server)). When nothing needs it, stop it and run the script again:

```bash
sudo systemctl disable --now nginx
```

**HTTPS pending behind your web server.** The cause (`proxy_tls`, `proxy`, `upstream`, `certificate` and the others) and what to do are in [The check through your web server](#the-check-through-your-web-server).

**HTTPS pending after the install.** The end screen and the result file name the cause from Caddy's log: `firewall`, `dns`, `wrong_a`, `refused`, `other_server`, `rate_limited`, `ip_refused`, `other`, or `waiting` when the log says nothing yet. The full log:

```bash
cd /opt/separe
sudo docker compose logs caddy
```

A check from the server itself does not cross a cloud firewall when the public address sits on the server's own interface. Let's Encrypt does, so a blocked port shows up here as `firewall`. After you fix it, open the Studio address: the first visit gets the certificate.

**"Docker volumes of an earlier Separe install exist".** You uninstalled with `--uninstall`, which keeps the data. Put its `.env` back into `/opt/separe` and run the script to reinstall it, or delete it with `--purge`.

**A step failed.** The script shows the last lines of the output, and the whole output is in the log:

```bash
sudo less /var/log/separe-install.log
```

Fix the cause and run the script again. A failed build leaves the running version alone, and a failed new install rolls back.

**"Building the image did not finish within 30m00s and was stopped".** A step of the build hung, usually a download that stalled (`npm install`, an image). The running version keeps serving. Run the same command again:

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash
```

A slow server that needs longer than 30 minutes: add `--build-timeout 60`.

**"Separe did not become healthy".** The server stopped on a configuration error, which it explains in its own log:

```bash
cd /opt/separe
sudo docker compose logs separe
```

**"Docker Engine … is too old".** Docker from Ubuntu's own packages (`docker.io`) is older than 28. Remove it as in [Uninstall old versions](https://docs.docker.com/engine/install/ubuntu/#uninstall-old-versions), then run the script again. On another distribution, install Docker from Docker's repository ([Other Linux distributions](#other-linux-distributions)). On your computer, update Docker Desktop, OrbStack or Colima.

**"Docker is not installed on this computer".** Install Docker Desktop, OrbStack or Colima and start it, then run the script again. Or run Separe without Docker: `npm create separe my-cms` ([Run locally](local.md)).

**"Docker is installed but its daemon does not answer".** Start Docker Desktop (or OrbStack, or `colima start`). In a terminal, the script waits: press Enter once Docker runs. On Linux without Docker Desktop, start the service, and to use Docker without `sudo`, add your user to the `docker` group:

```bash
sudo systemctl start docker
sudo usermod -aG docker $USER
```

Then log out and in again.

**"Run the installer as root" on your computer.** The script took the machine for a server: Linux where Docker does not work for your user. Add `--local`, or fix Docker for your user as above.

**"Run the installer without sudo on this computer".** On your computer, run it as yourself: `curl -fsSL https://separe.dev/install.sh | bash`.

**"Port … is in use" on your computer.** Another program, often a development server, holds the port. Pick another one with `--port <number>`.

**"Another run of the installer is in progress".** Wait for it to finish. On a new server, that is usually the cloud-init run.

**The setup token is lost.** Every restart prints a new one while no admin exists:

```bash
cd /opt/separe
sudo docker compose restart separe
sudo docker compose logs separe | grep -A2 "setup token"
```

### SELinux

With SELinux enforcing (Fedora, RHEL and the like), containers cannot read files mounted from the host without a label. When Caddy's log says it cannot read `/etc/caddy/Caddyfile`, relabel the mount in `docker-compose.override.yml` next to `docker-compose.yml`:

```yaml
services:
  caddy:
    volumes:
      - ./deploy/Caddyfile:/etc/caddy/Caddyfile:ro,z
```

Then start it again:

```bash
cd /opt/separe
sudo docker compose up -d
```

The script keeps `docker-compose.override.yml` on upgrades.

More: [Common steps: Troubleshooting](providers/common-steps.md#troubleshooting).

## Options

- **`--local`**: install on this computer ([On your computer](#on-your-computer)). Not with the server options.
- **`--server`**: install as a server, also where the script would take the machine for your computer. `--domain`, `--ip` and `--behind-proxy` imply it.
- **`--domain <name>`**: the CMS address, such as `cms.example.com`, without `https://`. Optional: without it, the server's IP address.
- **`--email <address>`**: the ACME account email, for certificate notices. With `--domain`; optional, recommended. New installs only.
- **`--ip <address>`**: the server's public IPv4 address, when the script cannot find it (behind NAT).
- **`--version <vX.Y.Z>`**: install or upgrade to this release instead of the latest. Not with `--source`.
- **`--with storage`**: also run Postgres and an S3-compatible server in Compose. New installs only. The bucket is on the same server, so server backups put a full copy of the media in each archive; add a backup target off the server ([Media in S3](server-backups.md#media-in-s3)).
- **`--with postgres`**: also run Postgres in Compose. Media stay in the data volume. New installs only. With both, `storage` applies.
- **`--analytics <where>`**: where the [analytics](analytics.md#keep-the-analytics-in-postgres) are stored. New installs only. `sqlite` is a file in the data volume (default). `main` is the Postgres of `--with postgres` or `--with storage`. `postgres` is another one: put its URL into the environment variable `SEPARE_ANALYTICS_DATABASE_URL`, so it does not end up in the shell history. The dry run and the output never show the URL.
- **`--with updater`**: add the [updater](updater.md), so instance admins update the server from **Server admin › Updates**. New installs and upgrades of a server install with the host command; on your computer it is ignored with a warning. It writes `SEPARE_UPDATER_SECRET` and adds `updater` to `COMPOSE_PROFILES` in `.env`; later upgrades keep both. Combine it with the others: `--with storage,updater`.
- **`--behind-proxy`**: run behind the web server of this server, without a Caddy of Separe's own. Needs `--domain`. See [On a server that already runs a web server](#on-a-server-that-already-runs-a-web-server).
- **`--port <number>`**: on your computer or with `--behind-proxy`, Separe's port on `127.0.0.1`, from 1024 to 65535. Default `4400`, or the next free port. With Separe's own Caddy it is refused (exit code `2`).
- **`--firewall`**: turn on `ufw` with SSH, 80 and 443 allowed. With firewalld or without `ufw`, it changes nothing and prints what to allow. Not with `--behind-proxy`, nor on an upgrade of an install behind a proxy (exit code `2`).
- **`--wait <minutes>`**: when the domain does not reach the server yet (with `--behind-proxy`: Separe through your web server), check again for this long. `0` to `120`, default `0`.
- **`--require-https`**: fail (exit code `1`, and a new install rolls back) instead of finishing with HTTPS pending.
- **`--build-timeout <minutes>`**: stop the image build when it takes longer than this, and fail. `5` to `240`, default `30`. A small server builds in two to five minutes.
- **`--skip-dns-check`**: no DNS check and no round-trip.
- **`--staging`**: Let's Encrypt staging certificates, for test installs. Browsers do not trust them. New installs only. With `--behind-proxy`, the printed Caddy block uses staging.
- **`--dir <path>`**: the install directory, an absolute path. Default `/opt/separe` on a server, `~/separe` on your computer.
- **`--source <path>`**: a source tarball (`git archive`) or a source directory instead of the GitHub release. For offline installs, forks and tests.
- **`--json`**: print the [result](#the-result-file) as JSON on stdout. Progress goes to stderr.
- **`-y`, `--yes`**: ask nothing.
- **`--dry-run`**: run the checks and print the plan; change nothing.
- **`--rollback`**: undo the last upgrade with its backup and the previous image. See [Roll back an upgrade](#roll-back-an-upgrade).
- **`--uninstall`**, **`--purge`**: see [Uninstall](#uninstall).
- **`-h`, `--help`**: show the options.

Environment variables:

- **`SEPARE_INSTALL_REPO`**: the repository URL to clone releases from, such as a fork or a mirror. Default `https://github.com/separecms/separe`.
- **`COMPOSE_PROJECT_NAME`**: the Docker Compose project name. Default `separe`. Set it for a second install on one machine, with its own `--dir` and `--port`. A new install writes it into `.env`, so later runs need it no more. Lowercase letters, digits, dashes and underscores. The install also gets its own log, result file and volume backups ([Files and locations](#files-and-locations)).
- **`SEPARE_IMAGE`**: the name of the image the script builds and runs. Default `separe:local`; with another `COMPOSE_PROJECT_NAME` the default is `<project>:local` (with `separe-` in front when the name lacks it), so two installs never share an image. A new install writes it into `.env`.

A second install on your computer, next to the first:

```bash
curl -fsSL https://separe.dev/install.sh | \
  COMPOSE_PROJECT_NAME=separe-two SEPARE_IMAGE=separe-two:local bash -s -- --dir ~/separe-two --port 4410
```

Its log, result and volume backups are in `~/.local/state/separe/installs/separe-two/`, so `--purge` of one install never deletes the other's. The plan of `--dry-run` names the folder.

Options that take a value accept `--domain cms.example.com` and `--domain=cms.example.com`. On an upgrade, `--domain`, `--email`, `--staging`, `--with`, `--behind-proxy`, `--local` and `--port` are ignored with a warning: `.env` decides.

Exit codes:

- `0`: installed. HTTPS may be pending.
- `1`: a check or a step failed. Also HTTPS pending under `--require-https`, unless you chose `s` (or Ctrl-C while waiting) in a terminal.
- `2`: a wrong option.

## The result file

Every install, upgrade, rollback and uninstall writes `/var/log/separe-install.json` (on your computer `~/.local/state/separe/install.json`, mode `600`), and `--json` prints the same on stdout. Agents and cloud-init read it instead of the screen. A dry run prints it with `--json` but writes no file, and `--purge` deletes the file.

```json
{
  "ok": true,
  "exitCode": 0,
  "action": "install",
  "dryRun": false,
  "version": "0.122.0",
  "previousVersion": null,
  "backup": null,
  "dir": "/opt/separe",
  "mode": "ip",
  "url": "https://203.0.113.7",
  "studio": "https://203.0.113.7/admin/",
  "https": "ok",
  "httpsCause": null,
  "httpsHint": null,
  "setupToken": "H9-hwmgXpX8TX-8Vq2mtpReSEmd_C3Of",
  "secretKey": "SEPARE_SECRET_KEY in /opt/separe/.env",
  "serverIps": "203.0.113.7 [2001:db8::7]",
  "hostTls": true,
  "rolledBack": null,
  "behindProxy": false,
  "upstream": null,
  "proxyConfig": null,
  "error": null,
  "hint": null,
  "log": "/var/log/separe-install.log",
  "seconds": 212,
  "steps": [{ "step": "Building the image", "seconds": 98 }]
}
```

- **`action`**: `install`, `upgrade`, `rollback`, `uninstall` or `purge`.
- **`mode`**: `domain`, `ip` or `behind-proxy` on a server; `local` on your computer, with `url` `http://localhost:<port>` and `https` `none`; `npm` when you chose the npm path without Docker.
- **`https`**: `ok`, `pending` (with `httpsCause` and `httpsHint`), `staging`, or `none` for a site address that is not `https`.
- **`setupToken`**: the token while no admin exists, else `null`. With `SEPARE_SETUP_TOKEN` in `.env`, it says so instead of showing the value.
- **`hostTls`**: Caddy runs on the host's network ([IPv6](#ipv6)).
- **`behindProxy`**, **`upstream`**, **`proxyConfig`**: with `--behind-proxy`, `true`, the address your web server passes to (`127.0.0.1:4400`), and `{ "caddy": "…", "nginx": "…" }` with both blocks. Otherwise `false` and `null`.
- **`previousVersion`**, **`backup`**: on an upgrade, the version it started from (the running one) and the backup it made: the server backup archive in the data volume, or the volume archive. `null` on a new install, and `backup` is `null` when no backup was needed. On a rollback, `version` is the version it went back to, `previousVersion` the one it left and `backup` the backup it restored.
- **`rolledBack`**: what a failed new install removed.
- **`error`**, **`hint`**: why a run failed.

A wrong option writes no file. With `--json` it prints only:

```json
{ "ok": false, "exitCode": 2, "error": "Unknown option: --domian" }
```

## Files and locations

- **`/opt/separe`**: a git checkout of the release, with `docker-compose.yml`, `docker-compose.host-tls.yml` and `deploy/Caddyfile`.
- **`/opt/separe/.env`**: the configuration, mode `600`. All settings: [Configuration](../reference/configuration.md). With `--behind-proxy` it holds the line `# separe-install: behind-proxy`: keep it.
- **Docker volumes** `separe_separe-data` (content, users, uploads, the site address) and `separe_caddy-data` (certificates; not with `--behind-proxy`). With `--with storage`, also `separe_postgres-data` and `separe_s3-data`.
- **`/var/backups/separe`**: the volume archives and Postgres dumps made before upgrades, when the server backup archive failed.
- **`/usr/local/bin/separe-server`**: the [host command](#the-host-command), mode `755`.
- **`/var/log/separe-install.log`**: the log of every run, mode `600`.
- **`/var/log/separe-install.json`**: the result of the last run, mode `600`.
- **Another `COMPOSE_PROJECT_NAME`**: each install keeps its own state, with the project name in it: `/var/log/separe-install-<project>.log` and `.json`, `/var/backups/separe-<project>` and the lock `/run/separe-install-<project>.lock`.
- **`/swapfile`**: the swap file, when the script added one.

On your computer:

- **`~/separe`**: the release, with `.env` (mode `600`, with the line `# separe-install: local`: keep it).
- **Docker volume** `separe_separe-data`. With `--with storage`, also `separe_postgres-data` and `separe_s3-data`. Another `COMPOSE_PROJECT_NAME` replaces the `separe_` prefix.
- **`~/.local/state/separe/`** (or `$XDG_STATE_HOME/separe/`): `install.log`, `install.json`, the lock and `backups/`.
- **`~/.local/state/separe/installs/<project>/`**: the same files for an install with another `COMPOSE_PROJECT_NAME`.
